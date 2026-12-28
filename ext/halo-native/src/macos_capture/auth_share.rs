//! Pure-Rust microphone TCC auth, Automation (AppleEvents) TCC auth, and Halo window
//! shareability observers. Replaces the top section of `bridge_capture_common.m`.

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_app_kit::{
    NSApplication, NSApplicationDidBecomeActiveNotification, NSWindow,
    NSWindowDidBecomeKeyNotification, NSWindowDidBecomeMainNotification,
    NSWindowDidChangeOcclusionStateNotification, NSWindowDidExposeNotification,
    NSWindowSharingType,
};
use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};
use objc2_foundation::{
    MainThreadMarker, NSNotification, NSNotificationCenter, NSOperationQueue,
};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[repr(C)]
struct AEDesc {
    descriptor_type: u32,
    data_handle: *mut c_void,
}

const TYPE_APPLICATION_BUNDLE_ID: u32 = 0x6275_6E64; // 'bund'
const TYPE_WILD_CARD: u32 = 0x2A2A_2A2A; // '****'

unsafe extern "C" {
    fn AECreateDesc(
        type_code: u32,
        data_ptr: *const c_void,
        data_size: isize,
        result: *mut AEDesc,
    ) -> i32;
    fn AEDeterminePermissionToAutomateTarget(
        target: *const AEDesc,
        the_ae_event_class: u32,
        the_ae_event_id: u32,
        ask_user_if_prompt_needed: u8,
    ) -> i32;
    fn AEDisposeDesc(the_ae_desc: *mut AEDesc) -> i32;
}

pub(crate) fn mic_check_auth() -> i32 {
    objc2::rc::autoreleasepool(|_| {
        let Some(audio) = (unsafe { AVMediaTypeAudio }) else {
            return -1;
        };
        let st = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) };
        if st == AVAuthorizationStatus::Authorized {
            1
        } else if st == AVAuthorizationStatus::Denied || st == AVAuthorizationStatus::Restricted {
            0
        } else {
            -1
        }
    })
}

pub(crate) fn mic_request_auth() -> i32 {
    objc2::rc::autoreleasepool(|_| {
        let Some(audio) = (unsafe { AVMediaTypeAudio }) else {
            return 0;
        };
        let st = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) };
        if st == AVAuthorizationStatus::Authorized {
            return 1;
        }
        if st == AVAuthorizationStatus::Denied || st == AVAuthorizationStatus::Restricted {
            return 0;
        }

        let pair = Arc::new((Mutex::new(None::<bool>), Condvar::new()));
        let pair_cb = Arc::clone(&pair);
        let block = RcBlock::new(move |ok: Bool| {
            let (lock, cv) = &*pair_cb;
            let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
            *g = Some(ok.as_bool());
            cv.notify_all();
        });
        unsafe {
            AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &block);
        }

        let deadline = Instant::now() + Duration::from_secs(60);
        let (lock, cv) = &*pair;
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        while g.is_none() {
            let now = Instant::now();
            if now >= deadline {
                return 0;
            }
            let (next, res) = cv
                .wait_timeout(g, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            g = next;
            if res.timed_out() {
                return 0;
            }
        }
        i32::from(g.unwrap_or(false))
    })
}

/// Direct in-process TCC probe for `com.apple.systemevents`:
///   1 = granted, 0 = denied (-1743), -1 = unknown (-1744), -2 = target unavailable (-600/other).
pub(crate) fn automation_check_system_events(ask_user_if_needed: bool) -> i32 {
    const BUNDLE_ID: &[u8] = b"com.apple.systemevents";
    let mut target_desc = AEDesc {
        descriptor_type: 0,
        data_handle: std::ptr::null_mut(),
    };
    let create_status = unsafe {
        AECreateDesc(
            TYPE_APPLICATION_BUNDLE_ID,
            BUNDLE_ID.as_ptr().cast::<c_void>(),
            BUNDLE_ID.len() as isize,
            &raw mut target_desc,
        )
    };
    if create_status != 0 {
        return -2;
    }
    let status = unsafe {
        AEDeterminePermissionToAutomateTarget(
            &raw const target_desc,
            TYPE_WILD_CARD,
            TYPE_WILD_CARD,
            u8::from(ask_user_if_needed),
        )
    };
    unsafe {
        let _ = AEDisposeDesc(&raw mut target_desc);
    }
    match status {
        0 => 1,
        -1743 => 0,
        -1744 => -1,
        _ => -2,
    }
}

fn ensure_single_window_shareable(win: &NSWindow) -> bool {
    let title = win.title().to_string();
    if title.starts_with("__halo_") {
        return false;
    }
    if win.sharingType() == NSWindowSharingType::None {
        win.setSharingType(NSWindowSharingType::ReadOnly);
        return true;
    }
    false
}

fn ensure_all_halo_windows_shareable_on_main(mtm: MainThreadMarker) -> i32 {
    let app = NSApplication::sharedApplication(mtm);
    let mut updated = 0;
    for win in app.windows() {
        if ensure_single_window_shareable(&win) {
            updated += 1;
        }
    }
    updated
}

static OBSERVERS_INSTALLED: AtomicBool = AtomicBool::new(false);

fn install_window_shareability_observers_on_main() {
    if OBSERVERS_INSTALLED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let nc = NSNotificationCenter::defaultCenter();
    let main_q = NSOperationQueue::mainQueue();

    unsafe {
        let names = [
            NSWindowDidBecomeKeyNotification,
            NSWindowDidBecomeMainNotification,
            NSWindowDidExposeNotification,
            NSWindowDidChangeOcclusionStateNotification,
        ];
        for name in names {
            let block = RcBlock::new(|note: NonNull<NSNotification>| {
                let n = note.as_ref();
                if let Some(obj) = n.object()
                    && let Ok(win) = obj.downcast::<NSWindow>()
                {
                    let _ = ensure_single_window_shareable(&win);
                }
            });
            let _ = nc.addObserverForName_object_queue_usingBlock(
                Some(name),
                None,
                Some(&main_q),
                &block,
            );
        }

        let active_block = RcBlock::new(|_note: NonNull<NSNotification>| {
            if let Some(mtm) = MainThreadMarker::new() {
                let _ = ensure_all_halo_windows_shareable_on_main(mtm);
            }
        });
        let _ = nc.addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidBecomeActiveNotification),
            None,
            Some(&main_q),
            &active_block,
        );
    }
}

pub(crate) fn ensure_windows_shareable() -> i32 {
    if let Some(mtm) = MainThreadMarker::new() {
        install_window_shareability_observers_on_main();
        return ensure_all_halo_windows_shareable_on_main(mtm);
    }
    crate::macos_bridge::dispatch_main_async(|| {
        if let Some(mtm) = MainThreadMarker::new() {
            install_window_shareability_observers_on_main();
            let _ = ensure_all_halo_windows_shareable_on_main(mtm);
        }
    });
    1
}
