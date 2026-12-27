#import "bridge_common.h"

// ============================================================================
// 1. Microphone TCC Auth (AVCaptureDevice)
// ============================================================================

int32_t halo_mic_check_auth(void) {
    @autoreleasepool {
        AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (st == AVAuthorizationStatusAuthorized) return 1;
        if (st == AVAuthorizationStatusDenied || st == AVAuthorizationStatusRestricted) return 0;
        return -1;
    }
}

int32_t halo_mic_request_auth(void) {
    @autoreleasepool {
        AVAuthorizationStatus auth = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (auth == AVAuthorizationStatusAuthorized) return 1;
        if (auth == AVAuthorizationStatusDenied || auth == AVAuthorizationStatusRestricted) return 0;

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block BOOL granted = NO;
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL ok) {
            granted = ok;
            dispatch_semaphore_signal(sem);
        }];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60 * NSEC_PER_SEC)));
        return granted ? 1 : 0;
    }
}

// ============================================================================
// 1b. Automation (AppleEvents) TCC Auth (AEDeterminePermissionToAutomateTarget)
// ============================================================================
// Direct in-process TCC probe for `com.apple.systemevents`:
//   1  = granted (noErr)
//   0  = denied  (errAEEventNotPermitted / -1743)
//  -1  = unknown (errAEEventWouldRequireUserConsent / -1744 — not yet prompted)
//  -2  = target unavailable (procNotFound / -600 — System Events not running or suspended)
int32_t halo_automation_check_system_events(int32_t ask_user_if_needed) {
    @autoreleasepool {
        const char *bundleId = "com.apple.systemevents";
        AEAddressDesc targetDesc;
        OSStatus createStatus = AECreateDesc(
            typeApplicationBundleID,
            bundleId,
            (Size)strlen(bundleId),
            &targetDesc
        );
        if (createStatus != noErr) {
            return -2;
        }
        OSStatus status = AEDeterminePermissionToAutomateTarget(
            &targetDesc,
            typeWildCard,
            typeWildCard,
            ask_user_if_needed ? true : false
        );
        AEDisposeDesc(&targetDesc);
        if (status == noErr) return 1;
        if (status == -1743) return 0;  // errAEEventNotPermitted
        if (status == -1744) return -1; // errAEEventWouldRequireUserConsent
        if (status == -600) return -2;  // procNotFound
        return -2;
    }
}

// ============================================================================
// 2. Halo Window Shareability + ScreenCaptureKit Zero-Disk-IO Capture
// ============================================================================

static BOOL ensureSingleWindowShareable(NSWindow *win) {
    if (!win) return NO;
    NSString *title = win.title ?: @"";
    if ([title hasPrefix:@"__halo_"]) {
        return NO;
    }
    if (win.sharingType == NSWindowSharingNone) {
        win.sharingType = NSWindowSharingReadOnly;
        return YES;
    }
    return NO;
}

static int32_t ensureAllHaloWindowsShareableOnMain(void) {
    if (!NSApp) return 0;
    int32_t updated = 0;
    for (NSWindow *win in [NSApp windows]) {
        if (ensureSingleWindowShareable(win)) {
            updated += 1;
        }
    }
    return updated;
}

static void installHaloWindowShareabilityObserversOnMain(void) {
    static BOOL sObserversInstalled = NO;
    if (sObserversInstalled) return;
    sObserversInstalled = YES;

    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    NSArray<NSNotificationName> *windowEvents = @[
        NSWindowDidBecomeKeyNotification,
        NSWindowDidBecomeMainNotification,
        NSWindowDidExposeNotification,
        NSWindowDidChangeOcclusionStateNotification,
    ];
    for (NSNotificationName name in windowEvents) {
        [nc addObserverForName:name
                        object:nil
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification *note) {
            if ([note.object isKindOfClass:[NSWindow class]]) {
                ensureSingleWindowShareable((NSWindow *)note.object);
            }
        }];
    }
    [nc addObserverForName:NSApplicationDidBecomeActiveNotification
                    object:nil
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification *note) {
        (void)note;
        ensureAllHaloWindowsShareableOnMain();
    }];
}

/// Ensures every Halo app window uses `NSWindowSharingReadOnly` (never `NSWindowSharingNone`)
/// and installs lightweight lifecycle observers so newly opened HUD/Settings/Board/Dialog windows
/// remain visible in ScreenCaptureKit, screenshots, and external screen sharing.
int32_t halo_ensure_windows_shareable(void) {
    @autoreleasepool {
        if ([NSThread isMainThread]) {
            installHaloWindowShareabilityObserversOnMain();
            return ensureAllHaloWindowsShareableOnMain();
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                installHaloWindowShareabilityObserversOnMain();
                ensureAllHaloWindowsShareableOnMain();
            }
        });
        return 1;
    }
}

char *copyJsonCString(NSDictionary *dict) {
    if (!dict) return NULL;
    NSData *json = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    if (!json || json.length == 0) return NULL;
    char *out = (char *)malloc(json.length + 1);
    if (!out) return NULL;
    memcpy(out, json.bytes, json.length);
    out[json.length] = '\0';
    return out;
}

CGFloat displayBackingScaleFactor(CGDirectDisplayID displayID, CGFloat logicalW) {
    if (logicalW <= 0.0) return 1.0;
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(displayID);
    if (!mode) return 1.0;
    size_t pixelW = CGDisplayModeGetPixelWidth(mode);
    CGDisplayModeRelease(mode);
    if (pixelW == 0) return 1.0;
    CGFloat scale = (CGFloat)pixelW / logicalW;
    if (scale < 1.0) return 1.0;
    if (scale > 3.0) return 3.0;
    return scale;
}

/// Adaptive sharpest macOS capture resolution (zero letterboxing / aspect distortion):
/// - Strictly preserves the display's native logical aspect ratio (`logicalW / logicalH`)
/// - Never upscales past real physical pixels (`logical * backingScale`)
/// - Targets crisp 1:1 macOS logical pixels (`1pt = 1px`) up to `maxDim` (e.g. 1920px for
///   Gemini/OpenAI/Qwen/Doubao -> 1512x982 on 14" MBP, 1728x1117 on 16" MBP, 1920x1080 on 4K/5K)
/// - When `anthropicCap` is YES (Claude), caps to Anthropic's native ceiling (long edge <= 1568px
///   AND total pixels <= 1.15MP) while keeping the exact native aspect ratio (zero black bars!).
void pickAlignedResolution(
    CGFloat displayW,
    CGFloat displayH,
    CGFloat backingScale,
    NSInteger maxDim,
    BOOL anthropicCap,
    NSInteger *outW,
    NSInteger *outH
) {
    CGFloat w = fmax(1.0, displayW);
    CGFloat h = fmax(1.0, displayH);
    CGFloat scale = fmax(1.0, backingScale);
    CGFloat ratio = w / h;

    CGFloat physW = w * scale;
    CGFloat physH = h * scale;
    CGFloat physLong = fmax(physW, physH);

    // Default baseline: crisp 1:1 macOS logical resolution, capped by `maxDim` and physical pixels
    CGFloat targetLong = fmin(fmax(w, h), fmin((CGFloat)maxDim, physLong));

    if (anthropicCap) {
        // Anthropic Vision native ceiling: long edge <= 1568px and total pixels <= 1.15MP
        targetLong = fmin(targetLong, 1568.0);
        CGFloat areaAtLong = (w >= h)
            ? (targetLong * (targetLong / ratio))
            : (targetLong * (targetLong * ratio));
        const CGFloat kAnthropicMaxPixels = 1150000.0;
        if (areaAtLong > kAnthropicMaxPixels && areaAtLong > 0.0) {
            targetLong = targetLong * sqrt(kAnthropicMaxPixels / areaAtLong);
        }
    }

    NSInteger tw = 0;
    NSInteger th = 0;
    if (w >= h) {
        tw = (NSInteger)llround((double)targetLong);
        th = (NSInteger)llround((double)targetLong / (double)ratio);
    } else {
        th = (NSInteger)llround((double)targetLong);
        tw = (NSInteger)llround((double)targetLong * (double)ratio);
    }
    if (tw < 160) tw = 160;
    if (th < 160) th = 160;
    // Even dimensions for hardware scaler & JPEG encoder alignment (round down to stay within caps)
    tw &= ~((NSInteger)1);
    th &= ~((NSInteger)1);
    if (tw < 160) tw = 160;
    if (th < 160) th = 160;
    *outW = tw;
    *outH = th;
}

NSData *encodeCGImageAsJPEG(CGImageRef cgImage, double quality) {
    if (!cgImage) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data,
        (__bridge CFStringRef)UTTypeJPEG.identifier,
        1,
        NULL
    );
    if (!dest) return nil;
    NSDictionary *props = @{
        (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality),
    };
    CGImageDestinationAddImage(dest, cgImage, (__bridge CFDictionaryRef)props);
    BOOL ok = CGImageDestinationFinalize(dest);
    CFRelease(dest);
    return ok ? data : nil;
}

// Fast 64-bit quantized perceptual fingerprint over a 32x18 grayscale downsample (<0.15ms).
// Quantizing luminance to 5-bit bins (v >> 3) ignores sub-pixel noise while immediately
// detecting real UI changes (text entry, popups, tab switches, scrolls).
uint64_t computeCGImageFrameHash(CGImageRef cgImage) {
    if (!cgImage) return 0;
    enum { kHashW = 32, kHashH = 18 };
    uint8_t pixels[kHashW * kHashH];
    memset(pixels, 0, sizeof(pixels));

    CGColorSpaceRef gray = CGColorSpaceCreateDeviceGray();
    if (!gray) return 0;
    CGContextRef ctx = CGBitmapContextCreate(
        pixels,
        kHashW,
        kHashH,
        8,
        kHashW,
        gray,
        (CGBitmapInfo)kCGImageAlphaNone
    );
    CGColorSpaceRelease(gray);
    if (!ctx) return 0;

    CGContextSetInterpolationQuality(ctx, kCGInterpolationLow);
    CGContextDrawImage(ctx, CGRectMake(0, 0, kHashW, kHashH), cgImage);
    CGContextRelease(ctx);

    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < kHashW * kHashH; i++) {
        uint8_t q = pixels[i] >> 3;
        h ^= (uint64_t)q;
        h *= 1099511628211ULL;
    }
    return h == 0 ? 1 : h;
}

CGPoint currentCursorCGPoint(void) {
    CGEventRef ev = CGEventCreate(NULL);
    if (!ev) return CGPointZero;
    CGPoint pt = CGEventGetLocation(ev);
    CFRelease(ev);
    return pt;
}

BOOL isAlwaysExcludedRecorderBundle(NSString *lowerBid) {
    if (lowerBid.length == 0) return NO;
    // Note: Do NOT force-exclude com.apple.screencaptureui here. macOS itself marks the
    // Cmd+Shift+5 toolbar NSWindowSharingNone, while any shareable sub-menu/options popover
    // should remain visible when the user is controlling the system recording bar.
    return [lowerBid isEqualToString:@"io.github.keycastr"]
        || [lowerBid isEqualToString:@"com.keycastr"];
}

char *halo_active_system_overlays_json(int32_t exclude_pid, int32_t cursor_pid, const char *target_app_hint) {
    (void)exclude_pid;
    (void)cursor_pid;
    (void)target_app_hint;
    @autoreleasepool {
        return copyJsonCString(@{ @"overlays": @[] });
    }
}

