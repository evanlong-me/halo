// Native macOS hardware binding, Keychain storage, and anti-reverse-engineering bridge.
// Statically archived into libhalo_macos_bridge.a (compiled with -fvisibility=hidden in release).

#import <CommonCrypto/CommonCryptor.h>
#import <CommonCrypto/CommonHMAC.h>
#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#import <IOKit/IOKitLib.h>
#import <Security/SecCode.h>
#import <Security/Security.h>
#import <dlfcn.h>
#import <mach-o/dyld.h>
#import <stdint.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>
#import <sys/sysctl.h>
#import <sys/types.h>
#import <unistd.h>

#ifndef PT_DENY_ATTACH
#define PT_DENY_ATTACH 31
#endif

static void copy_cstr(char *dst, size_t cap, const char *src) {
    if (!dst || cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t len = strlen(src);
    if (len >= cap) len = cap - 1;
    memcpy(dst, src, len);
    dst[len] = '\0';
}

static void read_iokit_string_prop(io_service_t service, CFStringRef key, char *out, size_t cap) {
    if (!out || cap == 0) return;
    out[0] = '\0';
    if (!service) return;
    CFTypeRef prop = IORegistryEntryCreateCFProperty(service, key, kCFAllocatorDefault, 0);
    if (!prop) return;
    if (CFGetTypeID(prop) == CFStringGetTypeID()) {
        CFStringGetCString((CFStringRef)prop, out, (CFIndex)cap, kCFStringEncodingUTF8);
    }
    CFRelease(prop);
}

static void read_sysctl_str(const char *name, char *out, size_t cap) {
    if (!out || cap == 0) return;
    out[0] = '\0';
    size_t len = cap;
    if (sysctlbyname(name, out, &len, NULL, 0) != 0) {
        out[0] = '\0';
    } else if (len > 0 && len <= cap) {
        out[cap - 1] = '\0';
    }
}

int32_t halo_sec_get_platform_info(
    char *uuid_buf, size_t uuid_cap,
    char *serial_buf, size_t serial_cap,
    char *model_buf, size_t model_cap,
    char *cpu_buf, size_t cpu_cap,
    char *os_buf, size_t os_cap
) {
    @autoreleasepool {
        if (uuid_buf && uuid_cap > 0) uuid_buf[0] = '\0';
        if (serial_buf && serial_cap > 0) serial_buf[0] = '\0';
        if (model_buf && model_cap > 0) model_buf[0] = '\0';
        if (cpu_buf && cpu_cap > 0) cpu_buf[0] = '\0';
        if (os_buf && os_cap > 0) os_buf[0] = '\0';

        CFMutableDictionaryRef matching = IOServiceMatching("IOPlatformExpertDevice");
        if (matching) {
            io_service_t service = IOServiceGetMatchingService(kIOMainPortDefault, matching);
            if (service) {
                read_iokit_string_prop(service, CFSTR(kIOPlatformUUIDKey), uuid_buf, uuid_cap);
                read_iokit_string_prop(service, CFSTR(kIOPlatformSerialNumberKey), serial_buf, serial_cap);
                IOObjectRelease(service);
            }
        }

        read_sysctl_str("hw.model", model_buf, model_cap);
        read_sysctl_str("machdep.cpu.brand_string", cpu_buf, cpu_cap);

        NSOperatingSystemVersion v = [[NSProcessInfo processInfo] operatingSystemVersion];
        char tmp[64];
        snprintf(tmp, sizeof(tmp), "%ld.%ld.%ld",
                 (long)v.majorVersion, (long)v.minorVersion, (long)v.patchVersion);
        copy_cstr(os_buf, os_cap, tmp);

        return (uuid_buf && uuid_buf[0] != '\0') ? 1 : 0;
    }
}

void halo_sec_deny_attach(void) {
    typedef int (*ptrace_fn_t)(int request, pid_t pid, caddr_t addr, int data);
    void *handle = dlopen(NULL, RTLD_GLOBAL | RTLD_NOW);
    if (!handle) return;
    ptrace_fn_t fn = (ptrace_fn_t)dlsym(handle, "ptrace");
    if (fn) {
        fn(PT_DENY_ATTACH, 0, (caddr_t)0, 0);
    }
}

int32_t halo_sec_is_debugger_attached(void) {
    int mib[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid() };
    struct kinfo_proc info;
    memset(&info, 0, sizeof(info));
    size_t size = sizeof(info);
    if (sysctl(mib, 4, &info, &size, NULL, 0) != 0) {
        return 0;
    }
    return ((info.kp_proc.p_flag & P_TRACED) != 0) ? 1 : 0;
}

int32_t halo_sec_check_dyld_images(char *out_buf, size_t out_cap) {
    if (out_buf && out_cap > 0) out_buf[0] = '\0';
    static const char *const kSuspicious[] = {
        "frida",
        "substrate",
        "cycript",
        "libhooker",
        "ellekit",
        "dobby",
        "fishhook",
        "libreveal",
        "insert_dylib",
    };
    const size_t n_sus = sizeof(kSuspicious) / sizeof(kSuspicious[0]);
    uint32_t count = _dyld_image_count();
    int32_t hits = 0;
    size_t used = 0;

    for (uint32_t i = 0; i < count; i++) {
        const char *name = _dyld_get_image_name(i);
        if (!name) continue;
        // Lowercase local copy for case-insensitive matching
        char lower[512];
        size_t len = strlen(name);
        if (len >= sizeof(lower)) len = sizeof(lower) - 1;
        for (size_t j = 0; j < len; j++) {
            char c = name[j];
            lower[j] = (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
        }
        lower[len] = '\0';

        for (size_t k = 0; k < n_sus; k++) {
            if (strstr(lower, kSuspicious[k]) != NULL) {
                hits += 1;
                if (out_buf && out_cap > used + 2) {
                    int written = snprintf(
                        out_buf + used,
                        out_cap - used,
                        "%s%s",
                        used > 0 ? "\n" : "",
                        name
                    );
                    if (written > 0) {
                        used += (size_t)written;
                        if (used >= out_cap) used = out_cap - 1;
                    }
                }
                break;
            }
        }
    }
    return hits;
}

int32_t halo_sec_check_code_signature(void) {
    SecCodeRef selfCode = NULL;
    OSStatus st = SecCodeCopySelf(kSecCSDefaultFlags, &selfCode);
    if (st != errSecSuccess || !selfCode) {
        return -1;
    }
    OSStatus valid = SecCodeCheckValidity(selfCode, kSecCSDefaultFlags, NULL);
    CFRelease(selfCode);
    return (valid == errSecSuccess) ? 1 : 0;
}

// ============================================================================
// Hardware-Bound Encrypted Local Vault Crypto Primitives
// (Replaces legacy login.keychain-db SecItem* calls to eliminate per-update
// macOS Keychain ACL password prompts on self-signed / OTA-updated builds.)
// ============================================================================

int32_t halo_sec_random_bytes(uint8_t *buf, size_t len) {
    if (!buf || len == 0) return -1;
    int status = SecRandomCopyBytes(kSecRandomDefault, len, buf);
    return (status == errSecSuccess) ? 1 : -1;
}

int32_t halo_sec_aes256_cbc_encrypt(
    const uint8_t *key32,
    const uint8_t *iv16,
    const uint8_t *pt,
    size_t pt_len,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len
) {
    if (!key32 || !iv16 || !out_buf || !out_len) return -1;
    if (pt_len > 0 && !pt) return -1;
    size_t moved = 0;
    CCCryptorStatus st = CCCrypt(
        kCCEncrypt,
        kCCAlgorithmAES,
        kCCOptionPKCS7Padding,
        key32,
        kCCKeySizeAES256,
        iv16,
        pt,
        pt_len,
        out_buf,
        out_cap,
        &moved
    );
    if (st != kCCSuccess) {
        *out_len = 0;
        return -1;
    }
    *out_len = moved;
    return 1;
}

int32_t halo_sec_aes256_cbc_decrypt(
    const uint8_t *key32,
    const uint8_t *iv16,
    const uint8_t *ct,
    size_t ct_len,
    uint8_t *out_buf,
    size_t out_cap,
    size_t *out_len
) {
    if (!key32 || !iv16 || !ct || ct_len == 0 || !out_buf || !out_len) return -1;
    size_t moved = 0;
    CCCryptorStatus st = CCCrypt(
        kCCDecrypt,
        kCCAlgorithmAES,
        kCCOptionPKCS7Padding,
        key32,
        kCCKeySizeAES256,
        iv16,
        ct,
        ct_len,
        out_buf,
        out_cap,
        &moved
    );
    if (st != kCCSuccess) {
        *out_len = 0;
        return -1;
    }
    *out_len = moved;
    return 1;
}

int32_t halo_sec_hmac_sha256(
    const uint8_t *key,
    size_t key_len,
    const uint8_t *data,
    size_t data_len,
    uint8_t *out32
) {
    if (!key || key_len == 0 || !out32) return -1;
    if (data_len > 0 && !data) return -1;
    CCHmac(kCCHmacAlgSHA256, key, key_len, data, data_len, out32);
    return 1;
}

int32_t halo_sec_consttime_eq(const uint8_t *a, const uint8_t *b, size_t len) {
    if (!a || !b) return 0;
    return timingsafe_bcmp(a, b, len) == 0 ? 1 : 0;
}
