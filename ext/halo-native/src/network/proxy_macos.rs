//! Pure-Rust macOS system proxy inspection via `SCDynamicStoreCopyProxies`.
//! Replaces the proxy inspection part of `helper/bridge/bridge_network.m`.

use serde::Serialize;
use std::ffi::{c_char, c_void};
use std::ptr;

type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFTypeID = usize;

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NUMBER_SINT64_TYPE: isize = 4;

unsafe extern "C" {
    fn SCDynamicStoreCopyProxies(store: *const c_void) -> CFDictionaryRef;

    fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> CFTypeRef;
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    fn CFStringGetTypeID() -> CFTypeID;
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: isize,
        encoding: u32,
    ) -> u8;
    fn CFNumberGetTypeID() -> CFTypeID;
    fn CFNumberGetValue(number: CFTypeRef, the_type: isize, value_ptr: *mut c_void) -> u8;
    fn CFBooleanGetTypeID() -> CFTypeID;
    fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    fn CFRelease(cf: CFTypeRef);

    static kCFNetworkProxiesHTTPEnable: CFStringRef;
    static kCFNetworkProxiesHTTPProxy: CFStringRef;
    static kCFNetworkProxiesHTTPPort: CFStringRef;
    static kCFNetworkProxiesHTTPSEnable: CFStringRef;
    static kCFNetworkProxiesHTTPSProxy: CFStringRef;
    static kCFNetworkProxiesHTTPSPort: CFStringRef;
    static kCFNetworkProxiesSOCKSEnable: CFStringRef;
    static kCFNetworkProxiesSOCKSProxy: CFStringRef;
    static kCFNetworkProxiesSOCKSPort: CFStringRef;
    static kCFNetworkProxiesProxyAutoConfigEnable: CFStringRef;
    static kCFNetworkProxiesProxyAutoConfigURLString: CFStringRef;
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SystemProxySnapshot {
    pub(super) http_enabled: bool,
    pub(super) http_proxy: String,
    pub(super) http_port: i64,
    pub(super) https_enabled: bool,
    pub(super) https_proxy: String,
    pub(super) https_port: i64,
    pub(super) socks_enabled: bool,
    pub(super) socks_proxy: String,
    pub(super) socks_port: i64,
    pub(super) pac_enabled: bool,
    pub(super) pac_url: String,
    pub(super) suggested_proxy_url: String,
    pub(super) summary: String,
}

unsafe fn dict_get_string(dict: CFDictionaryRef, key: CFStringRef) -> String {
    if dict.is_null() || key.is_null() {
        return String::new();
    }
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() || unsafe { CFGetTypeID(val) != CFStringGetTypeID() } {
        return String::new();
    }
    let mut buf = [0u8; 512];
    let ok = unsafe {
        CFStringGetCString(
            val,
            buf.as_mut_ptr().cast::<c_char>(),
            buf.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
        )
    };
    if ok == 0 {
        return String::new();
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..nul]).to_string()
}

unsafe fn dict_get_i64(dict: CFDictionaryRef, key: CFStringRef) -> i64 {
    if dict.is_null() || key.is_null() {
        return 0;
    }
    let val = unsafe { CFDictionaryGetValue(dict, key) };
    if val.is_null() {
        return 0;
    }
    let tid = unsafe { CFGetTypeID(val) };
    if tid == unsafe { CFBooleanGetTypeID() } {
        return i64::from(unsafe { CFBooleanGetValue(val) } != 0);
    }
    if tid == unsafe { CFNumberGetTypeID() } {
        let mut out: i64 = 0;
        let ok = unsafe {
            CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&raw mut out).cast::<c_void>())
        };
        if ok != 0 {
            return out;
        }
    }
    0
}

unsafe fn dict_get_bool(dict: CFDictionaryRef, key: CFStringRef) -> bool {
    unsafe { dict_get_i64(dict, key) != 0 }
}

pub(super) fn read_system_proxy() -> SystemProxySnapshot {
    let raw = unsafe { SCDynamicStoreCopyProxies(ptr::null()) };
    if raw.is_null() {
        return SystemProxySnapshot {
            summary: "未开启系统代理（直连）".to_string(),
            ..Default::default()
        };
    }

    let (
        http_enabled,
        http_proxy,
        http_port,
        https_enabled,
        https_proxy,
        https_port,
        socks_enabled,
        socks_proxy,
        socks_port,
        pac_enabled,
        pac_url,
    ) = unsafe {
        let res = (
            dict_get_bool(raw, kCFNetworkProxiesHTTPEnable),
            dict_get_string(raw, kCFNetworkProxiesHTTPProxy),
            dict_get_i64(raw, kCFNetworkProxiesHTTPPort),
            dict_get_bool(raw, kCFNetworkProxiesHTTPSEnable),
            dict_get_string(raw, kCFNetworkProxiesHTTPSProxy),
            dict_get_i64(raw, kCFNetworkProxiesHTTPSPort),
            dict_get_bool(raw, kCFNetworkProxiesSOCKSEnable),
            dict_get_string(raw, kCFNetworkProxiesSOCKSProxy),
            dict_get_i64(raw, kCFNetworkProxiesSOCKSPort),
            dict_get_bool(raw, kCFNetworkProxiesProxyAutoConfigEnable),
            dict_get_string(raw, kCFNetworkProxiesProxyAutoConfigURLString),
        );
        CFRelease(raw);
        res
    };

    let (suggested_proxy_url, summary) = if https_enabled && !https_proxy.is_empty() && https_port > 0 {
        (
            format!("http://{https_proxy}:{https_port}"),
            format!("HTTP/HTTPS {https_proxy}:{https_port}"),
        )
    } else if http_enabled && !http_proxy.is_empty() && http_port > 0 {
        (
            format!("http://{http_proxy}:{http_port}"),
            format!("HTTP {http_proxy}:{http_port}"),
        )
    } else if socks_enabled && !socks_proxy.is_empty() && socks_port > 0 {
        (
            format!("socks5://{socks_proxy}:{socks_port}"),
            format!("SOCKS5 {socks_proxy}:{socks_port}"),
        )
    } else if pac_enabled && !pac_url.is_empty() {
        (String::new(), format!("PAC {pac_url}"))
    } else {
        (String::new(), "未开启系统代理（直连）".to_string())
    };

    SystemProxySnapshot {
        http_enabled,
        http_proxy,
        http_port,
        https_enabled,
        https_proxy,
        https_port,
        socks_enabled,
        socks_proxy,
        socks_port,
        pac_enabled,
        pac_url,
        suggested_proxy_url,
        summary,
    }
}
