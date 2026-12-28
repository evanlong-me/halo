//! Motion-aware settling & fresh-frame extraction barriers for `StreamFrameCache`.

use super::epoch::snapshot_action_epoch;
use super::pixels::{
    compute_bgra_pixel_buffer_roi_hash, create_srgb_cg_image_from_bgra_pixel_buffer,
    CVPixelBufferRelease, CVPixelBufferRetain,
};
use super::stream::StreamFrameCache;
use crate::macos_bridge::CGRect;
use objc2_app_kit::NSWorkspace;
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

impl StreamFrameCache {
    pub(super) fn copy_latest_image(
        &self,
        expected_seq: u64,
        max_frame_age_ms: i32,
    ) -> (*mut c_void, u64, i64, bool) {
        let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.running
            && let Some(switched_at) = st.frontmost_changed_at
            && st.latest_frame_at.is_none_or(|ft| ft < switched_at)
        {
            let deadline = Instant::now() + Duration::from_millis(120);
            while st.running && st.latest_frame_at.is_none_or(|ft| ft < switched_at) {
                let cur = Instant::now();
                if cur >= deadline {
                    break;
                }
                let (next, _) = self
                    .inner
                    .cond
                    .wait_timeout(st, deadline - cur)
                    .unwrap_or_else(|e| e.into_inner());
                st = next;
            }
        }
        let seq = st.latest_seq;
        let age_ms: i64 = st
            .latest_frame_at
            .map(|t| Instant::now().saturating_duration_since(t).as_millis() as i64)
            .unwrap_or(-1);
        let stale_switch = st
            .frontmost_changed_at
            .is_some_and(|sw| st.latest_frame_at.is_none_or(|ft| ft < sw));
        let stale_age = !st.running && max_frame_age_ms > 0 && (age_ms < 0 || age_ms > max_frame_age_ms as i64);
        if st.latest_buffer.is_null() || stale_switch || stale_age {
            return (ptr::null_mut(), seq, age_ms, false);
        }
        if expected_seq > 0 && seq > 0 && seq == expected_seq {
            return (ptr::null_mut(), seq, age_ms, true);
        }
        let retained = unsafe { CVPixelBufferRetain(st.latest_buffer) };
        drop(st);
        let img = create_srgb_cg_image_from_bgra_pixel_buffer(retained);
        unsafe { CVPixelBufferRelease(retained) };
        (img, seq, age_ms, false)
    }

    pub(super) fn copy_fresh_image_after_action(&self, budget_ms: i32) -> (*mut c_void, u64, bool, bool, i64) {
        let ep = snapshot_action_epoch();
        let now = Instant::now();
        let start_at = ep
            .start_at
            .filter(|t| now.saturating_duration_since(*t) <= Duration::from_secs(10))
            .unwrap_or_else(|| now - Duration::from_millis(10));
        let end_at = ep.end_at.filter(|t| *t >= start_at).unwrap_or(now);
        let min_frame_at = start_at - Duration::from_millis(5);
        let budget = if budget_ms > 40 {
            budget_ms.min(1500) as u64
        } else {
            280
        };
        let deadline = now + Duration::from_millis(budget);
        let settle_quiet = Duration::from_millis(if ep.expect_window_change { 160 } else { 110 });

        let mut retained = ptr::null_mut();
        let mut picked_seq = 0u64;
        let mut picked_at = None;
        let mut detected_change = false;
        let mut detected_roi = false;
        let mut first_change_at: Option<Instant> = None;
        let mut last_checked_seq = 0u64;

        let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
        while st.running {
            let has_newer = !st.latest_buffer.is_null()
                && st.latest_seq > ep.start_seq
                && st.latest_frame_at.is_some_and(|ft| ft >= min_frame_at);
            if has_newer && st.latest_seq != last_checked_seq {
                last_checked_seq = st.latest_seq;
                let full_changed =
                    ep.start_hash != 0 && st.latest_hash != 0 && st.latest_hash != ep.start_hash;
                let mut roi_changed = false;
                if ep.start_roi_hash != 0 && ep.roi_norm_x >= 0.0 && ep.roi_norm_y >= 0.0 {
                    let probe = unsafe { CVPixelBufferRetain(st.latest_buffer) };
                    drop(st);
                    let cur_roi = compute_bgra_pixel_buffer_roi_hash(probe, ep.roi_norm_x, ep.roi_norm_y);
                    unsafe { CVPixelBufferRelease(probe) };
                    st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
                    roi_changed = cur_roi != 0 && cur_roi != ep.start_roi_hash;
                }
                if full_changed
                    || roi_changed
                    || (ep.start_hash == 0 && st.latest_frame_at.is_some_and(|ft| ft >= end_at))
                {
                    detected_change = true;
                    if roi_changed {
                        detected_roi = true;
                    }
                    if first_change_at.is_none() {
                        first_change_at = Some(Instant::now());
                    }
                }
            }

            let cur = Instant::now();
            if detected_change && !st.latest_buffer.is_null() {
                let quiet_elapsed = st
                    .latest_frame_at
                    .map(|ft| cur.saturating_duration_since(ft))
                    .unwrap_or_default();
                let since_first = first_change_at
                    .map(|t| cur.saturating_duration_since(t))
                    .unwrap_or_default();
                let max_settle = Duration::from_millis(if ep.expect_window_change {
                    550
                } else if st.last_change_ratio >= 0.04 {
                    360
                } else {
                    200
                });
                if quiet_elapsed >= settle_quiet || since_first >= max_settle || cur >= deadline {
                    retained = unsafe { CVPixelBufferRetain(st.latest_buffer) };
                    picked_seq = st.latest_seq;
                    picked_at = st.latest_frame_at;
                    break;
                }
                let wake_at = deadline
                    .min(st.latest_frame_at.unwrap_or(cur) + settle_quiet)
                    .min(first_change_at.unwrap_or(cur) + max_settle);
                if wake_at > cur {
                    let (next, _) = self
                        .inner
                        .cond
                        .wait_timeout(st, wake_at - cur)
                        .unwrap_or_else(|e| e.into_inner());
                    st = next;
                }
                continue;
            }
            if cur >= deadline {
                if !st.latest_buffer.is_null() {
                    retained = unsafe { CVPixelBufferRetain(st.latest_buffer) };
                    picked_seq = st.latest_seq;
                    picked_at = st.latest_frame_at;
                }
                break;
            }
            let (next, _) = self
                .inner
                .cond
                .wait_timeout(st, deadline - cur)
                .unwrap_or_else(|e| e.into_inner());
            st = next;
        }
        drop(st);
        let age_ms = picked_at
            .map(|t| Instant::now().saturating_duration_since(t).as_millis() as i64)
            .unwrap_or(-1);
        if retained.is_null() {
            return (ptr::null_mut(), picked_seq, detected_change, detected_roi, age_ms);
        }
        let img = create_srgb_cg_image_from_bgra_pixel_buffer(retained);
        unsafe { CVPixelBufferRelease(retained) };
        (img, picked_seq, detected_change, detected_roi, age_ms)
    }

    pub(super) fn copy_fresh_image_since_hash(&self, prev_hash: u64, budget_ms: i32) -> (*mut c_void, u64, bool) {
        let wait_ms = if budget_ms > 20 { budget_ms.min(800) as u64 } else { 140 };
        let deadline = Instant::now() + Duration::from_millis(wait_ms);
        let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
        while st.running
            && (st.latest_buffer.is_null() || (prev_hash != 0 && st.latest_hash == prev_hash))
        {
            let cur = Instant::now();
            if cur >= deadline {
                break;
            }
            let (next, _) = self
                .inner
                .cond
                .wait_timeout(st, deadline - cur)
                .unwrap_or_else(|e| e.into_inner());
            st = next;
        }
        let cur_hash = st.latest_hash;
        let retained = if !st.latest_buffer.is_null() {
            unsafe { CVPixelBufferRetain(st.latest_buffer) }
        } else {
            ptr::null_mut()
        };
        drop(st);
        let changed = !retained.is_null() && (prev_hash == 0 || cur_hash != prev_hash);
        if retained.is_null() {
            return (ptr::null_mut(), cur_hash, false);
        }
        let img = create_srgb_cg_image_from_bgra_pixel_buffer(retained);
        unsafe { CVPixelBufferRelease(retained) };
        (img, cur_hash, changed)
    }
}

struct Registry {
    primary: Option<Arc<StreamFrameCache>>,
    by_display: HashMap<u32, Arc<StreamFrameCache>>,
}

static STREAM_REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

fn registry() -> &'static Mutex<Registry> {
    STREAM_REGISTRY.get_or_init(|| {
        Mutex::new(Registry {
            primary: None,
            by_display: HashMap::new(),
        })
    })
}

pub(super) fn shared_cache() -> Arc<StreamFrameCache> {
    let mut r = registry().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(ref p) = r.primary {
        return Arc::clone(p);
    }
    let inst = Arc::new(StreamFrameCache::new());
    r.primary = Some(Arc::clone(&inst));
    inst
}

pub(super) fn cache_for_display_id(display_id: u32, set_primary: bool) -> Arc<StreamFrameCache> {
    let mut r = registry().lock().unwrap_or_else(|e| e.into_inner());
    let inst = r
        .by_display
        .entry(display_id)
        .or_insert_with(|| Arc::new(StreamFrameCache::new()))
        .clone();
    if set_primary || r.primary.is_none() {
        r.primary = Some(Arc::clone(&inst));
    }
    inst
}

pub(super) fn shared_snapshot_seq_hash_roi(norm_x: f64, norm_y: f64) -> (u64, u64, u64) {
    shared_cache().snapshot_seq_hash_roi(norm_x, norm_y)
}

pub(super) fn shared_display_bounds() -> CGRect {
    shared_cache().current_display_bounds()
}

pub(crate) fn capture_stream_stop() {
    let _guard = super::sck_config::capture_lock().lock().unwrap_or_else(|e| e.into_inner());
    let (all, primary) = {
        let mut r = registry().lock().unwrap_or_else(|e| e.into_inner());
        let all: Vec<_> = r.by_display.drain().map(|(_, v)| v).collect();
        let primary = r.primary.take();
        (all, primary)
    };
    for c in &all {
        c.stop_stream();
    }
    if let Some(p) = primary
        && !all.iter().any(|a| Arc::ptr_eq(a, &p))
    {
        p.stop_stream();
    }
}

pub(crate) fn capture_stream_mark_baseline() {
    let pid = NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .map(|a| a.processIdentifier())
        .unwrap_or(0);
    shared_cache().mark_visual_baseline(pid);
}

pub(crate) fn capture_stream_pulse_json() -> String {
    let front = NSWorkspace::sharedWorkspace().frontmostApplication();
    let pid = front.as_ref().map(|a| a.processIdentifier()).unwrap_or(0);
    let name = front
        .as_ref()
        .and_then(|a| a.localizedName().map(|s| s.to_string()))
        .unwrap_or_default();
    shared_cache().snapshot_visual_pulse(pid, &name).to_string()
}

pub(crate) fn stream_grab_fresh_cgimage(prev_hash: u64, wait_budget_ms: i32) -> (*mut c_void, u64, bool) {
    shared_cache().copy_fresh_image_since_hash(prev_hash, wait_budget_ms)
}
