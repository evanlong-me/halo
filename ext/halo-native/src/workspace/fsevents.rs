//! Pure-Rust macOS FSEvents watcher (zero Objective-C, zero JSON round-trip, zero polling).
//! Replaces `helper/bridge/bridge_fs_watch.m`.

use std::collections::BTreeSet;
use std::ffi::{c_char, c_void, CStr};
use std::ptr;
use std::sync::{Mutex, OnceLock};

type CFAllocatorRef = *const c_void;
type CFStringRef = *const c_void;
type CFArrayRef = *const c_void;
type CFTypeRef = *const c_void;
type FSEventStreamRef = *mut c_void;
type DispatchQueueT = *mut c_void;

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_FS_EVENT_STREAM_EVENT_ID_SINCE_NOW: u64 = u64::MAX;
const K_FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER: u32 = 0x02;
const K_FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS: u32 = 0x10;

#[repr(C)]
struct FSEventStreamContext {
    version: isize,
    info: *mut c_void,
    retain: Option<extern "C" fn(*const c_void) -> *const c_void>,
    release: Option<extern "C" fn(*const c_void)>,
    copy_description: Option<extern "C" fn(*const c_void) -> CFStringRef>,
}

type FSEventStreamCallback = extern "C" fn(
    stream_ref: *const c_void,
    client_callback_info: *mut c_void,
    num_events: usize,
    event_paths: *mut c_void,
    event_flags: *const u32,
    event_ids: *const u64,
);

unsafe extern "C" {
    static kCFTypeArrayCallBacks: c_void;

    fn CFStringCreateWithBytes(
        alloc: CFAllocatorRef,
        bytes: *const u8,
        num_bytes: isize,
        encoding: u32,
        is_external_representation: u8,
    ) -> CFStringRef;
    fn CFArrayCreate(
        allocator: CFAllocatorRef,
        values: *const *const c_void,
        num_values: isize,
        call_backs: *const c_void,
    ) -> CFArrayRef;
    fn CFRelease(cf: CFTypeRef);

    fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> DispatchQueueT;

    fn FSEventStreamCreate(
        allocator: CFAllocatorRef,
        callback: FSEventStreamCallback,
        context: *mut FSEventStreamContext,
        paths_to_watch: CFArrayRef,
        since_when: u64,
        latency: f64,
        flags: u32,
    ) -> FSEventStreamRef;
    fn FSEventStreamSetDispatchQueue(stream_ref: FSEventStreamRef, q: DispatchQueueT);
    fn FSEventStreamStart(stream_ref: FSEventStreamRef) -> u8;
    fn FSEventStreamStop(stream_ref: FSEventStreamRef);
    fn FSEventStreamInvalidate(stream_ref: FSEventStreamRef);
    fn FSEventStreamRelease(stream_ref: FSEventStreamRef);
}

#[derive(Clone, Copy)]
struct SendPtr(*mut c_void);
unsafe impl Send for SendPtr {}
unsafe impl Sync for SendPtr {}

static STREAM_SLOT: OnceLock<Mutex<Option<SendPtr>>> = OnceLock::new();
static DISPATCH_QUEUE: OnceLock<SendPtr> = OnceLock::new();

fn stream_slot() -> &'static Mutex<Option<SendPtr>> {
    STREAM_SLOT.get_or_init(|| Mutex::new(None))
}

fn watch_queue() -> DispatchQueueT {
    DISPATCH_QUEUE
        .get_or_init(|| {
            let q = unsafe { dispatch_queue_create(c"me.evanlong.halo.fsevents".as_ptr(), ptr::null()) };
            SendPtr(q)
        })
        .0
}

extern "C" fn fsevents_callback(
    _stream_ref: *const c_void,
    _client_callback_info: *mut c_void,
    num_events: usize,
    event_paths: *mut c_void,
    _event_flags: *const u32,
    _event_ids: *const u64,
) {
    if num_events == 0 || event_paths.is_null() {
        return;
    }
    let ptrs = event_paths.cast::<*const c_char>();
    let mut paths = Vec::with_capacity(num_events);
    for i in 0..num_events {
        let p = unsafe { *ptrs.add(i) };
        if p.is_null() {
            continue;
        }
        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy();
        if !s.is_empty() {
            paths.push(s.into_owned());
        }
    }
    if !paths.is_empty() {
        super::watcher::push_paths_into_hub(&paths);
    }
}

pub(super) fn stop_fsevents() {
    let old = stream_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    if let Some(SendPtr(stream)) = old
        && !stream.is_null()
    {
        unsafe {
            FSEventStreamStop(stream);
            FSEventStreamInvalidate(stream);
            FSEventStreamRelease(stream);
        }
    }
}

pub(super) fn start_fsevents(paths: &[String]) -> bool {
    stop_fsevents();

    let mut seen = BTreeSet::new();
    let mut clean = Vec::new();
    for p in paths {
        let t = p.trim();
        if !t.is_empty() && seen.insert(t.to_string()) {
            clean.push(t.to_string());
        }
    }
    if clean.is_empty() {
        return false;
    }

    unsafe {
        let mut cf_strings: Vec<CFStringRef> = Vec::with_capacity(clean.len());
        for p in &clean {
            let s = CFStringCreateWithBytes(
                ptr::null(),
                p.as_ptr(),
                p.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
                0,
            );
            if !s.is_null() {
                cf_strings.push(s);
            }
        }
        if cf_strings.is_empty() {
            return false;
        }

        let cf_array = CFArrayCreate(
            ptr::null(),
            cf_strings.as_ptr(),
            cf_strings.len() as isize,
            &raw const kCFTypeArrayCallBacks,
        );
        for s in cf_strings {
            CFRelease(s);
        }
        if cf_array.is_null() {
            return false;
        }

        let mut ctx = FSEventStreamContext {
            version: 0,
            info: ptr::null_mut(),
            retain: None,
            release: None,
            copy_description: None,
        };
        let flags = K_FS_EVENT_STREAM_CREATE_FLAG_FILE_EVENTS | K_FS_EVENT_STREAM_CREATE_FLAG_NO_DEFER;
        let stream = FSEventStreamCreate(
            ptr::null(),
            fsevents_callback,
            &raw mut ctx,
            cf_array,
            K_FS_EVENT_STREAM_EVENT_ID_SINCE_NOW,
            0.20,
            flags,
        );
        CFRelease(cf_array);
        if stream.is_null() {
            return false;
        }

        *stream_slot().lock().unwrap_or_else(|e| e.into_inner()) = Some(SendPtr(stream));
        FSEventStreamSetDispatchQueue(stream, watch_queue());
        if FSEventStreamStart(stream) == 0 {
            stop_fsevents();
            return false;
        }
        true
    }
}
