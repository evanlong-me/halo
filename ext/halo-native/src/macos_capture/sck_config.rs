//! Pure-Rust ScreenCaptureKit configuration, recording detection, error classification,
//! and cached `SCShareableContent` acquisition.

use block2::RcBlock;
use objc2::msg_send;
use objc2::rc::Retained;
use objc2_core_foundation::CGRect as ObjCGRect;
use objc2_core_graphics::kCGColorSpaceSRGB;
use objc2_core_media::CMTime;
use objc2_foundation::NSError;
use objc2_screen_capture_kit::{
    SCCaptureResolutionType, SCShareableContent, SCStreamConfiguration, SCStreamErrorCode,
    SCStreamErrorDomain,
};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const K_CV_PIXEL_FORMAT_TYPE_32BGRA: u32 = 0x4247_5241; // 'BGRA'

fn is_recorder_overlay_bundle(lower_bid: &str) -> bool {
    matches!(
        lower_bid,
        "com.apple.quicktimeplayerx"
            | "com.obsproject.obs-studio"
            | "com.loom.desktop"
            | "com.wulkano.kap"
            | "com.getkap"
            | "cc.ffitch.shottr"
            | "com.snipaste"
            | "com.focusee"
            | "com.rapidemo"
            | "com.cap.desktop"
    ) || lower_bid.starts_with("pl.maketheweb.cleanshot")
        || lower_bid.starts_with("com.cleanshot.")
        || lower_bid.starts_with("com.timpler.screenstudio")
        || lower_bid.starts_with("com.screenstudio")
        || lower_bid.starts_with("com.techsmith.snagit")
        || lower_bid.starts_with("com.techsmith.camtasia")
        || lower_bid.starts_with("com.telestream.screenflow")
        || lower_bid.starts_with("com.tella.")
}

fn is_meeting_share_overlay_bundle(lower_bid: &str) -> bool {
    matches!(
        lower_bid,
        "us.zoom.xos"
            | "com.microsoft.teams2"
            | "com.larksuite.larkapp"
            | "com.electron.lark"
            | "com.tencent.meeting"
    )
}

pub(super) fn detect_recording_active(content: &SCShareableContent) -> bool {
    unsafe {
        for win in content.windows() {
            if !win.isOnScreen() {
                continue;
            }
            let Some(owner) = win.owningApplication() else {
                continue;
            };
            let lower_bid = owner.bundleIdentifier().to_string().to_ascii_lowercase();
            let layer = win.windowLayer();
            let frame = win.frame();
            if crate::macos_bridge::is_always_excluded_recorder_bundle(&lower_bid)
                || (is_recorder_overlay_bundle(&lower_bid) && layer > 0)
                || ((lower_bid == "com.apple.controlcenter"
                    || lower_bid == "com.apple.systemuiserver")
                    && layer > 25)
                || (is_meeting_share_overlay_bundle(&lower_bid)
                    && layer > 0
                    && (frame.size.height <= 140.0 || frame.size.width <= 420.0))
            {
                return true;
            }
        }
    }
    false
}

pub(super) fn classify_sck_error_code(err: Option<&NSError>, timed_out: bool) -> &'static str {
    if timed_out {
        return "timeout";
    }
    let Some(e) = err else {
        return "unknown";
    };
    let domain = e.domain().to_string();
    let sck_domain = unsafe { SCStreamErrorDomain.to_string() };
    if domain == sck_domain && e.code() == SCStreamErrorCode::UserDeclined.0 {
        return "permission_denied";
    }
    let desc = e.localizedDescription().to_string().to_ascii_lowercase();
    if desc.contains("declined") || desc.contains("permission") || desc.contains("denied") {
        return "permission_denied";
    }
    "sck_error"
}

static CAPTURE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

pub(super) fn capture_lock() -> &'static Mutex<()> {
    CAPTURE_LOCK.get_or_init(|| Mutex::new(()))
}

struct SendContent(Retained<SCShareableContent>);
unsafe impl Send for SendContent {}

struct CachedContent {
    content: Option<SendContent>,
    cached_at: Option<Instant>,
}

static CACHED_CONTENT: OnceLock<Mutex<CachedContent>> = OnceLock::new();

fn content_cache() -> &'static Mutex<CachedContent> {
    CACHED_CONTENT.get_or_init(|| {
        Mutex::new(CachedContent {
            content: None,
            cached_at: None,
        })
    })
}

pub(super) fn invalidate_cached_shareable_content() {
    if let Ok(mut g) = content_cache().lock() {
        g.cached_at = None;
    }
}

pub(super) fn fetch_shareable_content_cached(
    force_refresh: bool,
) -> (Option<Retained<SCShareableContent>>, Option<Retained<NSError>>, bool) {
    if !force_refresh
        && let Ok(g) = content_cache().lock()
        && let (Some(c), Some(at)) = (&g.content, g.cached_at)
        && at.elapsed() < Duration::from_millis(150)
    {
        return (Some(c.0.clone()), None, false);
    }

    struct SendResult {
        content: Option<Retained<SCShareableContent>>,
        err: Option<Retained<NSError>>,
    }
    unsafe impl Send for SendResult {}

    let pair = Arc::new((Mutex::new(None::<SendResult>), Condvar::new()));
    let pair_cb = Arc::clone(&pair);
    let block = RcBlock::new(move |content: *mut SCShareableContent, err: *mut NSError| {
        let c = unsafe { Retained::retain(content) };
        let e = unsafe { Retained::retain(err) };
        let (lock, cv) = &*pair_cb;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        *g = Some(SendResult { content: c, err: e });
        cv.notify_all();
    });

    unsafe {
        SCShareableContent::getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler(
            false,
            true,
            &block,
        );
    }

    let deadline = Instant::now() + Duration::from_secs(6);
    let (lock, cv) = &*pair;
    let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut timed_out = false;
    while g.is_none() {
        let now = Instant::now();
        if now >= deadline {
            timed_out = true;
            break;
        }
        let (next, res) = cv
            .wait_timeout(g, deadline - now)
            .unwrap_or_else(|e| e.into_inner());
        g = next;
        if res.timed_out() && g.is_none() {
            timed_out = true;
            break;
        }
    }

    let res = g.take();
    if timed_out {
        if let Ok(mut c) = content_cache().lock() {
            c.content = None;
            c.cached_at = None;
        }
        return (None, res.and_then(|r| r.err), true);
    }
    let Some(r) = res else {
        return (None, None, true);
    };
    if let Some(ref content) = r.content
        && !unsafe { content.displays() }.is_empty()
    {
        if let Ok(mut c) = content_cache().lock() {
            c.content = Some(SendContent(content.clone()));
            c.cached_at = Some(Instant::now());
        }
        return (Some(content.clone()), r.err, false);
    }
    if let Ok(mut c) = content_cache().lock() {
        c.content = None;
        c.cached_at = None;
    }
    (None, r.err, false)
}

pub(super) fn make_low_overhead_stream_config(
    target_w: usize,
    target_h: usize,
    show_cursor: bool,
    for_continuous_stream: bool,
) -> Retained<SCStreamConfiguration> {
    unsafe {
        let cfg = SCStreamConfiguration::new();
        cfg.setWidth(target_w);
        cfg.setHeight(target_h);
        cfg.setSourceRect(ObjCGRect::ZERO);
        cfg.setDestinationRect(ObjCGRect::ZERO);
        cfg.setShowsCursor(show_cursor);
        cfg.setCapturesAudio(false);
        cfg.setScalesToFit(true);
        cfg.setPreservesAspectRatio(true);
        cfg.setCaptureResolution(SCCaptureResolutionType::Best);
        let _: () = msg_send![&*cfg, setIncludeChildWindows: true];
        cfg.setPixelFormat(K_CV_PIXEL_FORMAT_TYPE_32BGRA);
        cfg.setColorSpaceName(kCGColorSpaceSRGB);
        if for_continuous_stream {
            // Damage-driven up to 5 FPS (200ms min interval)
            cfg.setMinimumFrameInterval(CMTime::new(1, 5));
            cfg.setQueueDepth(2);
        }
        cfg
    }
}
