//! 100% pure-Rust in-process macOS CoreAudio / AudioToolbox engine for Halo.
//!
//! Replaces THREE legacy Objective-C helper daemons (`halo-mic`, `halo-audio-out`, `halo-sfx`)
//! with direct in-process C-ABI calls to Apple's `AudioToolbox` + `CoreAudio` frameworks:
//!   1. Microphone Input (`AudioQueueNewInput` bound directly to Built-In Mac Mic so Bluetooth
//!      headphones stay on high-quality A2DP music playback with ~60ms wake latency).
//!   2. Gapless Realtime PCM16 Audio Output (`AudioQueueNewOutput` backed by a recycled buffer
//!      ring for zero-allocation gapless streaming and <2ms Barge-in stop).
//!   3. Polyphonic Synthesized UI Sound Effects (48kHz Float32 stereo micro-sounds mixed in-place
//!      into a pooled `AudioQueueNewOutput` with automatic idle pause -> 0% idle CPU).

#[cfg(target_os = "macos")]
use base64::Engine as _;
#[cfg(target_os = "macos")]
use std::collections::{HashMap, VecDeque};
#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use std::ptr;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
#[cfg(target_os = "macos")]
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

// ============================================================================
// CoreAudio / AudioToolbox / CoreFoundation C FFI declarations (macOS)
// ============================================================================

#[cfg(target_os = "macos")]
mod ca {
    use std::ffi::{c_char, c_void};

    pub type OSStatus = i32;
    pub type AudioQueueRef = *mut c_void;
    pub type AudioDeviceID = u32;
    pub type CFStringRef = *const c_void;
    pub type CFRunLoopRef = *const c_void;

    pub const K_AUDIO_OBJECT_SYSTEM_OBJECT: u32 = 1;
    pub const K_AUDIO_OBJECT_UNKNOWN: u32 = 0;

    pub const K_AUDIO_FORMAT_LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
    pub const K_AUDIO_FORMAT_FLAG_IS_FLOAT: u32 = 1 << 0;
    pub const K_AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER: u32 = 1 << 2;
    pub const K_AUDIO_FORMAT_FLAG_IS_PACKED: u32 = 1 << 3;

    pub const K_AUDIO_QUEUE_PROPERTY_CURRENT_DEVICE: u32 = u32::from_be_bytes(*b"aqcd");

    pub const K_AUDIO_HARDWARE_PROPERTY_DEVICES: u32 = u32::from_be_bytes(*b"dev#");
    pub const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_INPUT_DEVICE: u32 = u32::from_be_bytes(*b"dIn ");
    pub const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: u32 = u32::from_be_bytes(*b"glob");
    pub const K_AUDIO_DEVICE_PROPERTY_SCOPE_INPUT: u32 = u32::from_be_bytes(*b"inpt");
    pub const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: u32 = 0;
    pub const K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE: u32 = u32::from_be_bytes(*b"tran");
    pub const K_AUDIO_DEVICE_TRANSPORT_TYPE_BUILT_IN: u32 = u32::from_be_bytes(*b"bltn");
    pub const K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH: u32 = u32::from_be_bytes(*b"blue");
    pub const K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH_LE: u32 = u32::from_be_bytes(*b"blea");
    pub const K_AUDIO_DEVICE_TRANSPORT_TYPE_CONTINUITY: u32 = u32::from_be_bytes(*b"ccwd");
    pub const K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION: u32 = u32::from_be_bytes(*b"slay");
    pub const K_AUDIO_DEVICE_PROPERTY_DEVICE_UID: u32 = u32::from_be_bytes(*b"uid ");
    pub const K_AUDIO_DEVICE_PROPERTY_DEVICE_NAME_CFSTRING: u32 = u32::from_be_bytes(*b"lnam");

    pub const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct AudioStreamBasicDescription {
        pub m_sample_rate: f64,
        pub m_format_id: u32,
        pub m_format_flags: u32,
        pub m_bytes_per_packet: u32,
        pub m_frames_per_packet: u32,
        pub m_bytes_per_frame: u32,
        pub m_channels_per_frame: u32,
        pub m_bits_per_channel: u32,
        pub m_reserved: u32,
    }

    #[repr(C)]
    pub struct AudioQueueBuffer {
        pub m_audio_data_bytes_capacity: u32,
        pub m_audio_data: *mut c_void,
        pub m_audio_data_byte_size: u32,
        pub m_user_data: *mut c_void,
        pub m_packet_description_capacity: u32,
        pub m_packet_descriptions: *mut c_void,
        pub m_packet_description_count: u32,
    }

    pub type AudioQueueBufferRef = *mut AudioQueueBuffer;

    #[repr(C)]
    pub struct AudioObjectPropertyAddress {
        pub m_selector: u32,
        pub m_scope: u32,
        pub m_element: u32,
    }

    #[repr(C)]
    pub struct AudioBuffer {
        pub m_number_channels: u32,
        pub m_data_byte_size: u32,
        pub m_data: *mut c_void,
    }

    pub type AudioQueueInputCallback = extern "C" fn(
        in_user_data: *mut c_void,
        in_aq: AudioQueueRef,
        in_buffer: AudioQueueBufferRef,
        in_start_time: *const c_void,
        in_num_packets: u32,
        in_packet_desc: *const c_void,
    );

    pub type AudioQueueOutputCallback = extern "C" fn(
        in_user_data: *mut c_void,
        in_aq: AudioQueueRef,
        in_buffer: AudioQueueBufferRef,
    );

    #[link(name = "AudioToolbox", kind = "framework")]
    unsafe extern "C" {
        pub fn AudioQueueNewInput(
            in_format: *const AudioStreamBasicDescription,
            in_callback_proc: AudioQueueInputCallback,
            in_user_data: *mut c_void,
            in_callback_run_loop: CFRunLoopRef,
            in_callback_run_loop_mode: CFStringRef,
            in_flags: u32,
            out_aq: *mut AudioQueueRef,
        ) -> OSStatus;

        pub fn AudioQueueNewOutput(
            in_format: *const AudioStreamBasicDescription,
            in_callback_proc: AudioQueueOutputCallback,
            in_user_data: *mut c_void,
            in_callback_run_loop: CFRunLoopRef,
            in_callback_run_loop_mode: CFStringRef,
            in_flags: u32,
            out_aq: *mut AudioQueueRef,
        ) -> OSStatus;

        pub fn AudioQueueSetProperty(
            in_aq: AudioQueueRef,
            in_id: u32,
            in_data: *const c_void,
            in_data_size: u32,
        ) -> OSStatus;

        pub fn AudioQueueAllocateBuffer(
            in_aq: AudioQueueRef,
            in_buffer_byte_size: u32,
            out_buffer: *mut AudioQueueBufferRef,
        ) -> OSStatus;

        pub fn AudioQueueEnqueueBuffer(
            in_aq: AudioQueueRef,
            in_buffer: AudioQueueBufferRef,
            in_num_packet_descs: u32,
            in_packet_descs: *const c_void,
        ) -> OSStatus;

        pub fn AudioQueueStart(in_aq: AudioQueueRef, in_start_time: *const c_void) -> OSStatus;
        pub fn AudioQueuePause(in_aq: AudioQueueRef) -> OSStatus;
        pub fn AudioQueueStop(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
        pub fn AudioQueueReset(in_aq: AudioQueueRef) -> OSStatus;
        pub fn AudioQueueDispose(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
    }

    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        pub fn AudioObjectGetPropertyDataSize(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            out_data_size: *mut u32,
        ) -> OSStatus;

        pub fn AudioObjectGetPropertyData(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            io_data_size: *mut u32,
            out_data: *mut c_void,
        ) -> OSStatus;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        pub fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> CFStringRef;
        pub fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        pub fn CFRelease(cf: *const c_void);
    }

    // Tiny ObjC bridge functions compiled into `libhalo_macos_bridge.a` (in-process, zero subprocess).
    unsafe extern "C" {
        /// Returns 1 = granted, 0 = denied, -1 = not_determined/unknown.
        pub fn halo_mic_check_auth() -> i32;
        /// Requests mic permission if not determined; returns 1 = granted, 0 = denied.
        pub fn halo_mic_request_auth() -> i32;
    }
}

// ============================================================================
// Microphone Permission Helpers (in-process via static ObjC bridge)
// ============================================================================

pub fn check_microphone_auth() -> String {
    if cfg!(test) {
        return "unknown".to_string();
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unknown".to_string()
    }
    #[cfg(target_os = "macos")]
    {
        let code = unsafe { ca::halo_mic_check_auth() };
        match code {
            1 => "granted".to_string(),
            0 => "denied".to_string(),
            _ => "unknown".to_string(),
        }
    }
}

pub fn request_microphone_auth() {
    if cfg!(test) {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = unsafe { ca::halo_mic_request_auth() };
    }
}

#[cfg(target_os = "macos")]
fn ensure_mic_permission() -> Result<(), String> {
    let ok = unsafe { ca::halo_mic_request_auth() };
    if ok == 1 {
        Ok(())
    } else {
        Err("麦克风权限未开启，请在系统设置 → 隐私与安全性 → 麦克风 中允许 Halo".to_string())
    }
}

// ============================================================================
// CoreAudio Built-In Mac Microphone Selection (Zero Bluetooth HFP Wake-Up)
// ============================================================================

#[cfg(target_os = "macos")]
fn cf_string_to_rust(cf: ca::CFStringRef) -> String {
    if cf.is_null() {
        return String::new();
    }
    let mut buf = [0i8; 256];
    let ok = unsafe {
        ca::CFStringGetCString(
            cf,
            buf.as_mut_ptr(),
            buf.len() as isize,
            ca::K_CF_STRING_ENCODING_UTF8,
        )
    };
    if ok == 0 {
        return String::new();
    }
    unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) }
        .to_string_lossy()
        .into_owned()
}

#[cfg(target_os = "macos")]
fn device_has_input_channels(dev_id: ca::AudioDeviceID) -> bool {
    let addr = ca::AudioObjectPropertyAddress {
        m_selector: ca::K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION,
        m_scope: ca::K_AUDIO_DEVICE_PROPERTY_SCOPE_INPUT,
        m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut data_size: u32 = 0;
    let st = unsafe {
        ca::AudioObjectGetPropertyDataSize(dev_id, &addr, 0, ptr::null(), &mut data_size)
    };
    if st != 0 || data_size < std::mem::size_of::<u32>() as u32 {
        return false;
    }
    let mut raw = vec![0u8; data_size as usize];
    let st = unsafe {
        ca::AudioObjectGetPropertyData(
            dev_id,
            &addr,
            0,
            ptr::null(),
            &mut data_size,
            raw.as_mut_ptr() as *mut c_void,
        )
    };
    if st != 0 {
        return false;
    }
    let num_buffers = u32::from_ne_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    // On 64-bit macOS, AudioBufferList has 4-byte mNumberBuffers + 4-byte padding before mBuffers[0]
    let header_stride = std::mem::align_of::<ca::AudioBuffer>();
    let buf_size = std::mem::size_of::<ca::AudioBuffer>();
    for i in 0..num_buffers {
        let offset = header_stride + i * buf_size;
        if offset + buf_size > raw.len() {
            break;
        }
        let ab = unsafe { &*(raw.as_ptr().add(offset) as *const ca::AudioBuffer) };
        if ab.m_number_channels > 0 {
            return true;
        }
    }
    false
}

#[cfg(target_os = "macos")]
fn find_builtin_mic_uid_cf() -> ca::CFStringRef {
    let addr = ca::AudioObjectPropertyAddress {
        m_selector: ca::K_AUDIO_HARDWARE_PROPERTY_DEVICES,
        m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut data_size: u32 = 0;
    let st = unsafe {
        ca::AudioObjectGetPropertyDataSize(
            ca::K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &addr,
            0,
            ptr::null(),
            &mut data_size,
        )
    };
    if st != 0 || data_size == 0 {
        return ptr::null();
    }
    let count = (data_size as usize) / std::mem::size_of::<ca::AudioDeviceID>();
    let mut devices = vec![0u32; count];
    let st = unsafe {
        ca::AudioObjectGetPropertyData(
            ca::K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &addr,
            0,
            ptr::null(),
            &mut data_size,
            devices.as_mut_ptr() as *mut c_void,
        )
    };
    if st != 0 {
        return ptr::null();
    }

    let mut best = ca::K_AUDIO_OBJECT_UNKNOWN;
    for dev in devices {
        let tr_addr = ca::AudioObjectPropertyAddress {
            m_selector: ca::K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE,
            m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut tr: u32 = 0;
        let mut tr_sz = std::mem::size_of::<u32>() as u32;
        if unsafe {
            ca::AudioObjectGetPropertyData(
                dev,
                &tr_addr,
                0,
                ptr::null(),
                &mut tr_sz,
                &mut tr as *mut u32 as *mut c_void,
            )
        } != 0
            || tr != ca::K_AUDIO_DEVICE_TRANSPORT_TYPE_BUILT_IN
        {
            continue;
        }
        if !device_has_input_channels(dev) {
            continue;
        }
        let name_addr = ca::AudioObjectPropertyAddress {
            m_selector: ca::K_AUDIO_DEVICE_PROPERTY_DEVICE_NAME_CFSTRING,
            m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut name_cf: ca::CFStringRef = ptr::null();
        let mut name_sz = std::mem::size_of::<ca::CFStringRef>() as u32;
        if unsafe {
            ca::AudioObjectGetPropertyData(
                dev,
                &name_addr,
                0,
                ptr::null(),
                &mut name_sz,
                &mut name_cf as *mut ca::CFStringRef as *mut c_void,
            )
        } == 0
            && !name_cf.is_null()
        {
            let lower = cf_string_to_rust(name_cf).to_lowercase();
            unsafe { ca::CFRelease(name_cf) };
            if lower.contains("mac")
                || lower.contains("built-in")
                || lower.contains("内置")
                || lower.contains("麦克风")
            {
                best = dev;
                break;
            }
        }
        if best == ca::K_AUDIO_OBJECT_UNKNOWN {
            best = dev;
        }
    }

    if best == ca::K_AUDIO_OBJECT_UNKNOWN {
        return ptr::null();
    }

    let uid_addr = ca::AudioObjectPropertyAddress {
        m_selector: ca::K_AUDIO_DEVICE_PROPERTY_DEVICE_UID,
        m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut uid_cf: ca::CFStringRef = ptr::null();
    let mut uid_sz = std::mem::size_of::<ca::CFStringRef>() as u32;
    let st = unsafe {
        ca::AudioObjectGetPropertyData(
            best,
            &uid_addr,
            0,
            ptr::null(),
            &mut uid_sz,
            &mut uid_cf as *mut ca::CFStringRef as *mut c_void,
        )
    };
    if st == 0 { uid_cf } else { ptr::null() }
}

/// Returns true when macOS's default input device is a Bluetooth headset (which would drop
/// A2DP stereo output to low-bitrate HFP mono on mic open) or Continuity Camera mic.
/// External USB / Studio Display / wired microphones return false and are respected as-is.
#[cfg(target_os = "macos")]
fn default_input_should_avoid_hfp() -> bool {
    let addr = ca::AudioObjectPropertyAddress {
        m_selector: ca::K_AUDIO_HARDWARE_PROPERTY_DEFAULT_INPUT_DEVICE,
        m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut dev_id: ca::AudioDeviceID = ca::K_AUDIO_OBJECT_UNKNOWN;
    let mut sz = std::mem::size_of::<ca::AudioDeviceID>() as u32;
    let st = unsafe {
        ca::AudioObjectGetPropertyData(
            ca::K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &addr,
            0,
            ptr::null(),
            &mut sz,
            &mut dev_id as *mut ca::AudioDeviceID as *mut c_void,
        )
    };
    if st != 0 || dev_id == ca::K_AUDIO_OBJECT_UNKNOWN {
        return true;
    }
    let tr_addr = ca::AudioObjectPropertyAddress {
        m_selector: ca::K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE,
        m_scope: ca::K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: ca::K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut tr: u32 = 0;
    let mut tr_sz = std::mem::size_of::<u32>() as u32;
    if unsafe {
        ca::AudioObjectGetPropertyData(
            dev_id,
            &tr_addr,
            0,
            ptr::null(),
            &mut tr_sz,
            &mut tr as *mut u32 as *mut c_void,
        )
    } != 0
    {
        return true;
    }
    tr == ca::K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH
        || tr == ca::K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH_LE
        || tr == ca::K_AUDIO_DEVICE_TRANSPORT_TYPE_CONTINUITY
}

/// Binds an AudioQueue to the Mac's built-in microphone ONLY when the system default input
/// is Bluetooth (preventing A2DP -> HFP downgrade) or Continuity Camera, while respecting
/// dedicated USB / wired / studio microphones.
#[cfg(target_os = "macos")]
unsafe fn bind_queue_to_builtin_mic(aq: ca::AudioQueueRef) {
    if !default_input_should_avoid_hfp() {
        return;
    }
    let fast_uid = unsafe {
        ca::CFStringCreateWithCString(
            ptr::null(),
            c"BuiltInMicrophoneDevice".as_ptr(),
            ca::K_CF_STRING_ENCODING_UTF8,
        )
    };
    if !fast_uid.is_null() {
        let st = unsafe {
            ca::AudioQueueSetProperty(
                aq,
                ca::K_AUDIO_QUEUE_PROPERTY_CURRENT_DEVICE,
                &fast_uid as *const ca::CFStringRef as *const c_void,
                std::mem::size_of::<ca::CFStringRef>() as u32,
            )
        };
        unsafe { ca::CFRelease(fast_uid) };
        if st == 0 {
            return;
        }
    }

    let uid = find_builtin_mic_uid_cf();
    if !uid.is_null() {
        let _ = unsafe {
            ca::AudioQueueSetProperty(
                aq,
                ca::K_AUDIO_QUEUE_PROPERTY_CURRENT_DEVICE,
                &uid as *const ca::CFStringRef as *const c_void,
                std::mem::size_of::<ca::CFStringRef>() as u32,
            )
        };
        unsafe { ca::CFRelease(uid) };
    }
}

// ============================================================================
// 1B. In-Process Live PCM16 Streaming Mic (Full-Duplex Realtime APIs)
// ============================================================================

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamMicPollResult {
    pub active: bool,
    pub level: f64,
    pub gate_open: bool,
    pub barge_in: bool,
    pub speaking: bool,
    pub tts_in_flight: bool,
    pub buffered_ms: u64,
    pub chunks: Vec<String>,
}

#[cfg(target_os = "macos")]
struct StreamMicShared {
    active: bool,
    level: f64,
    gate_open: bool,
    barge_in: bool,
    chunks: VecDeque<String>,
}

#[cfg(target_os = "macos")]
struct StreamCallbackState {
    shared: Arc<Mutex<StreamMicShared>>,
    stopped: AtomicBool,
    generation: u64,
    sample_rate: u32,
}

#[cfg(target_os = "macos")]
struct ActiveStreamMic {
    aq: ca::AudioQueueRef,
    cb_state: *mut StreamCallbackState,
}

#[cfg(target_os = "macos")]
unsafe impl Send for ActiveStreamMic {}

#[cfg(target_os = "macos")]
static STREAM_MIC_SHARED: OnceLock<Arc<Mutex<StreamMicShared>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static STREAM_MIC_SLOT: OnceLock<Mutex<Option<ActiveStreamMic>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static STREAM_MIC_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static STREAM_MIC_MUTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static STREAM_BARGE_IN_ENABLED: AtomicBool = AtomicBool::new(true);

#[cfg(target_os = "macos")]
fn stream_mic_shared() -> &'static Arc<Mutex<StreamMicShared>> {
    STREAM_MIC_SHARED.get_or_init(|| {
        Arc::new(Mutex::new(StreamMicShared {
            active: false,
            level: 0.0,
            gate_open: false,
            barge_in: false,
            chunks: VecDeque::new(),
        }))
    })
}

#[cfg(target_os = "macos")]
fn stream_mic_slot() -> &'static Mutex<Option<ActiveStreamMic>> {
    STREAM_MIC_SLOT.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
extern "C" fn stream_input_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
    _in_start_time: *const c_void,
    _in_num_packets: u32,
    _in_packet_desc: *const c_void,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let state = unsafe { &*(in_user_data as *const StreamCallbackState) };
    if state.stopped.load(Ordering::Acquire) {
        return;
    }
    let byte_len = unsafe { (*in_buffer).m_audio_data_byte_size as usize };
    let data_ptr = unsafe { (*in_buffer).m_audio_data as *const u8 };
    if byte_len > 0 && !data_ptr.is_null() {
        if STREAM_MIC_MUTED.load(Ordering::Acquire) {
            if let Ok(mut st) = state.shared.lock() {
                st.level = 0.0;
                st.gate_open = false;
                st.barge_in = false;
                st.chunks.clear();
            }
            if STREAM_MIC_GEN.load(Ordering::SeqCst) == state.generation {
                let _ = crate::cursor_daemon::send_audio_level(0.0);
            }
        } else {
            let slice = unsafe { std::slice::from_raw_parts(data_ptr, byte_len) };
            let echo_rms = current_playback_echo_rms();
            let tts_active = stream_audio_is_active() || crate::voice::is_tts_in_flight();
            let processed = crate::voice_dsp::process_live_mic_chunk_with_speaking(
                slice,
                state.sample_rate,
                echo_rms,
                tts_active,
            );

            let allow_barge_in = STREAM_BARGE_IN_ENABLED.load(Ordering::Acquire);
            let effective_barge_in = allow_barge_in && processed.barge_in;
            if effective_barge_in {
                stream_audio_soft_barge_in();
            }

            if let Ok(mut st) = state.shared.lock() {
                st.level = processed.gated_level;
                st.gate_open = processed.gate_open;
                if effective_barge_in {
                    st.barge_in = true;
                }
                if !processed.pcm_bytes.is_empty() {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&processed.pcm_bytes);
                    if st.chunks.len() > 80 {
                        st.chunks.pop_front();
                    }
                    st.chunks.push_back(b64);
                }
            }
            if STREAM_MIC_GEN.load(Ordering::SeqCst) == state.generation {
                let _ = crate::cursor_daemon::send_audio_level(processed.gated_level);
            }
        }
    }
    if !state.stopped.load(Ordering::Acquire) {
        unsafe {
            ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
        }
    }
}

pub fn stream_mic_start(sample_rate: u32) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sample_rate;
        Err("实时流式麦克风仅支持 macOS".into())
    }
    #[cfg(target_os = "macos")]
    {
        ensure_mic_permission()?;

        let mut slot = stream_mic_slot()
            .lock()
            .map_err(|_| "stream mic lock poisoned".to_string())?;
        if slot.is_some() {
            return Ok(());
        }

        let sr = sample_rate.clamp(8_000, 48_000);
        STREAM_MIC_MUTED.store(false, Ordering::Release);
        STREAM_BARGE_IN_ENABLED.store(true, Ordering::Release);
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        if !stream_audio_is_active() {
            STREAM_OUT_ACTIVE_TURN_GEN.store(0, Ordering::Release);
            STREAM_OUT_BARGED_TURN_GEN.store(0, Ordering::Release);
        }
        crate::voice_dsp::reset_stream_state(sr);
        if let Ok(mut st) = stream_mic_shared().lock() {
            st.active = true;
            st.level = 0.0;
            st.gate_open = false;
            st.barge_in = false;
            st.chunks.clear();
        }

        let my_gen = STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let cb_state = Box::into_raw(Box::new(StreamCallbackState {
            shared: Arc::clone(stream_mic_shared()),
            stopped: AtomicBool::new(false),
            generation: my_gen,
            sample_rate: sr,
        }));

        let fmt = ca::AudioStreamBasicDescription {
            m_sample_rate: sr as f64,
            m_format_id: ca::K_AUDIO_FORMAT_LINEAR_PCM,
            m_format_flags: ca::K_AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER
                | ca::K_AUDIO_FORMAT_FLAG_IS_PACKED,
            m_bytes_per_packet: 2,
            m_frames_per_packet: 1,
            m_bytes_per_frame: 2,
            m_channels_per_frame: 1,
            m_bits_per_channel: 16,
            m_reserved: 0,
        };

        let mut aq: ca::AudioQueueRef = ptr::null_mut();
        let st = unsafe {
            ca::AudioQueueNewInput(
                &fmt,
                stream_input_callback,
                cb_state as *mut c_void,
                ptr::null(),
                ptr::null(),
                0,
                &mut aq,
            )
        };
        if st != 0 || aq.is_null() {
            unsafe {
                drop(Box::from_raw(cb_state));
            }
            if let Ok(mut sh) = stream_mic_shared().lock() {
                sh.active = false;
            }
            return Err(format!("初始化实时麦克风流失败 ({st})"));
        }

        unsafe {
            bind_queue_to_builtin_mic(aq);
        }

        // ~40ms mono PCM16 chunk per buffer for responsive AEC3 + neural VAD + CAM++ barge-in
        let buf_bytes = (((sr as f64) * 2.0 * 0.04) as u32).max(1280) & !1u32;
        for _ in 0..4 {
            let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
            let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
            if ast != 0 || buf.is_null() {
                unsafe {
                    ca::AudioQueueDispose(aq, 1);
                    drop(Box::from_raw(cb_state));
                }
                if let Ok(mut sh) = stream_mic_shared().lock() {
                    sh.active = false;
                }
                return Err(format!("分配实时麦克风缓冲失败 ({ast})"));
            }
            unsafe {
                ca::AudioQueueEnqueueBuffer(aq, buf, 0, ptr::null());
            }
        }

        let sst = unsafe { ca::AudioQueueStart(aq, ptr::null()) };
        if sst != 0 {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(cb_state));
            }
            if let Ok(mut sh) = stream_mic_shared().lock() {
                sh.active = false;
            }
            return Err(format!("启动实时麦克风流失败 ({sst})"));
        }

        *slot = Some(ActiveStreamMic { aq, cb_state });
        Ok(())
    }
}

pub fn stream_mic_set_muted(muted: bool) {
    #[cfg(target_os = "macos")]
    {
        STREAM_MIC_MUTED.store(muted, Ordering::Release);
        if muted && let Ok(mut st) = stream_mic_shared().lock() {
            st.level = 0.0;
            st.gate_open = false;
            st.barge_in = false;
            st.chunks.clear();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = muted;
    }
}

pub fn stream_mic_set_barge_in_enabled(enabled: bool) {
    #[cfg(target_os = "macos")]
    {
        STREAM_BARGE_IN_ENABLED.store(enabled, Ordering::Release);
        if !enabled && let Ok(mut st) = stream_mic_shared().lock() {
            st.barge_in = false;
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
    }
}

pub fn stream_mic_poll() -> StreamMicPollResult {
    // Report TRUE audible speaker playback (`stream_audio_is_active()`), NOT silent GPU synthesis
    // pre-roll, so the UI / cursor never displays "正在说话…" when zero sound is coming out,
    // alongside exact CoreAudio buffer depth (`buffered_ms`) and `tts_in_flight` for step pacing.
    let speaking = stream_audio_is_active();
    let tts_in_flight = crate::voice::is_tts_in_flight();
    let buffered_ms = stream_audio_buffered_ms();
    #[cfg(target_os = "macos")]
    {
        if let Ok(mut st) = stream_mic_shared().lock() {
            let chunks: Vec<String> = st.chunks.drain(..).collect();
            let barge_in = st.barge_in;
            st.barge_in = false;
            StreamMicPollResult {
                active: st.active,
                level: st.level,
                gate_open: st.gate_open,
                barge_in,
                speaking,
                tts_in_flight,
                buffered_ms,
                chunks,
            }
        } else {
            StreamMicPollResult {
                active: false,
                level: 0.0,
                gate_open: false,
                barge_in: false,
                speaking,
                tts_in_flight,
                buffered_ms,
                chunks: Vec::new(),
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        StreamMicPollResult {
            active: false,
            level: 0.0,
            gate_open: false,
            barge_in: false,
            speaking,
            tts_in_flight,
            buffered_ms,
            chunks: Vec::new(),
        }
    }
}

pub fn stream_mic_stop() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        STREAM_MIC_MUTED.store(false, Ordering::Release);
        STREAM_MIC_GEN.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut slot) = stream_mic_slot().lock()
            && let Some(active) = slot.take()
        {
            unsafe {
                (*active.cb_state).stopped.store(true, Ordering::Release);
                ca::AudioQueueStop(active.aq, 1);
                ca::AudioQueueDispose(active.aq, 1);
                drop(Box::from_raw(active.cb_state));
            }
        }
        if let Ok(mut st) = stream_mic_shared().lock() {
            st.active = false;
            st.level = 0.0;
            st.barge_in = false;
            st.chunks.clear();
        }
        crate::voice_dsp::release_stream_state();
    }
    Ok(())
}

// ============================================================================
// 2. In-Process Gapless PCM16 Streaming Audio Output (<2ms Barge-In Stop)
// ============================================================================

#[cfg(target_os = "macos")]
struct StreamOutShared {
    samples: VecDeque<i16>,
    sample_rate: u32,
    was_silent: bool,
    rebuffering: bool,
    silent_buffers: u32,
    running: bool,
    disposing: bool,
    play_gen: u64,
    last_callback_ms: u64,
}

#[cfg(target_os = "macos")]
struct StreamOutEngine {
    aq: ca::AudioQueueRef,
    sample_rate: u32,
    buffers: Vec<ca::AudioQueueBufferRef>,
    shared: *mut Mutex<StreamOutShared>,
}

#[cfg(target_os = "macos")]
unsafe impl Send for StreamOutEngine {}

#[cfg(target_os = "macos")]
static STREAM_OUT_ENGINE: OnceLock<Mutex<Option<StreamOutEngine>>> = OnceLock::new();
#[cfg(target_os = "macos")]
static PLAYBACK_RMS_BITS: AtomicU32 = AtomicU32::new(0);
#[cfg(target_os = "macos")]
static PLAYBACK_TAIL_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static STREAM_OUT_SOFT_STOP: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static STREAM_OUT_ACTIVE_TURN_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static STREAM_OUT_BARGED_TURN_GEN: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "macos")]
fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
pub fn current_playback_echo_rms() -> f32 {
    if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
        return 0.0;
    }
    let now = now_epoch_ms();
    let tail_until = PLAYBACK_TAIL_UNTIL_MS.load(Ordering::Relaxed);
    if now > tail_until {
        return 0.0;
    }
    let raw = f32::from_bits(PLAYBACK_RMS_BITS.load(Ordering::Relaxed));
    // Smoothly decay echo floor across the 260ms room reverberation tail
    let remaining = tail_until.saturating_sub(now) as f32;
    raw * (remaining / 260.0).clamp(0.0, 1.0)
}

#[cfg(target_os = "macos")]
fn stream_out_slot() -> &'static Mutex<Option<StreamOutEngine>> {
    STREAM_OUT_ENGINE.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "macos")]
extern "C" fn stream_out_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let shared = unsafe { &*(in_user_data as *const Mutex<StreamOutShared>) };
    let cap_samples = unsafe { ((*in_buffer).m_audio_data_bytes_capacity as usize) / 2 };
    let dst = unsafe {
        std::slice::from_raw_parts_mut((*in_buffer).m_audio_data as *mut i16, cap_samples)
    };

    let (should_pause, pause_gen, disposing) = if let Ok(mut st) = shared.lock() {
        st.last_callback_ms = now_epoch_ms();
        if st.disposing || !st.running {
            (false, 0, true)
        } else if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            st.samples.clear();
            dst.fill(0);
            st.was_silent = true;
            st.rebuffering = false;
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            let pause = st.silent_buffers >= 80;
            if pause {
                st.running = false;
            }
            (pause, st.play_gen, false)
        } else if st.samples.is_empty() {
            dst.fill(0);
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            if !st.was_silent {
                st.was_silent = true;
                if crate::voice::is_tts_in_flight() {
                    st.rebuffering = true;
                }
            }
            // Auto-pause after ~1.6s of silence (80 * 20ms) so idle CPU = 0%
            let pause = st.silent_buffers >= 80;
            if pause {
                st.running = false;
                st.rebuffering = false;
            }
            (pause, st.play_gen, false)
        } else {
            // If we hit an underrun mid-utterance while MLX is still synthesizing, accumulate a
            // small 180ms jitter cushion before resuming so brief GPU contention never turns into
            // rapid-fire 20ms-on / 40ms-off choppy stutter.
            let cushion_samples = ((st.sample_rate as usize) * 180) / 1000;
            if st.rebuffering
                && st.samples.len() < cushion_samples
                && crate::voice::is_tts_in_flight()
            {
                dst.fill(0);
                st.silent_buffers = st.silent_buffers.saturating_add(1);
                let pause = st.silent_buffers >= 80;
                if pause {
                    st.running = false;
                    st.rebuffering = false;
                }
                (pause, st.play_gen, false)
            } else {
                st.rebuffering = false;
                let n = st.samples.len().min(cap_samples);
                for slot in dst.iter_mut().take(n) {
                    *slot = st.samples.pop_front().unwrap_or(0);
                }
                if st.was_silent && n > 1 {
                    let ramp = n.min(48);
                    for (i, sample) in dst.iter_mut().take(ramp).enumerate() {
                        let gain = i as f32 / ramp as f32;
                        *sample = ((*sample as f32) * gain) as i16;
                    }
                    st.was_silent = false;
                }
                if n < cap_samples {
                    // Graceful ~2.6ms fade-out before silence so buffer underruns never click/pop.
                    if n > 1 {
                        let fade = n.min(64);
                        let start = n - fade;
                        for i in 0..fade {
                            let gain = ((fade - 1 - i) as f32) / (fade as f32);
                            dst[start + i] = ((dst[start + i] as f32) * gain) as i16;
                        }
                    }
                    dst[n..].fill(0);
                    st.was_silent = true;
                    if crate::voice::is_tts_in_flight() {
                        st.rebuffering = true;
                    }
                }
                st.silent_buffers = 0;
                // Feed live speaker render audio straight into WebRTC AEC3 reference queue
                crate::voice_dsp::push_render_reference_pcm(&dst[..n], st.sample_rate);
                // Track live speaker output RMS + 260ms acoustic tail for residual echo guard
                let mut sum_sq = 0.0_f32;
                for &s in dst.iter().take(n) {
                    let v = s as f32 / 32768.0;
                    sum_sq += v * v;
                }
                let out_rms = (sum_sq / (n.max(1) as f32)).sqrt();
                if out_rms > 0.006 {
                    let prev = f32::from_bits(PLAYBACK_RMS_BITS.load(Ordering::Relaxed));
                    let smoothed = prev * 0.55 + out_rms * 0.45;
                    PLAYBACK_RMS_BITS.store(smoothed.to_bits(), Ordering::Relaxed);
                    PLAYBACK_TAIL_UNTIL_MS.store(now_epoch_ms() + 260, Ordering::Relaxed);
                }
                (false, st.play_gen, false)
            }
        }
    } else {
        (false, 0, true)
    };

    if disposing {
        return;
    }
    if should_pause {
        // Verify generation didn't advance (new playback started on another thread) before pausing
        let still_same_gen = shared
            .lock()
            .map(|st| !st.running && !st.disposing && st.play_gen == pause_gen)
            .unwrap_or(false);
        if still_same_gen {
            unsafe {
                ca::AudioQueuePause(in_aq);
            }
        }
        return;
    }

    unsafe {
        (*in_buffer).m_audio_data_byte_size = (cap_samples * 2) as u32;
        ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
    }
}

#[cfg(target_os = "macos")]
fn destroy_stream_out_engine(eng: StreamOutEngine) {
    unsafe {
        if let Ok(mut st) = (*eng.shared).lock() {
            st.disposing = true;
            st.running = false;
            st.samples.clear();
        }
        ca::AudioQueueStop(eng.aq, 1);
        ca::AudioQueueDispose(eng.aq, 1);
        drop(Box::from_raw(eng.shared));
    }
}

#[cfg(target_os = "macos")]
fn create_stream_out_engine(sample_rate: u32) -> Result<StreamOutEngine, String> {
    let sr = sample_rate.clamp(8_000, 48_000);
    let shared = Box::into_raw(Box::new(Mutex::new(StreamOutShared {
        samples: VecDeque::with_capacity(sr as usize * 2),
        sample_rate: sr,
        was_silent: true,
        rebuffering: false,
        silent_buffers: 0,
        running: false,
        disposing: false,
        play_gen: 0,
        last_callback_ms: 0,
    })));

    let fmt = ca::AudioStreamBasicDescription {
        m_sample_rate: sr as f64,
        m_format_id: ca::K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: ca::K_AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER
            | ca::K_AUDIO_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: 2,
        m_frames_per_packet: 1,
        m_bytes_per_frame: 2,
        m_channels_per_frame: 1,
        m_bits_per_channel: 16,
        m_reserved: 0,
    };

    let mut aq: ca::AudioQueueRef = ptr::null_mut();
    let st = unsafe {
        ca::AudioQueueNewOutput(
            &fmt,
            stream_out_callback,
            shared as *mut c_void,
            ptr::null(),
            ptr::null(),
            0,
            &mut aq,
        )
    };
    if st != 0 || aq.is_null() {
        unsafe {
            drop(Box::from_raw(shared));
        }
        return Err(format!("创建音频输出队列失败 ({st})"));
    }

    // 4 x 20ms recycled buffers -> ultra-low latency + gapless playback
    let buf_bytes = (((sr as f64) * 2.0 * 0.020) as u32).max(640) & !1u32;
    let mut buffers = Vec::with_capacity(4);
    for _ in 0..4 {
        let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
        let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
        if ast != 0 || buf.is_null() {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(shared));
            }
            return Err(format!("分配音频输出缓冲失败 ({ast})"));
        }
        buffers.push(buf);
    }

    Ok(StreamOutEngine {
        aq,
        sample_rate: sr,
        buffers,
        shared,
    })
}

pub fn stream_audio_buffered_ms() -> u64 {
    if cfg!(test) {
        return 0;
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
    #[cfg(target_os = "macos")]
    {
        if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            return 0;
        }
        let Ok(guard) = stream_out_slot().lock() else {
            return 0;
        };
        let Some(eng) = guard.as_ref() else {
            return 0;
        };
        let Ok(st) = unsafe { &*eng.shared }.lock() else {
            return 0;
        };
        if !st.running || st.sample_rate == 0 {
            return 0;
        }
        ((st.samples.len() as u64).saturating_mul(1000)) / (st.sample_rate as u64)
    }
}

pub fn stream_audio_is_active() -> bool {
    if cfg!(test) {
        return false;
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
    #[cfg(target_os = "macos")]
    {
        if STREAM_OUT_SOFT_STOP.load(Ordering::Acquire) {
            return false;
        }
        let Ok(guard) = stream_out_slot().lock() else {
            return false;
        };
        let Some(eng) = guard.as_ref() else {
            return false;
        };
        let Ok(mut st) = unsafe { &*eng.shared }.lock() else {
            return false;
        };
        let tail_until = PLAYBACK_TAIL_UNTIL_MS.load(Ordering::Relaxed);
        let now = now_epoch_ms();
        // Stall watchdog: if CoreAudio stopped invoking our output callback for >1200ms after a
        // hardware/screen-recorder route switch while samples are queued, reset running so the
        // next chunk rebuilds the AudioQueue instead of freezing UI on "正在说话…" with silence.
        if st.running && st.last_callback_ms > 0 && now.saturating_sub(st.last_callback_ms) > 1200 {
            st.running = false;
            st.samples.clear();
            return false;
        }
        st.running && (!st.samples.is_empty() || tail_until > now)
    }
}

pub fn stream_audio_play_base64_with_gen(
    base64_pcm: &str,
    sample_rate: u32,
    turn_gen: u64,
) -> Result<(), String> {
    if cfg!(test) || base64_pcm.trim().is_empty() {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (base64_pcm, sample_rate, turn_gen);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        if turn_gen > 0 && turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
            return Ok(());
        }
        let pcm_bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_pcm.trim())
            .map_err(|e| format!("PCM base64 解码失败: {e}"))?;
        stream_audio_play_pcm_with_gen(&pcm_bytes, sample_rate, turn_gen)
    }
}

pub fn stream_audio_play_pcm_with_gen(
    pcm_bytes: &[u8],
    sample_rate: u32,
    turn_gen: u64,
) -> Result<(), String> {
    if cfg!(test) || pcm_bytes.len() < 2 {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (pcm_bytes, sample_rate, turn_gen);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // Event-driven turn generation guard: drop any stale in-flight PCM chunks belonging to
        // a turn that was ALREADY interrupted on the real-time mic thread, while immediately
        // admitting audio from any newer turn (turn_gen > barged_gen) with zero time-window race!
        if turn_gen > 0 && turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
            return Ok(());
        }
        let sr = sample_rate.clamp(8_000, 48_000);
        let mut guard = stream_out_slot()
            .lock()
            .map_err(|_| "audio out lock poisoned".to_string())?;

        let needs_rebuild = match guard.as_ref() {
            Some(eng) => {
                if eng.sample_rate != sr {
                    true
                } else if let Ok(st) = unsafe { &*eng.shared }.lock() {
                    let now = now_epoch_ms();
                    st.running
                        && st.last_callback_ms > 0
                        && now.saturating_sub(st.last_callback_ms) > 1200
                } else {
                    true
                }
            }
            None => true,
        };
        if needs_rebuild {
            if let Some(old) = guard.take() {
                destroy_stream_out_engine(old);
            }
            *guard = Some(create_stream_out_engine(sr)?);
        }

        let Some(eng) = guard.as_mut() else {
            return Ok(());
        };

        if turn_gen > 0 {
            // Re-check after acquiring lock in case barge-in raced on the mic thread
            if turn_gen <= STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire) {
                return Ok(());
            }
            STREAM_OUT_ACTIVE_TURN_GEN.store(turn_gen, Ordering::Release);
        }
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        // Decode PCM16 samples outside the real-time shared mutex so the CoreAudio callback thread
        // never contends with byte decoding or buffer reallocation.
        let decoded: Vec<i16> = pcm_bytes
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        let mut need_start = false;
        {
            let mut st = unsafe { &*eng.shared }
                .lock()
                .map_err(|_| "audio out shared lock poisoned".to_string())?;
            st.samples.reserve(decoded.len());
            st.samples.extend(decoded);
            st.silent_buffers = 0;
            if !st.running {
                st.rebuffering = false;
                need_start = true;
            }
        }

        if need_start {
            let start_eng = |e: &mut StreamOutEngine| -> ca::OSStatus {
                unsafe {
                    ca::AudioQueueStop(e.aq, 1);
                }
                if let Ok(mut st) = unsafe { &*e.shared }.lock() {
                    st.play_gen = st.play_gen.wrapping_add(1);
                    st.running = true;
                    st.rebuffering = false;
                    st.last_callback_ms = now_epoch_ms();
                }
                unsafe {
                    for &buf in &e.buffers {
                        stream_out_callback(e.shared as *mut c_void, e.aq, buf);
                    }
                    ca::AudioQueueStart(e.aq, ptr::null())
                }
            };

            let mut sst = start_eng(eng);
            if sst != 0 {
                // CoreAudio output device/route likely changed (e.g. Bluetooth / CleanShot X audio):
                // salvage queued samples, rebuild the AudioQueue cleanly, and retry once.
                let salvaged: Vec<i16> = if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                    st.running = false;
                    st.samples.drain(..).collect()
                } else {
                    Vec::new()
                };
                if let Some(old) = guard.take() {
                    destroy_stream_out_engine(old);
                }
                let mut rebuilt = create_stream_out_engine(sr)?;
                if let Ok(mut st) = unsafe { &*rebuilt.shared }.lock() {
                    if !salvaged.is_empty() {
                        st.samples.extend(salvaged);
                    } else {
                        for chunk in pcm_bytes.chunks_exact(2) {
                            st.samples.push_back(i16::from_le_bytes([chunk[0], chunk[1]]));
                        }
                    }
                }
                sst = start_eng(&mut rebuilt);
                if sst != 0 {
                    if let Ok(mut st) = unsafe { &*rebuilt.shared }.lock() {
                        st.running = false;
                        st.samples.clear();
                    }
                    destroy_stream_out_engine(rebuilt);
                    return Err(format!("启动音频输出队列失败 ({sst})"));
                }
                *guard = Some(rebuilt);
            }
        }

        Ok(())
    }
}

/// Non-blocking immediate barge-in stop called directly from the real-time mic thread.
/// Uses an atomic flag so playback silences even under lock contention, plus truncates queued samples.
#[cfg(target_os = "macos")]
pub fn stream_audio_soft_barge_in() {
    if cfg!(test) {
        return;
    }
    let active_gen = STREAM_OUT_ACTIVE_TURN_GEN.load(Ordering::Acquire);
    if active_gen > 0 {
        STREAM_OUT_BARGED_TURN_GEN.fetch_max(active_gen, Ordering::AcqRel);
    }
    STREAM_OUT_SOFT_STOP.store(true, Ordering::Release);
    PLAYBACK_RMS_BITS.store(0, Ordering::Relaxed);
    PLAYBACK_TAIL_UNTIL_MS.store(0, Ordering::Relaxed);
    crate::voice_dsp::notify_playback_stopped();
    crate::voice::cancel_tts_synthesis_nonblocking();
    if let Ok(mut guard) = stream_out_slot().try_lock()
        && let Some(eng) = guard.as_mut()
        && let Ok(mut st) = unsafe { &*eng.shared }.try_lock()
    {
        st.samples.clear();
        st.was_silent = true;
        st.rebuffering = false;
    }
}

pub fn stream_audio_barged_turn_gen() -> u64 {
    #[cfg(target_os = "macos")]
    {
        STREAM_OUT_BARGED_TURN_GEN.load(Ordering::Acquire)
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub fn stream_audio_stop() {
    #[cfg(target_os = "macos")]
    {
        if cfg!(test) {
            return;
        }
        let active_gen = STREAM_OUT_ACTIVE_TURN_GEN.load(Ordering::Acquire);
        if active_gen > 0 {
            STREAM_OUT_BARGED_TURN_GEN.fetch_max(active_gen, Ordering::AcqRel);
        }
        STREAM_OUT_SOFT_STOP.store(false, Ordering::Release);
        PLAYBACK_RMS_BITS.store(0, Ordering::Relaxed);
        PLAYBACK_TAIL_UNTIL_MS.store(0, Ordering::Relaxed);
        crate::voice_dsp::notify_playback_stopped();
        if let Ok(mut guard) = stream_out_slot().lock()
            && let Some(eng) = guard.as_mut()
        {
            if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                st.play_gen = st.play_gen.wrapping_add(1);
                st.running = false;
                st.was_silent = true;
                st.rebuffering = false;
                st.silent_buffers = 0;
                st.samples.clear();
            }
            unsafe {
                ca::AudioQueueReset(eng.aq);
                ca::AudioQueuePause(eng.aq);
            }
        }
    }
}

// ============================================================================
// 3. In-Process Polyphonic Synthesized UI Sound Effects (48kHz Stereo Float32)
// ============================================================================

#[cfg(target_os = "macos")]
const SFX_SAMPLE_RATE: f64 = 48_000.0;

#[cfg(target_os = "macos")]
struct SfxBuffer {
    /// Interleaved stereo Float32 samples [L0, R0, L1, R1, ...]
    interleaved: Vec<f32>,
}

#[cfg(target_os = "macos")]
struct ActiveSfxVoice {
    buf: Arc<SfxBuffer>,
    offset: usize, // in interleaved floats (always even)
}

#[cfg(target_os = "macos")]
struct SfxMixerShared {
    voices: Vec<ActiveSfxVoice>,
    silent_buffers: u32,
    running: bool,
    play_gen: u64,
}

#[cfg(target_os = "macos")]
struct SfxEngine {
    aq: ca::AudioQueueRef,
    buffers: Vec<ca::AudioQueueBufferRef>,
    shared: *mut Mutex<SfxMixerShared>,
    library: HashMap<&'static str, Arc<SfxBuffer>>,
}

#[cfg(target_os = "macos")]
unsafe impl Send for SfxEngine {}

#[cfg(target_os = "macos")]
static SFX_ENGINE: OnceLock<Mutex<Option<SfxEngine>>> = OnceLock::new();

#[cfg(target_os = "macos")]
fn add_tone(
    l: &mut [f32],
    r: &mut [f32],
    start_sec: f64,
    dur_sec: f64,
    freq_start: f64,
    freq_end: f64,
    amp: f64,
    attack_sec: f64,
    decay_rate: f64,
    harmonic2: f64,
    pan: f64,
) {
    let total = l.len();
    let start_idx = (start_sec * SFX_SAMPLE_RATE) as usize;
    let dur_frames = (dur_sec * SFX_SAMPLE_RATE) as usize;
    if start_idx >= total {
        return;
    }
    let end_idx = (start_idx + dur_frames).min(total);
    let gain_l = (0.5 * (1.0 - pan)).sqrt();
    let gain_r = (0.5 * (1.0 + pan)).sqrt();
    let mut phase = 0.0f64;
    let mut phase2 = 0.0f64;

    for i in start_idx..end_idx {
        let t = (i - start_idx) as f64 / SFX_SAMPLE_RATE;
        let u = if dur_sec > 0.0 { t / dur_sec } else { 1.0 };
        let freq = freq_start + (freq_end - freq_start) * u;
        phase += (std::f64::consts::TAU * freq) / SFX_SAMPLE_RATE;
        phase2 += (std::f64::consts::TAU * freq * 2.0) / SFX_SAMPLE_RATE;

        let attack = if attack_sec > 0.0 {
            (t / attack_sec).min(1.0)
        } else {
            1.0
        };
        let tail = if u > 0.85 {
            (((u - 0.85) / 0.15) * std::f64::consts::FRAC_PI_2).cos()
        } else {
            1.0
        };
        let env = attack * (-decay_rate * t).exp() * tail;
        let sample = (phase.sin() + harmonic2 * phase2.sin()) * amp * env;
        l[i] += (sample * gain_l) as f32;
        r[i] += (sample * gain_r) as f32;
    }
}

#[cfg(target_os = "macos")]
fn add_click_transient(l: &mut [f32], r: &mut [f32], start_sec: f64, amp: f64) {
    let total = l.len();
    let start_idx = (start_sec * SFX_SAMPLE_RATE) as usize;
    let dur_frames = (0.014 * SFX_SAMPLE_RATE) as usize;
    if start_idx >= total {
        return;
    }
    let end_idx = (start_idx + dur_frames).min(total);

    let mut rng: u32 = 0x5A17_C0DE;
    let mut prev = 0.0f64;
    for i in start_idx..end_idx {
        let t = (i - start_idx) as f64 / SFX_SAMPLE_RATE;
        rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let white = ((rng >> 8) as f64 / 16_777_216.0) * 2.0 - 1.0;
        let hp = white - 0.72 * prev;
        prev = white;
        let env = (-420.0 * t).exp();
        let s = (hp * amp * env) as f32;
        l[i] += s;
        r[i] += s;
    }
}

#[cfg(target_os = "macos")]
fn build_sfx_buffer(dur_sec: f64, render: impl FnOnce(&mut [f32], &mut [f32])) -> Arc<SfxBuffer> {
    let frames = (dur_sec * SFX_SAMPLE_RATE).ceil() as usize;
    let mut l = vec![0.0f32; frames];
    let mut r = vec![0.0f32; frames];
    render(&mut l, &mut r);

    let mut interleaved = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        interleaved.push(l[i].tanh().clamp(-0.95, 0.95));
        interleaved.push(r[i].tanh().clamp(-0.95, 0.95));
    }
    Arc::new(SfxBuffer { interleaved })
}

#[cfg(target_os = "macos")]
fn synthesize_sfx_library() -> HashMap<&'static str, Arc<SfxBuffer>> {
    let mut lib = HashMap::new();
    lib.insert(
        "click",
        build_sfx_buffer(0.045, |l, r| {
            add_click_transient(l, r, 0.0, 0.24);
            add_tone(l, r, 0.0, 0.032, 1380.0, 620.0, 0.16, 0.001, 140.0, 0.18, 0.0);
            add_tone(l, r, 0.002, 0.036, 420.0, 240.0, 0.14, 0.001, 120.0, 0.08, 0.0);
        }),
    );
    lib.insert(
        "confirm",
        build_sfx_buffer(0.085, |l, r| {
            add_tone(l, r, 0.0, 0.070, 740.0, 880.0, 0.18, 0.002, 52.0, 0.14, 0.0);
            add_tone(l, r, 0.0, 0.040, 1480.0, 1480.0, 0.06, 0.001, 95.0, 0.0, 0.05);
        }),
    );
    lib.insert(
        "back",
        build_sfx_buffer(0.090, |l, r| {
            add_tone(l, r, 0.0, 0.048, 660.0, 560.0, 0.14, 0.002, 65.0, 0.10, -0.05);
            add_tone(l, r, 0.022, 0.062, 495.0, 440.0, 0.15, 0.002, 52.0, 0.08, -0.08);
        }),
    );
    lib.insert(
        "send",
        build_sfx_buffer(0.140, |l, r| {
            add_tone(l, r, 0.0, 0.085, 587.3, 620.0, 0.15, 0.003, 40.0, 0.12, -0.06);
            add_tone(l, r, 0.036, 0.100, 880.0, 910.0, 0.17, 0.003, 32.0, 0.14, 0.08);
        }),
    );
    lib.insert(
        "point",
        build_sfx_buffer(0.160, |l, r| {
            add_tone(l, r, 0.0, 0.140, 1046.5, 1046.5, 0.14, 0.003, 28.0, 0.16, 0.0);
            add_tone(l, r, 0.028, 0.125, 1318.5, 1318.5, 0.11, 0.004, 30.0, 0.10, 0.08);
        }),
    );
    lib.insert(
        "ptt_start",
        build_sfx_buffer(0.095, |l, r| {
            add_tone(l, r, 0.0, 0.080, 440.0, 660.0, 0.18, 0.004, 42.0, 0.12, 0.0);
            add_tone(l, r, 0.024, 0.065, 880.0, 940.0, 0.10, 0.003, 52.0, 0.06, 0.04);
        }),
    );
    lib.insert(
        "ptt_stop",
        build_sfx_buffer(0.085, |l, r| {
            add_tone(l, r, 0.0, 0.072, 620.0, 440.0, 0.16, 0.003, 48.0, 0.10, 0.0);
        }),
    );
    lib.insert(
        "call_start",
        build_sfx_buffer(0.240, |l, r| {
            add_tone(l, r, 0.0, 0.130, 523.25, 523.25, 0.14, 0.004, 24.0, 0.12, -0.10);
            add_tone(l, r, 0.045, 0.140, 659.25, 659.25, 0.15, 0.004, 22.0, 0.12, 0.0);
            add_tone(l, r, 0.090, 0.145, 783.99, 783.99, 0.16, 0.004, 20.0, 0.14, 0.10);
        }),
    );
    lib.insert(
        "call_end",
        build_sfx_buffer(0.190, |l, r| {
            add_tone(l, r, 0.0, 0.105, 659.25, 640.0, 0.14, 0.004, 28.0, 0.10, 0.06);
            add_tone(l, r, 0.055, 0.130, 493.88, 466.16, 0.15, 0.004, 24.0, 0.08, -0.06);
        }),
    );
    lib.insert(
        "done",
        build_sfx_buffer(0.220, |l, r| {
            add_tone(l, r, 0.0, 0.130, 587.33, 587.33, 0.14, 0.004, 24.0, 0.12, -0.06);
            add_tone(l, r, 0.055, 0.160, 987.77, 987.77, 0.15, 0.004, 20.0, 0.12, 0.08);
        }),
    );
    lib.insert(
        "stop",
        build_sfx_buffer(0.120, |l, r| {
            add_tone(l, r, 0.0, 0.055, 360.0, 280.0, 0.17, 0.002, 58.0, 0.08, 0.0);
            add_tone(l, r, 0.048, 0.065, 270.0, 220.0, 0.15, 0.002, 52.0, 0.06, 0.0);
        }),
    );
    lib.insert(
        "key",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 1)
            add_click_transient(l, r, 0.0, 0.055);
            add_tone(l, r, 0.0, 0.014, 1180.0, 560.0, 0.072, 0.0006, 200.0, 0.10, -0.06);
            add_tone(l, r, 0.0, 0.020, 290.0, 175.0, 0.062, 0.0008, 135.0, 0.06, -0.04);
        }),
    );
    lib.insert(
        "key2",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 2)
            add_click_transient(l, r, 0.0, 0.050);
            add_tone(l, r, 0.0, 0.014, 1290.0, 610.0, 0.068, 0.0006, 205.0, 0.09, 0.0);
            add_tone(l, r, 0.0, 0.020, 315.0, 188.0, 0.058, 0.0008, 140.0, 0.05, 0.0);
        }),
    );
    lib.insert(
        "key3",
        build_sfx_buffer(0.024, |l, r| {
            // Crisp, warm tactile mechanical/MacBook keycap click (variant 3)
            add_click_transient(l, r, 0.0, 0.052);
            add_tone(l, r, 0.0, 0.014, 1110.0, 520.0, 0.070, 0.0006, 195.0, 0.10, 0.06);
            add_tone(l, r, 0.0, 0.020, 272.0, 165.0, 0.060, 0.0008, 132.0, 0.06, 0.04);
        }),
    );
    lib.insert(
        "error",
        build_sfx_buffer(0.150, |l, r| {
            add_tone(l, r, 0.0, 0.070, 330.0, 311.1, 0.16, 0.003, 42.0, 0.14, -0.04);
            add_tone(l, r, 0.058, 0.088, 277.2, 246.9, 0.16, 0.003, 36.0, 0.12, 0.04);
        }),
    );
    lib
}

#[cfg(target_os = "macos")]
extern "C" fn sfx_out_callback(
    in_user_data: *mut c_void,
    in_aq: ca::AudioQueueRef,
    in_buffer: ca::AudioQueueBufferRef,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let shared = unsafe { &*(in_user_data as *const Mutex<SfxMixerShared>) };
    let cap_floats = unsafe { ((*in_buffer).m_audio_data_bytes_capacity as usize) / 4 };
    let dst = unsafe {
        std::slice::from_raw_parts_mut((*in_buffer).m_audio_data as *mut f32, cap_floats)
    };
    dst.fill(0.0);

    let (should_pause, pause_gen) = if let Ok(mut st) = shared.lock() {
        if !st.running {
            return;
        }
        if st.voices.is_empty() {
            st.silent_buffers = st.silent_buffers.saturating_add(1);
            // Auto-pause after ~1.2s of silence (120 * 10ms)
            if st.silent_buffers >= 120 {
                st.running = false;
                (true, st.play_gen)
            } else {
                (false, st.play_gen)
            }
        } else {
            st.silent_buffers = 0;
            for voice in &mut st.voices {
                let src = &voice.buf.interleaved;
                if voice.offset < src.len() {
                    let avail = (src.len() - voice.offset).min(cap_floats);
                    for i in 0..avail {
                        dst[i] += src[voice.offset + i];
                    }
                    voice.offset += avail;
                }
            }
            st.voices.retain(|v| v.offset < v.buf.interleaved.len());
            for sample in dst.iter_mut() {
                *sample = sample.clamp(-0.98, 0.98);
            }
            (false, st.play_gen)
        }
    } else {
        return;
    };

    if should_pause {
        let still_same_gen = shared
            .lock()
            .map(|st| !st.running && st.play_gen == pause_gen)
            .unwrap_or(false);
        if still_same_gen {
            unsafe {
                ca::AudioQueuePause(in_aq);
            }
        }
        return;
    }

    unsafe {
        (*in_buffer).m_audio_data_byte_size = (cap_floats * 4) as u32;
        ca::AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, ptr::null());
    }
}

#[cfg(target_os = "macos")]
fn create_sfx_engine() -> Result<SfxEngine, String> {
    let shared = Box::into_raw(Box::new(Mutex::new(SfxMixerShared {
        voices: Vec::with_capacity(8),
        silent_buffers: 0,
        running: false,
        play_gen: 0,
    })));

    let fmt = ca::AudioStreamBasicDescription {
        m_sample_rate: SFX_SAMPLE_RATE,
        m_format_id: ca::K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: ca::K_AUDIO_FORMAT_FLAG_IS_FLOAT | ca::K_AUDIO_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: 8,
        m_frames_per_packet: 1,
        m_bytes_per_frame: 8,
        m_channels_per_frame: 2,
        m_bits_per_channel: 32,
        m_reserved: 0,
    };

    let mut aq: ca::AudioQueueRef = ptr::null_mut();
    let st = unsafe {
        ca::AudioQueueNewOutput(
            &fmt,
            sfx_out_callback,
            shared as *mut c_void,
            ptr::null(),
            ptr::null(),
            0,
            &mut aq,
        )
    };
    if st != 0 || aq.is_null() {
        unsafe {
            drop(Box::from_raw(shared));
        }
        return Err(format!("创建 SFX 音频队列失败 ({st})"));
    }

    // 3 x 10ms stereo Float32 buffers = 480 frames * 8 bytes = 3840 bytes (<10ms latency)
    let buf_bytes = 480 * 8;
    let mut buffers = Vec::with_capacity(3);
    for _ in 0..3 {
        let mut buf: ca::AudioQueueBufferRef = ptr::null_mut();
        let ast = unsafe { ca::AudioQueueAllocateBuffer(aq, buf_bytes, &mut buf) };
        if ast != 0 || buf.is_null() {
            unsafe {
                ca::AudioQueueDispose(aq, 1);
                drop(Box::from_raw(shared));
            }
            return Err(format!("分配 SFX 音频缓冲失败 ({ast})"));
        }
        buffers.push(buf);
    }

    Ok(SfxEngine {
        aq,
        buffers,
        shared,
        library: synthesize_sfx_library(),
    })
}

pub fn sfx_play(sound: &str) -> Result<(), String> {
    if cfg!(test) {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = sound;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let slot = SFX_ENGINE.get_or_init(|| Mutex::new(None));
        let mut guard = slot
            .lock()
            .map_err(|_| "sfx engine lock poisoned".to_string())?;
        if guard.is_none() {
            *guard = Some(create_sfx_engine()?);
        }
        let Some(eng) = guard.as_mut() else {
            return Ok(());
        };
        let Some(buf) = eng.library.get(sound).cloned() else {
            return Ok(());
        };

        let mut need_start = false;
        {
            let mut st = unsafe { &*eng.shared }
                .lock()
                .map_err(|_| "sfx mixer lock poisoned".to_string())?;
            if st.voices.len() >= 6 {
                st.voices.remove(0);
            }
            st.voices.push(ActiveSfxVoice { buf, offset: 0 });
            st.silent_buffers = 0;
            if !st.running {
                need_start = true;
            }
        }

        if need_start {
            // Stop synchronously while running==false so flushed callbacks do not re-enqueue
            unsafe {
                ca::AudioQueueStop(eng.aq, 1);
            }
            if let Ok(mut st) = unsafe { &*eng.shared }.lock() {
                st.play_gen = st.play_gen.wrapping_add(1);
                st.running = true;
            }
            unsafe {
                for &b in &eng.buffers {
                    sfx_out_callback(eng.shared as *mut c_void, eng.aq, b);
                }
                let _ = ca::AudioQueueStart(eng.aq, ptr::null());
            }
        }
        Ok(())
    }
}
