//! Pure-Rust multi-display ScreenCaptureKit snapshot & stream-cached frame acquisition.
//! Replaces `ext/halo-native/helper/bridge/bridge_capture_snapshot.m`.

use super::auth_share::ensure_windows_shareable;
use super::contact::collect_protected_windows_on_screens;
use super::pixels::{
    compute_cg_image_frame_hash, display_backing_scale_factor, encode_cg_image_as_jpeg,
    pick_aligned_resolution, release_cg_image, CGImageGetHeight, CGImageGetWidth,
};
use super::sck_config::{
    capture_lock, classify_sck_error_code, detect_recording_active, fetch_shareable_content_cached,
    make_low_overhead_stream_config,
};
use super::stream_fresh::{cache_for_display_id, shared_cache};
use crate::macos_bridge::{current_cursor_cg_point, CGPoint, CGRect, CGSize};
use base64::Engine as _;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::{msg_send, AnyThread};
use objc2_app_kit::NSWorkspace;
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::{SCContentFilter, SCDisplay, SCScreenshotManager, SCWindow};
use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

unsafe extern "C" {
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGImageRetain(image: *mut c_void) -> *mut c_void;
}

struct SendRawImg(*mut c_void);
unsafe impl Send for SendRawImg {}

fn capture_one_shot_image(
    filter: &SCContentFilter,
    target_w: usize,
    target_h: usize,
    show_cursor: bool,
) -> (*mut c_void, Option<Retained<NSError>>, bool) {
    let cfg = make_low_overhead_stream_config(target_w, target_h, show_cursor, false);
    struct ShotRes {
        img: *mut c_void,
        err: Option<Retained<NSError>>,
    }
    unsafe impl Send for ShotRes {}

    let pair = Arc::new((Mutex::new(None::<ShotRes>), Condvar::new()));
    let pair_cb = Arc::clone(&pair);
    let block = RcBlock::new(move |sample_img: *mut CGImage, error: *mut NSError| {
        let img = if !sample_img.is_null() {
            unsafe { CGImageRetain(sample_img.cast::<c_void>()) }
        } else {
            ptr::null_mut()
        };
        let err = unsafe { Retained::retain(error) };
        let (lock, cv) = &*pair_cb;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = Some(ShotRes { img, err });
        cv.notify_all();
    });
    unsafe {
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            filter,
            &cfg,
            Some(&block),
        );
    }

    let deadline = Instant::now() + Duration::from_secs(6);
    let (lock, cv) = &*pair;
    let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
    while g.is_none() {
        let now = Instant::now();
        if now >= deadline {
            return (ptr::null_mut(), None, true);
        }
        let (next, res) = cv
            .wait_timeout(g, deadline - now)
            .unwrap_or_else(|e| e.into_inner());
        g = next;
        if res.timed_out() && g.is_none() {
            return (ptr::null_mut(), None, true);
        }
    }
    match g.take() {
        Some(r) => (r.img, r.err, false),
        None => (ptr::null_mut(), None, true),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn capture_screens_json(
    max_width: i32,
    quality: f64,
    aspect_align: bool,
    show_cursor: bool,
    exclude_pid: i32,
    cursor_pid: i32,
    use_stream_cache: bool,
    require_fresh_after_action: bool,
    fresh_wait_budget_ms: i32,
    max_frame_age_ms: i32,
) -> String {
    objc2::rc::autoreleasepool(|_| {
        let _ = ensure_windows_shareable();
        let t_start = Instant::now();
        let max_w = max_width.clamp(320, 2560) as usize;
        let q = quality.clamp(0.25, 0.95);

        let guard = capture_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (content_opt, content_err, content_timed_out) = fetch_shareable_content_cached(false);
        let Some(content) = content_opt else {
            let elapsed_ms = t_start.elapsed().as_millis() as i64;
            let err_msg = if content_timed_out {
                "SCShareableContent timed out".to_string()
            } else {
                content_err
                    .as_ref()
                    .map(|e| e.localizedDescription().to_string())
                    .unwrap_or_else(|| "No shareable displays".to_string())
            };
            return serde_json::json!({
                "ok": false,
                "errorCode": classify_sck_error_code(content_err.as_deref(), content_timed_out),
                "error": err_msg,
                "captureMs": elapsed_ms,
            })
            .to_string();
        };

        let displays_ns = unsafe { content.displays() };
        if displays_ns.is_empty() {
            let elapsed_ms = t_start.elapsed().as_millis() as i64;
            return serde_json::json!({
                "ok": false,
                "errorCode": "unknown",
                "error": "No shareable displays",
                "captureMs": elapsed_ms,
            })
            .to_string();
        }

        let recording_active = detect_recording_active(&content);
        let cursor_cg = current_cursor_cg_point();

        let mut sorted: Vec<Retained<SCDisplay>> = displays_ns.to_vec();
        sorted.sort_by_key(|d| {
            let bounds = unsafe { CGDisplayBounds(d.displayID()) };
            !bounds.contains_point(cursor_cg)
        });
        let total = sorted.len();
        let screen_bounds: Vec<CGRect> = sorted
            .iter()
            .map(|d| {
                let b = unsafe { CGDisplayBounds(d.displayID()) };
                if b.size.width > 0.0 && b.size.height > 0.0 {
                    b
                } else {
                    let f = unsafe { d.frame() };
                    CGRect {
                        origin: CGPoint {
                            x: f.origin.x,
                            y: f.origin.y,
                        },
                        size: CGSize {
                            width: unsafe { d.width() } as f64,
                            height: unsafe { d.height() } as f64,
                        },
                    }
                }
            })
            .collect();
        let cursor_flags: Vec<bool> = screen_bounds
            .iter()
            .enumerate()
            .map(|(i, b)| b.contains_point(cursor_cg) || (total <= 1 && i == 0))
            .collect();

        let empty_wins: Retained<NSArray<SCWindow>> = NSArray::new();
        let mut raw_images = vec![ptr::null_mut(); total];
        let mut last_cap_err: Option<Retained<NSError>> = None;
        let mut last_cap_timed_out = false;
        let mut primary_source = "oneshot";
        let mut primary_changed = true;
        let mut primary_roi_changed = false;
        let mut primary_age_ms = 0i64;

        for (idx, display) in sorted.iter().enumerate() {
            let bounds = screen_bounds[idx];
            let display_id = unsafe { display.displayID() };
            let scale = display_backing_scale_factor(display_id, bounds.size.width);
            let (tw, th) = pick_aligned_resolution(
                bounds.size.width,
                bounds.size.height,
                scale,
                max_w,
                aspect_align,
            );
            let filter = unsafe {
                SCContentFilter::initWithDisplay_excludingWindows(
                    SCContentFilter::alloc(),
                    display,
                    &empty_wins,
                )
            };
            let _: () = unsafe { msg_send![&*filter, setIncludeMenuBar: true] };

            let mut img = ptr::null_mut();
            let mut err: Option<Retained<NSError>> = None;
            let mut timed_out = false;

            if use_stream_cache {
                let cache = cache_for_display_id(display_id, idx == 0);
                match cache.ensure_running_for_display(display, &filter, tw, th, show_cursor) {
                    Ok(()) => {
                        if idx == 0 && require_fresh_after_action {
                            let (f_img, seq, chg, roi_chg, age) =
                                cache.copy_fresh_image_after_action(fresh_wait_budget_ms);
                            if !f_img.is_null() {
                                cache.set_last_read_seq(seq);
                                img = f_img;
                                primary_changed = chg;
                                primary_roi_changed = roi_chg;
                                primary_age_ms = age;
                                primary_source = if chg { "scstream_fresh" } else { "scstream_live" };
                            }
                        } else {
                            let (l_img, seq, age, _) = cache.copy_latest_image(0, max_frame_age_ms);
                            if !l_img.is_null() {
                                cache.set_last_read_seq(seq);
                                img = l_img;
                                if idx == 0 {
                                    primary_age_ms = age;
                                    primary_source = "scstream_live";
                                }
                            }
                        }
                    }
                    Err(e) => err = e,
                }
            }

            if img.is_null() {
                let (s_img, s_err, s_to) = capture_one_shot_image(&filter, tw, th, show_cursor);
                img = s_img;
                if !s_img.is_null() && idx == 0 {
                    primary_source = if use_stream_cache { "oneshot_fallback" } else { "oneshot" };
                    primary_age_ms = 0;
                }
                if s_err.is_some() {
                    err = s_err;
                }
                if s_to {
                    timed_out = true;
                }
            }
            raw_images[idx] = img;
            if let Some(e) = err {
                last_cap_err = Some(e);
            }
            if timed_out {
                last_cap_timed_out = true;
            }
        }

        let primary_hash = if !raw_images[0].is_null() {
            compute_cg_image_frame_hash(raw_images[0])
        } else {
            0
        };
        let baseline_front = NSWorkspace::sharedWorkspace().frontmostApplication();
        let baseline_pid = baseline_front.as_ref().map(|a| a.processIdentifier()).unwrap_or(0);
        let baseline_name = baseline_front
            .as_ref()
            .and_then(|a| a.localizedName().map(|s| s.to_string()))
            .unwrap_or_default();
        let primary_cache = shared_cache();
        let pulse = primary_cache.snapshot_visual_pulse(baseline_pid, &baseline_name);
        primary_cache.mark_visual_baseline(baseline_pid);

        let protected = collect_protected_windows_on_screens(&screen_bounds, exclude_pid, cursor_pid);
        drop(guard);

        // Phase 2 (off-lock, parallel): JPEG + Base64 encode all displays
        let send_imgs: Vec<SendRawImg> = raw_images.into_iter().map(SendRawImg).collect();
        let encoded: Vec<Option<serde_json::Value>> = std::thread::scope(|s| {
            let handles: Vec<_> = send_imgs
                .into_iter()
                .enumerate()
                .map(|(idx, raw_img)| {
                    let bounds = screen_bounds[idx];
                    let is_cursor = cursor_flags[idx];
                    s.spawn(move || {
                        let raw_img = raw_img;
                        let ptr = raw_img.0;
                        if ptr.is_null() {
                            return None;
                        }
                        let actual_w = unsafe { CGImageGetWidth(ptr) };
                        let actual_h = unsafe { CGImageGetHeight(ptr) };
                        let jpeg = encode_cg_image_as_jpeg(ptr, q);
                        release_cg_image(ptr);
                        let bytes = jpeg.filter(|b| !b.is_empty())?;
                        let label = if total <= 1 {
                            format!("screen 1 of 1 — cursor is here (image dimensions: {actual_w}x{actual_h} pixels)")
                        } else if is_cursor {
                            format!("screen {} of {total} — cursor is on this screen (primary focus) (image dimensions: {actual_w}x{actual_h} pixels)", idx + 1)
                        } else {
                            format!("screen {} of {total} — secondary screen (image dimensions: {actual_w}x{actual_h} pixels)", idx + 1)
                        };
                        Some(serde_json::json!({
                            "screenIndex": idx + 1,
                            "label": label,
                            "isCursorScreen": is_cursor,
                            "base64": base64::engine::general_purpose::STANDARD.encode(bytes),
                            "mimeType": "image/jpeg",
                            "imageWidth": actual_w,
                            "imageHeight": actual_h,
                            "logicalOriginX": bounds.origin.x,
                            "logicalOriginY": bounds.origin.y,
                            "logicalWidth": bounds.size.width,
                            "logicalHeight": bounds.size.height,
                        }))
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().ok().flatten()).collect()
        });

        let screens: Vec<serde_json::Value> = encoded.into_iter().flatten().collect();
        let elapsed_ms = t_start.elapsed().as_millis() as i64;
        if screens.is_empty() {
            let err_msg = if last_cap_timed_out {
                "ScreenCaptureKit frame capture timed out".to_string()
            } else {
                last_cap_err
                    .as_ref()
                    .map(|e| e.localizedDescription().to_string())
                    .unwrap_or_else(|| "No display frame captured".to_string())
            };
            return serde_json::json!({
                "ok": false,
                "errorCode": classify_sck_error_code(last_cap_err.as_deref(), last_cap_timed_out),
                "error": err_msg,
                "recordingActive": recording_active,
                "excludedWindowCount": 0,
                "captureMs": elapsed_ms,
            })
            .to_string();
        }

        serde_json::json!({
            "ok": true,
            "unchanged": false,
            "screenChanged": primary_changed,
            "roiChanged": primary_roi_changed,
            "frameSource": primary_source,
            "frameAgeMs": primary_age_ms,
            "frameHash": primary_hash.to_string(),
            "streamSeq": pulse["seq"],
            "motionActive": pulse["motionActive"],
            "quietMs": pulse["quietMs"],
            "lastChangeRatio": pulse["lastChangeRatio"],
            "recordingActive": recording_active,
            "excludedWindowCount": 0,
            "captureMs": elapsed_ms,
            "screens": screens,
            "cursorX": cursor_cg.x,
            "cursorY": cursor_cg.y,
            "activeSystemOverlays": [],
            "protectedWindows": protected,
        })
        .to_string()
    })
}
