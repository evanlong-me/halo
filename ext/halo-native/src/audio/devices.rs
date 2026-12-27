use std::ffi::{CStr, c_void};
use std::ptr;
#[cfg(target_os = "macos")]
use super::ca::ca;

// ============================================================================
// CoreAudio Built-In Mac Microphone Selection (Zero Bluetooth HFP Wake-Up)
// ============================================================================

#[cfg(target_os = "macos")]
pub(super) fn cf_string_to_rust(cf: ca::CFStringRef) -> String {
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
pub(super) fn device_has_input_channels(dev_id: ca::AudioDeviceID) -> bool {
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
pub(super) fn find_builtin_mic_uid_cf() -> ca::CFStringRef {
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
pub(super) fn default_input_should_avoid_hfp() -> bool {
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
pub(super) unsafe fn bind_queue_to_builtin_mic(aq: ca::AudioQueueRef) {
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
