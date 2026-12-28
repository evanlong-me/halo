//! Pure-Rust action epoch tracker for event-driven post-action freshness barriers.
//! Replaces the epoch state in `helper/bridge/bridge_capture_epoch.m`.

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

#[derive(Clone, Copy, Default)]
pub(super) struct ActionEpoch {
    pub(super) start_seq: u64,
    pub(super) start_hash: u64,
    pub(super) start_roi_hash: u64,
    pub(super) roi_norm_x: f64,
    pub(super) roi_norm_y: f64,
    pub(super) start_at: Option<Instant>,
    pub(super) end_at: Option<Instant>,
    pub(super) expect_window_change: bool,
}

static ACTION_EPOCH: OnceLock<Mutex<ActionEpoch>> = OnceLock::new();

fn epoch_slot() -> &'static Mutex<ActionEpoch> {
    ACTION_EPOCH.get_or_init(|| {
        Mutex::new(ActionEpoch {
            roi_norm_x: -1.0,
            roi_norm_y: -1.0,
            ..Default::default()
        })
    })
}

pub(super) fn snapshot_action_epoch() -> ActionEpoch {
    *epoch_slot().lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn reset_action_epoch_seqs() {
    let mut g = epoch_slot().lock().unwrap_or_else(|e| e.into_inner());
    g.start_seq = 0;
    g.start_hash = 0;
    g.start_roi_hash = 0;
}

pub(crate) fn capture_mark_action_start(expect_window_change: bool) {
    let (seq, hash, _) = super::stream_fresh::shared_snapshot_seq_hash_roi(-1.0, -1.0);
    let mut g = epoch_slot().lock().unwrap_or_else(|e| e.into_inner());
    g.start_seq = seq;
    g.start_hash = hash;
    g.start_roi_hash = 0;
    g.roi_norm_x = -1.0;
    g.roi_norm_y = -1.0;
    g.start_at = Some(Instant::now());
    g.end_at = None;
    g.expect_window_change = expect_window_change;
}

pub(crate) fn capture_mark_action_start_at(
    expect_window_change: bool,
    target_x: f64,
    target_y: f64,
) {
    let bounds = super::stream_fresh::shared_display_bounds();
    let mut norm_x = -1.0;
    let mut norm_y = -1.0;
    if bounds.size.width > 1.0
        && bounds.size.height > 1.0
        && target_x.is_finite()
        && target_y.is_finite()
    {
        let rx = (target_x - bounds.origin.x) / bounds.size.width;
        let ry = (target_y - bounds.origin.y) / bounds.size.height;
        if (-0.05..=1.05).contains(&rx) && (-0.05..=1.05).contains(&ry) {
            norm_x = rx.clamp(0.0, 1.0);
            norm_y = ry.clamp(0.0, 1.0);
        }
    }
    let (seq, hash, roi_hash) = super::stream_fresh::shared_snapshot_seq_hash_roi(norm_x, norm_y);
    let mut g = epoch_slot().lock().unwrap_or_else(|e| e.into_inner());
    g.start_seq = seq;
    g.start_hash = hash;
    g.start_roi_hash = roi_hash;
    g.roi_norm_x = norm_x;
    g.roi_norm_y = norm_y;
    g.start_at = Some(Instant::now());
    g.end_at = None;
    g.expect_window_change = expect_window_change;
}

pub(crate) fn capture_reset_action_epoch() {
    let mut g = epoch_slot().lock().unwrap_or_else(|e| e.into_inner());
    *g = ActionEpoch {
        roi_norm_x: -1.0,
        roi_norm_y: -1.0,
        ..Default::default()
    };
}

pub(crate) fn capture_mark_action_end() {
    let expect_win = {
        let mut g = epoch_slot().lock().unwrap_or_else(|e| e.into_inner());
        g.end_at = Some(Instant::now());
        g.expect_window_change
    };
    if expect_win {
        super::sck_config::invalidate_cached_shareable_content();
    }
}
