//! Pure-Rust persistent 5fps `SCStream` real-time frame cache & zero-encode visual pulse.
//! Replaces `helper/bridge/bridge_capture_stream.m`.

use super::epoch::reset_action_epoch_seqs;
use super::pixels::{
    compute_bgra_pixel_buffer_hash_and_sig, compute_bgra_pixel_buffer_roi_hash,
    compute_signature_diff_ratio, CVPixelBufferRelease, CVPixelBufferRetain, HALO_SIG_LEN,
};
use super::sck_config::make_low_overhead_stream_config;
use crate::macos_bridge::CGRect;
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_app_kit::NSWorkspace;
use objc2_core_foundation::{CFDictionary, CFRetained};
use objc2_core_media::CMSampleBuffer;
use objc2_foundation::{NSError, NSNumber, NSObject, NSObjectProtocol, NSString};
use objc2_screen_capture_kit::{
    SCContentFilter, SCDisplay, SCFrameStatus, SCStream, SCStreamDelegate, SCStreamFrameInfoStatus,
    SCStreamOutput, SCStreamOutputType,
};
use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

unsafe extern "C" {
    fn CGDisplayBounds(display: u32) -> CGRect;
}

pub(super) struct FrameState {
    pub(super) latest_buffer: *mut c_void,
    pub(super) latest_seq: u64,
    pub(super) latest_hash: u64,
    pub(super) last_read_seq: u64,
    pub(super) latest_frame_at: Option<Instant>,
    pub(super) latest_sig: [u8; HALO_SIG_LEN],
    pub(super) has_latest_sig: bool,
    pub(super) baseline_sig: [u8; HALO_SIG_LEN],
    pub(super) has_baseline_sig: bool,
    pub(super) baseline_seq: u64,
    pub(super) baseline_front_pid: i32,
    pub(super) last_change_ratio: f64,
    pub(super) last_meaningful_change_at: Option<Instant>,
    pub(super) running: bool,
    pub(super) display_id: u32,
    pub(super) width: usize,
    pub(super) height: usize,
    pub(super) show_cursor: bool,
    pub(super) last_filter_front_pid: i32,
    pub(super) frontmost_changed_at: Option<Instant>,
}

unsafe impl Send for FrameState {}

impl Default for FrameState {
    fn default() -> Self {
        Self {
            latest_buffer: ptr::null_mut(),
            latest_seq: 0,
            latest_hash: 0,
            last_read_seq: 0,
            latest_frame_at: None,
            latest_sig: [0u8; HALO_SIG_LEN],
            has_latest_sig: false,
            baseline_sig: [0u8; HALO_SIG_LEN],
            has_baseline_sig: false,
            baseline_seq: 0,
            baseline_front_pid: 0,
            last_change_ratio: 0.0,
            last_meaningful_change_at: None,
            running: false,
            display_id: 0,
            width: 0,
            height: 0,
            show_cursor: false,
            last_filter_front_pid: 0,
            frontmost_changed_at: None,
        }
    }
}

impl Drop for FrameState {
    fn drop(&mut self) {
        if !self.latest_buffer.is_null() {
            unsafe { CVPixelBufferRelease(self.latest_buffer) };
            self.latest_buffer = ptr::null_mut();
        }
    }
}

pub(super) struct StreamInner {
    pub(super) state: Mutex<FrameState>,
    pub(super) cond: Condvar,
    pub(super) sample_queue: DispatchRetained<DispatchQueue>,
    pub(super) stream: Mutex<Option<SendStream>>,
}

pub(super) struct SendStream(pub(super) Retained<SCStream>);
unsafe impl Send for SendStream {}

struct DelegateIvars {
    inner: Arc<StreamInner>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = DelegateIvars]
    struct HaloStreamDelegate;

    unsafe impl NSObjectProtocol for HaloStreamDelegate {}

    unsafe impl SCStreamOutput for HaloStreamDelegate {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        unsafe fn stream_did_output_sample_buffer_of_type(
            &self,
            _stream: &SCStream,
            sample_buffer: &CMSampleBuffer,
            r#type: SCStreamOutputType,
        ) {
            if r#type != SCStreamOutputType::Screen {
                return;
            }
            if !unsafe { sample_buffer.is_valid() } {
                return;
            }
            let attachments_arr = unsafe { sample_buffer.sample_attachments_array(false) };
            if let Some(arr) = attachments_arr
                && arr.count() > 0
            {
                let dict_ptr = unsafe { arr.value_at_index(0) };
                if !dict_ptr.is_null() {
                    let key_ptr = (unsafe { SCStreamFrameInfoStatus } as *const NSString).cast::<c_void>();
                    let dict: &CFDictionary = unsafe { &*dict_ptr.cast::<CFDictionary>() };
                    let status_val = unsafe { dict.value(key_ptr) };
                    if !status_val.is_null() {
                        let num = unsafe { &*status_val.cast::<NSNumber>() };
                        if num.integerValue() != SCFrameStatus::Complete.0 {
                            return;
                        }
                    }
                }
            }
            let Some(pix_ret) = (unsafe { sample_buffer.image_buffer() }) else {
                return;
            };
            let pix_ptr = CFRetained::as_ptr(&pix_ret).as_ptr().cast::<c_void>();
            unsafe { CVPixelBufferRetain(pix_ptr) };

            let mut new_sig = [0u8; HALO_SIG_LEN];
            let frame_hash = compute_bgra_pixel_buffer_hash_and_sig(pix_ptr, Some(&mut new_sig));
            let now = Instant::now();
            let inner = &self.ivars().inner;
            let mut st = inner.state.lock().unwrap_or_else(|e| e.into_inner());
            let step_diff = if st.has_latest_sig {
                compute_signature_diff_ratio(&st.latest_sig, &new_sig)
            } else {
                0.0
            };
            if !st.latest_buffer.is_null() {
                unsafe { CVPixelBufferRelease(st.latest_buffer) };
            }
            st.latest_buffer = pix_ptr;
            st.latest_seq += 1;
            st.latest_hash = frame_hash;
            st.latest_sig = new_sig;
            st.has_latest_sig = true;
            st.latest_frame_at = Some(now);
            st.last_change_ratio = step_diff;
            if step_diff >= 0.015 {
                st.last_meaningful_change_at = Some(now);
            }
            inner.cond.notify_all();
        }
    }

    unsafe impl SCStreamDelegate for HaloStreamDelegate {
        #[unsafe(method(stream:didStopWithError:))]
        unsafe fn stream_did_stop_with_error(&self, _stream: &SCStream, _error: &NSError) {
            let inner = &self.ivars().inner;
            let mut st = inner.state.lock().unwrap_or_else(|e| e.into_inner());
            st.running = false;
            inner.cond.notify_all();
        }
    }
);

pub(super) struct StreamFrameCache {
    pub(super) inner: Arc<StreamInner>,
}

impl StreamFrameCache {
    pub(super) fn new() -> Self {
        let queue = DispatchQueue::new("me.evanlong.halo.sck.stream", None);
        Self {
            inner: Arc::new(StreamInner {
                state: Mutex::new(FrameState::default()),
                cond: Condvar::new(),
                sample_queue: queue,
                stream: Mutex::new(None),
            }),
        }
    }

    pub(super) fn set_last_read_seq(&self, seq: u64) {
        self.inner.state.lock().unwrap_or_else(|e| e.into_inner()).last_read_seq = seq;
    }

    fn clear_buffered_frame(&self) {
        {
            let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            if !st.latest_buffer.is_null() {
                unsafe { CVPixelBufferRelease(st.latest_buffer) };
                st.latest_buffer = ptr::null_mut();
            }
            st.latest_seq = 0;
            st.latest_hash = 0;
            st.last_read_seq = 0;
            st.latest_frame_at = None;
            st.has_latest_sig = false;
            st.has_baseline_sig = false;
            st.baseline_seq = 0;
            st.baseline_front_pid = 0;
            st.last_change_ratio = 0.0;
            st.last_meaningful_change_at = None;
            self.inner.cond.notify_all();
        }
        reset_action_epoch_seqs();
    }

    pub(super) fn snapshot_seq_hash_roi(&self, norm_x: f64, norm_y: f64) -> (u64, u64, u64) {
        let (seq, hash, retained) = {
            let st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            let r = if !st.latest_buffer.is_null() && norm_x >= 0.0 && norm_y >= 0.0 {
                unsafe { CVPixelBufferRetain(st.latest_buffer) }
            } else {
                ptr::null_mut()
            };
            (st.latest_seq, st.latest_hash, r)
        };
        let roi_hash = if !retained.is_null() {
            let h = compute_bgra_pixel_buffer_roi_hash(retained, norm_x, norm_y);
            unsafe { CVPixelBufferRelease(retained) };
            h
        } else {
            0
        };
        (seq, hash, roi_hash)
    }

    pub(super) fn mark_visual_baseline(&self, front_pid: i32) {
        let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
        st.baseline_seq = st.latest_seq;
        if st.has_latest_sig {
            st.baseline_sig = st.latest_sig;
            st.has_baseline_sig = true;
        } else {
            st.has_baseline_sig = false;
        }
        if front_pid > 0 {
            st.baseline_front_pid = front_pid;
        }
    }

    pub(super) fn snapshot_visual_pulse(&self, front_pid: i32, front_app: &str) -> serde_json::Value {
        let now = Instant::now();
        let st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
        let running = st.running;
        let seq = st.latest_seq;
        let baseline_seq = st.baseline_seq;
        let frame_age_ms: i64 = st
            .latest_frame_at
            .map(|t| now.saturating_duration_since(t).as_millis() as i64)
            .unwrap_or(-1);
        let quiet_ms: i64 = st
            .last_meaningful_change_at
            .map(|t| now.saturating_duration_since(t).as_millis() as i64)
            .unwrap_or(9999);
        let last_change_ratio = st.last_change_ratio;
        let drift_ratio = if st.has_baseline_sig && st.has_latest_sig {
            compute_signature_diff_ratio(&st.baseline_sig, &st.latest_sig)
        } else {
            0.0
        };
        let motion_active = running
            && st
                .last_meaningful_change_at
                .is_some_and(|t| now.saturating_duration_since(t) < Duration::from_millis(420))
            && last_change_ratio >= 0.015;
        let front_changed =
            st.baseline_front_pid > 0 && front_pid > 0 && front_pid != st.baseline_front_pid;
        let scene_shifted = front_changed || drift_ratio >= 0.24;

        serde_json::json!({
            "running": running,
            "seq": seq,
            "baselineSeq": baseline_seq,
            "frameAgeMs": frame_age_ms,
            "quietMs": quiet_ms,
            "motionActive": motion_active,
            "lastChangeRatio": (last_change_ratio * 1000.0).round() / 1000.0,
            "driftRatio": (drift_ratio * 1000.0).round() / 1000.0,
            "frontmostApp": front_app,
            "frontmostPid": front_pid,
            "frontmostChangedSinceBaseline": front_changed,
            "sceneShifted": scene_shifted,
        })
    }

    pub(super) fn current_display_bounds(&self) -> CGRect {
        let did = self.inner.state.lock().unwrap_or_else(|e| e.into_inner()).display_id;
        if did == 0 {
            CGRect::default()
        } else {
            unsafe { CGDisplayBounds(did) }
        }
    }

    pub(super) fn stop_stream(&self) {
        let old = self.inner.stream.lock().unwrap_or_else(|e| e.into_inner()).take();
        {
            let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            st.running = false;
            st.display_id = 0;
        }
        self.clear_buffered_frame();
        if let Some(SendStream(s)) = old {
            let pair = Arc::new((Mutex::new(false), Condvar::new()));
            let pair_cb = Arc::clone(&pair);
            let block = RcBlock::new(move |_err: *mut NSError| {
                let (lock, cv) = &*pair_cb;
                *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
                cv.notify_all();
            });
            unsafe { s.stopCaptureWithCompletionHandler(Some(&block)) };
            let deadline = Instant::now() + Duration::from_millis(1500);
            let (lock, cv) = &*pair;
            let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
            while !*g {
                let now = Instant::now();
                if now >= deadline {
                    break;
                }
                let (next, res) = cv
                    .wait_timeout(g, deadline - now)
                    .unwrap_or_else(|e| e.into_inner());
                g = next;
                if res.timed_out() {
                    break;
                }
            }
        }
    }

    pub(super) fn ensure_running_for_display(
        &self,
        display: &SCDisplay,
        filter: &SCContentFilter,
        target_w: usize,
        target_h: usize,
        show_cursor: bool,
    ) -> Result<(), Option<Retained<NSError>>> {
        let now = Instant::now();
        let display_id = unsafe { display.displayID() };
        let front_pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|a| a.processIdentifier())
            .unwrap_or(0);
        {
            let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.running
                && st.display_id == display_id
                && st.width == target_w
                && st.height == target_h
                && st.show_cursor == show_cursor
                && self.inner.stream.lock().unwrap_or_else(|e| e.into_inner()).is_some()
            {
                if front_pid > 0 && st.last_filter_front_pid > 0 && front_pid != st.last_filter_front_pid {
                    st.frontmost_changed_at = Some(now);
                    st.last_filter_front_pid = front_pid;
                } else if front_pid > 0 && st.last_filter_front_pid == 0 {
                    st.last_filter_front_pid = front_pid;
                }
                return Ok(());
            }
        }

        self.stop_stream();
        let cfg = make_low_overhead_stream_config(target_w, target_h, show_cursor, true);
        let partial = HaloStreamDelegate::alloc().set_ivars(DelegateIvars {
            inner: Arc::clone(&self.inner),
        });
        let delegate: Retained<HaloStreamDelegate> = unsafe { msg_send![super(partial), init] };
        let del_proto: &ProtocolObject<dyn SCStreamDelegate> = ProtocolObject::from_ref(&*delegate);
        let out_proto: &ProtocolObject<dyn SCStreamOutput> = ProtocolObject::from_ref(&*delegate);
        let stream = unsafe {
            SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                filter,
                &cfg,
                Some(del_proto),
            )
        };
        if let Err(err) = unsafe {
            stream.addStreamOutput_type_sampleHandlerQueue_error(
                out_proto,
                SCStreamOutputType::Screen,
                Some(&self.inner.sample_queue),
            )
        } {
            return Err(Some(err));
        }

        struct StartRes(Option<Retained<NSError>>);
        unsafe impl Send for StartRes {}
        let pair = Arc::new((Mutex::new(None::<StartRes>), Condvar::new()));
        let pair_cb = Arc::clone(&pair);
        let block = RcBlock::new(move |err: *mut NSError| {
            let e = unsafe { Retained::retain(err) };
            let (lock, cv) = &*pair_cb;
            *lock.lock().unwrap_or_else(|e| e.into_inner()) = Some(StartRes(e));
            cv.notify_all();
        });
        unsafe { stream.startCaptureWithCompletionHandler(Some(&block)) };
        let deadline = Instant::now() + Duration::from_secs(3);
        let (lock, cv) = &*pair;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        while g.is_none() {
            let now_t = Instant::now();
            if now_t >= deadline {
                unsafe { stream.stopCaptureWithCompletionHandler(None) };
                return Err(None);
            }
            let (next, res) = cv
                .wait_timeout(g, deadline - now_t)
                .unwrap_or_else(|e| e.into_inner());
            g = next;
            if res.timed_out() && g.is_none() {
                unsafe { stream.stopCaptureWithCompletionHandler(None) };
                return Err(None);
            }
        }
        if let Some(StartRes(Some(err))) = g.take() {
            unsafe { stream.stopCaptureWithCompletionHandler(None) };
            return Err(Some(err));
        }

        *self.inner.stream.lock().unwrap_or_else(|e| e.into_inner()) = Some(SendStream(stream));
        {
            let mut st = self.inner.state.lock().unwrap_or_else(|e| e.into_inner());
            st.display_id = display_id;
            st.width = target_w;
            st.height = target_h;
            st.show_cursor = show_cursor;
            st.running = true;
            st.last_filter_front_pid = front_pid;
            st.frontmost_changed_at = None;
            let first_deadline = Instant::now() + Duration::from_millis(180);
            let mut guard = st;
            while guard.running && guard.latest_buffer.is_null() {
                let cur = Instant::now();
                if cur >= first_deadline {
                    break;
                }
                let (next, _) = self
                    .inner
                    .cond
                    .wait_timeout(guard, first_deadline - cur)
                    .unwrap_or_else(|e| e.into_inner());
                guard = next;
            }
        }
        Ok(())
    }
}
