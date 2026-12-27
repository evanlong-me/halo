//! Pure-Rust macOS hardware identity, runtime integrity checks, and vault crypto primitives.
//! Replaces `helper/halo_security.m` directly via `libc` and macOS system C frameworks.

use std::ffi::{c_char, c_int, c_void, CStr};
use std::ptr;

type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFTypeID = usize;
type CFAllocatorRef = *const c_void;
type CFMutableDictionaryRef = *mut c_void;
type IOServiceT = u32;
type IOObjectT = u32;
type MachPortT = u32;
type OSStatus = i32;
type CCCryptorStatus = i32;

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_IO_MAIN_PORT_DEFAULT: MachPortT = 0;
const K_SEC_CS_DEFAULT_FLAGS: u32 = 0;
const K_CC_ENCRYPT: u32 = 0;
const K_CC_DECRYPT: u32 = 1;
const K_CC_ALGORITHM_AES: u32 = 0;
const K_CC_OPTION_PKCS7_PADDING: u32 = 1;
const K_CC_KEY_SIZE_AES256: usize = 32;
const K_CC_SUCCESS: CCCryptorStatus = 0;
const K_CC_HMAC_ALG_SHA256: u32 = 2;
#[allow(dead_code)]
const PT_DENY_ATTACH: c_int = 31;

unsafe extern "C" {
    fn CFStringCreateWithCString(
        alloc: CFAllocatorRef,
        c_str: *const c_char,
        encoding: u32,
    ) -> CFStringRef;
    fn CFStringGetTypeID() -> CFTypeID;
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: isize,
        encoding: u32,
    ) -> u8;
    fn CFRelease(cf: CFTypeRef);

    fn IOServiceMatching(name: *const c_char) -> CFMutableDictionaryRef;
    fn IOServiceGetMatchingService(
        main_port: MachPortT,
        matching: CFMutableDictionaryRef,
    ) -> IOServiceT;
    fn IORegistryEntryCreateCFProperty(
        entry: IOServiceT,
        key: CFStringRef,
        allocator: CFAllocatorRef,
        options: u32,
    ) -> CFTypeRef;
    fn IOObjectRelease(object: IOObjectT) -> i32;

    fn _dyld_image_count() -> u32;
    fn _dyld_get_image_name(image_index: u32) -> *const c_char;

    fn SecCodeCopySelf(flags: u32, self_code: *mut CFTypeRef) -> OSStatus;
    fn SecCodeCheckValidity(code: CFTypeRef, flags: u32, requirement: CFTypeRef) -> OSStatus;
    fn SecRandomCopyBytes(rnd: *const c_void, count: usize, bytes: *mut u8) -> c_int;

    fn CCCrypt(
        op: u32,
        alg: u32,
        options: u32,
        key: *const c_void,
        key_length: usize,
        iv: *const c_void,
        data_in: *const c_void,
        data_in_length: usize,
        data_out: *mut c_void,
        data_out_available: usize,
        data_out_moved: *mut usize,
    ) -> CCCryptorStatus;

    fn CCHmac(
        algorithm: u32,
        key: *const c_void,
        key_length: usize,
        data: *const c_void,
        data_length: usize,
        mac_out: *mut c_void,
    );
}

fn cbuf_to_string(buf: &[u8]) -> String {
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).trim().to_string()
}

fn read_iokit_string_prop(service: IOServiceT, key: &CStr) -> String {
    if service == 0 {
        return String::new();
    }
    unsafe {
        let cf_key = CFStringCreateWithCString(ptr::null(), key.as_ptr(), K_CF_STRING_ENCODING_UTF8);
        if cf_key.is_null() {
            return String::new();
        }
        let prop = IORegistryEntryCreateCFProperty(service, cf_key, ptr::null(), 0);
        CFRelease(cf_key);
        if prop.is_null() {
            return String::new();
        }
        let out = if CFGetTypeID(prop) == CFStringGetTypeID() {
            let mut buf = [0u8; 128];
            if CFStringGetCString(
                prop,
                buf.as_mut_ptr() as *mut c_char,
                buf.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
            ) != 0
            {
                cbuf_to_string(&buf)
            } else {
                String::new()
            }
        } else {
            String::new()
        };
        CFRelease(prop);
        out
    }
}

fn read_sysctl_str(name: &CStr) -> String {
    let mut buf = [0u8; 128];
    let mut len = buf.len();
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buf.as_mut_ptr() as *mut c_void,
            &raw mut len,
            ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || len == 0 {
        return String::new();
    }
    buf[buf.len() - 1] = 0;
    cbuf_to_string(&buf)
}

pub(super) fn get_platform_info() -> (String, String, String, String, String) {
    let mut uuid = String::new();
    let mut serial = String::new();
    unsafe {
        let matching = IOServiceMatching(c"IOPlatformExpertDevice".as_ptr());
        if !matching.is_null() {
            let service = IOServiceGetMatchingService(K_IO_MAIN_PORT_DEFAULT, matching);
            if service != 0 {
                uuid = read_iokit_string_prop(service, c"IOPlatformUUID");
                serial = read_iokit_string_prop(service, c"IOPlatformSerialNumber");
                IOObjectRelease(service);
            }
        }
    }
    let model = read_sysctl_str(c"hw.model");
    let cpu = read_sysctl_str(c"machdep.cpu.brand_string");
    let os_version = read_sysctl_str(c"kern.osproductversion");
    (uuid, serial, model, cpu, os_version)
}

#[allow(dead_code)]
pub(super) fn deny_attach() {
    type PtraceFn = unsafe extern "C" fn(c_int, libc::pid_t, *mut c_char, c_int) -> c_int;
    unsafe {
        let handle = libc::dlopen(ptr::null(), libc::RTLD_GLOBAL | libc::RTLD_NOW);
        if handle.is_null() {
            return;
        }
        let sym = libc::dlsym(handle, c"ptrace".as_ptr());
        if !sym.is_null() {
            let ptrace_fn: PtraceFn = std::mem::transmute(sym);
            let _ = ptrace_fn(PT_DENY_ATTACH, 0, ptr::null_mut(), 0);
        }
    }
}

pub(super) fn is_debugger_attached() -> bool {
    // Darwin `struct kinfo_proc` ABI (macOS arm64/x86_64):
    //   sizeof(kinfo_proc) = 648, offsetof(kp_proc.p_flag) = 32, sizeof(p_flag) = 4, P_TRACED = 0x800
    const KINFO_PROC_SIZE: usize = 648;
    const KP_PROC_P_FLAG_OFFSET: usize = 32;
    const P_TRACED: i32 = 0x0000_0800;
    unsafe {
        let mut mib = [
            libc::CTL_KERN,
            libc::KERN_PROC,
            libc::KERN_PROC_PID,
            libc::getpid(),
        ];
        let mut buf = [0u8; KINFO_PROC_SIZE];
        let mut size = buf.len();
        let rc = libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            buf.as_mut_ptr().cast::<c_void>(),
            &raw mut size,
            ptr::null_mut(),
            0,
        );
        if rc != 0 || size < KP_PROC_P_FLAG_OFFSET + 4 {
            return false;
        }
        let p_flag = i32::from_ne_bytes(
            buf[KP_PROC_P_FLAG_OFFSET..KP_PROC_P_FLAG_OFFSET + 4]
                .try_into()
                .unwrap(),
        );
        (p_flag & P_TRACED) != 0
    }
}

pub(super) fn check_dyld_images() -> Vec<String> {
    const SUSPICIOUS: &[&str] = &[
        "frida",
        "substrate",
        "cycript",
        "libhooker",
        "ellekit",
        "dobby",
        "fishhook",
        "libreveal",
        "insert_dylib",
    ];
    let mut hits = Vec::new();
    let count = unsafe { _dyld_image_count() };
    for i in 0..count {
        let ptr = unsafe { _dyld_get_image_name(i) };
        if ptr.is_null() {
            continue;
        }
        let name = unsafe { CStr::from_ptr(ptr) }.to_string_lossy();
        let lower = name.to_ascii_lowercase();
        if SUSPICIOUS.iter().any(|pat| lower.contains(pat)) {
            hits.push(name.into_owned());
        }
    }
    hits
}

pub(super) fn check_code_signature() -> bool {
    unsafe {
        let mut self_code: CFTypeRef = ptr::null();
        let st = SecCodeCopySelf(K_SEC_CS_DEFAULT_FLAGS, &raw mut self_code);
        if st != 0 || self_code.is_null() {
            return false;
        }
        let valid = SecCodeCheckValidity(self_code, K_SEC_CS_DEFAULT_FLAGS, ptr::null());
        CFRelease(self_code);
        valid == 0
    }
}

pub(super) fn random_bytes(buf: &mut [u8]) -> bool {
    if buf.is_empty() {
        return false;
    }
    unsafe { SecRandomCopyBytes(ptr::null(), buf.len(), buf.as_mut_ptr()) == 0 }
}

pub(super) fn aes256_cbc_encrypt(key32: &[u8; 32], iv16: &[u8; 16], pt: &[u8]) -> Option<Vec<u8>> {
    let mut ct = vec![0u8; pt.len() + 32];
    let mut moved: usize = 0;
    let st = unsafe {
        CCCrypt(
            K_CC_ENCRYPT,
            K_CC_ALGORITHM_AES,
            K_CC_OPTION_PKCS7_PADDING,
            key32.as_ptr().cast::<c_void>(),
            K_CC_KEY_SIZE_AES256,
            iv16.as_ptr().cast::<c_void>(),
            if pt.is_empty() { ptr::null() } else { pt.as_ptr().cast::<c_void>() },
            pt.len(),
            ct.as_mut_ptr().cast::<c_void>(),
            ct.len(),
            &raw mut moved,
        )
    };
    if st != K_CC_SUCCESS || moved == 0 || moved > ct.len() {
        return None;
    }
    ct.truncate(moved);
    Some(ct)
}

pub(super) fn aes256_cbc_decrypt(key32: &[u8; 32], iv16: &[u8; 16], ct: &[u8]) -> Option<Vec<u8>> {
    if ct.is_empty() || ct.len() % 16 != 0 {
        return None;
    }
    let mut pt = vec![0u8; ct.len() + 16];
    let mut moved: usize = 0;
    let st = unsafe {
        CCCrypt(
            K_CC_DECRYPT,
            K_CC_ALGORITHM_AES,
            K_CC_OPTION_PKCS7_PADDING,
            key32.as_ptr().cast::<c_void>(),
            K_CC_KEY_SIZE_AES256,
            iv16.as_ptr().cast::<c_void>(),
            ct.as_ptr().cast::<c_void>(),
            ct.len(),
            pt.as_mut_ptr().cast::<c_void>(),
            pt.len(),
            &raw mut moved,
        )
    };
    if st != K_CC_SUCCESS || moved > pt.len() {
        return None;
    }
    pt.truncate(moved);
    Some(pt)
}

pub(super) fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    unsafe {
        CCHmac(
            K_CC_HMAC_ALG_SHA256,
            key.as_ptr().cast::<c_void>(),
            key.len(),
            if data.is_empty() { ptr::null() } else { data.as_ptr().cast::<c_void>() },
            data.len(),
            out.as_mut_ptr().cast::<c_void>(),
        );
    }
    out
}

pub(super) fn consttime_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let diff = a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y));
    diff == 0
}

pub(super) fn current_uid() -> u32 {
    unsafe { libc::getuid() }
}
