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

static BOOL isRecorderOverlayBundle(NSString *lowerBid) {
    if (lowerBid.length == 0) return NO;
    return [lowerBid isEqualToString:@"com.apple.quicktimeplayerx"]
        || [lowerBid isEqualToString:@"com.obsproject.obs-studio"]
        || [lowerBid hasPrefix:@"pl.maketheweb.cleanshot"]
        || [lowerBid hasPrefix:@"com.cleanshot."]
        || [lowerBid hasPrefix:@"com.timpler.screenstudio"]
        || [lowerBid hasPrefix:@"com.screenstudio"]
        || [lowerBid isEqualToString:@"com.loom.desktop"]
        || [lowerBid isEqualToString:@"com.wulkano.kap"]
        || [lowerBid isEqualToString:@"com.getkap"]
        || [lowerBid hasPrefix:@"com.techsmith.snagit"]
        || [lowerBid hasPrefix:@"com.techsmith.camtasia"]
        || [lowerBid hasPrefix:@"com.telestream.screenflow"]
        || [lowerBid hasPrefix:@"cc.ffitch.shottr"]
        || [lowerBid hasPrefix:@"com.snipaste"]
        || [lowerBid hasPrefix:@"com.tella."]
        || [lowerBid hasPrefix:@"com.focusee"]
        || [lowerBid hasPrefix:@"com.rapidemo"]
        || [lowerBid hasPrefix:@"com.cap.desktop"];
}

static BOOL isMeetingShareOverlayBundle(NSString *lowerBid) {
    if (lowerBid.length == 0) return NO;
    return [lowerBid isEqualToString:@"us.zoom.xos"]
        || [lowerBid isEqualToString:@"com.microsoft.teams2"]
        || [lowerBid isEqualToString:@"com.larksuite.larkapp"]
        || [lowerBid isEqualToString:@"com.electron.lark"]
        || [lowerBid isEqualToString:@"com.tencent.meeting"];
}

BOOL detectRecordingActive(SCShareableContent *content) {
    for (SCWindow *win in content.windows) {
        if (!win.isOnScreen) continue;
        SCRunningApplication *owner = win.owningApplication;
        if (!owner) continue;
        NSString *lowerBid = [(owner.bundleIdentifier ?: @"") lowercaseString];
        NSInteger layer = win.windowLayer;
        if (isAlwaysExcludedRecorderBundle(lowerBid) ||
            (isRecorderOverlayBundle(lowerBid) && layer > 0) ||
            (([lowerBid isEqualToString:@"com.apple.controlcenter"] ||
              [lowerBid isEqualToString:@"com.apple.systemuiserver"]) && layer > 25) ||
            (isMeetingShareOverlayBundle(lowerBid) && layer > 0 &&
             (win.frame.size.height <= 140.0 || win.frame.size.width <= 420.0))) {
            return YES;
        }
    }
    return NO;
}

NSString *classifySckErrorCode(NSError *err, BOOL timedOut) {
    if (timedOut) return @"timeout";
    if (!err) return @"unknown";
    if ([err.domain isEqualToString:SCStreamErrorDomain] && err.code == SCStreamErrorUserDeclined) {
        return @"permission_denied";
    }
    NSString *desc = [(err.localizedDescription ?: @"") lowercaseString];
    if ([desc containsString:@"declined"] || [desc containsString:@"permission"] || [desc containsString:@"denied"]) {
        return @"permission_denied";
    }
    return @"sck_error";
}

// Serializes capture & stream operations (single-flight) and caches SCShareableContent briefly
// to prevent concurrent WindowServer XPC storms during screen recording.
NSLock *haloCaptureLock(void) {
    static NSLock *sLock = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        sLock = [[NSLock alloc] init];
    });
    return sLock;
}

static SCShareableContent *sCachedContent = nil;
static CFAbsoluteTime sCachedContentAt = 0.0;

SCShareableContent *fetchShareableContentCached(
    BOOL forceRefresh,
    NSError **outErr,
    BOOL *outTimedOut
) {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    if (!forceRefresh && sCachedContent && (now - sCachedContentAt) < 0.15) {
        if (outErr) *outErr = nil;
        if (outTimedOut) *outTimedOut = NO;
        return sCachedContent;
    }

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block SCShareableContent *result = nil;
    __block NSError *err = nil;
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                               onScreenWindowsOnly:YES
                                                 completionHandler:^(SCShareableContent *content, NSError *error) {
        result = content;
        err = error;
        dispatch_semaphore_signal(sem);
    }];
    long waitRes = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(6 * NSEC_PER_SEC)));
    BOOL timedOut = (waitRes != 0);
    if (outTimedOut) *outTimedOut = timedOut;
    if (outErr) *outErr = err;

    if (!timedOut && result && result.displays.count > 0) {
        sCachedContent = result;
        sCachedContentAt = CFAbsoluteTimeGetCurrent();
        return result;
    }
    if (timedOut || err) {
        sCachedContent = nil;
        sCachedContentAt = 0.0;
    }
    return nil;
}

SCStreamConfiguration *makeLowOverheadStreamConfig(
    NSInteger targetW,
    NSInteger targetH,
    BOOL showCursor,
    BOOL forContinuousStream
) {
    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = (size_t)targetW;
    cfg.height = (size_t)targetH;
    cfg.sourceRect = CGRectZero;
    cfg.destinationRect = CGRectZero;
    cfg.showsCursor = showCursor;
    cfg.capturesAudio = NO;
    cfg.scalesToFit = YES;
    if (@available(macOS 14.0, *)) {
        cfg.preservesAspectRatio = YES;
        cfg.captureResolution = SCCaptureResolutionBest;
    }
    if ([cfg respondsToSelector:@selector(setIncludeChildWindows:)]) {
        [cfg setValue:@YES forKey:@"includeChildWindows"];
    }
    cfg.pixelFormat = kCVPixelFormatType_32BGRA;
    cfg.colorSpaceName = kCGColorSpaceSRGB;
    if (forContinuousStream) {
        // Damage-driven up to 5 FPS (200ms min interval): static screens emit 0 frames (0% CPU),
        // and video/animations stay ultra-lightweight while clicks/typing land in <=200ms.
        cfg.minimumFrameInterval = CMTimeMake(1, 5);
        cfg.queueDepth = 2;
    }
    return cfg;
}

// Fast 64-bit perceptual fingerprint + compact 16x12 luminance/chroma grid signature
// in a single CVPixelBuffer pass (<0.12ms, zero CGImage allocation, zero JPEG encode).
uint64_t computeBGRAPixelBufferHashAndSig(CVPixelBufferRef pixelBuffer, uint8_t *outSig) {
    if (!pixelBuffer) return 0;
    if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return 0;
    }
    size_t width = CVPixelBufferGetWidth(pixelBuffer);
    size_t height = CVPixelBufferGetHeight(pixelBuffer);
    size_t bpr = CVPixelBufferGetBytesPerRow(pixelBuffer);
    const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(pixelBuffer);
    uint64_t h = 14695981039346656037ULL;
    if (base && width > 0 && height > 0 && bpr >= width * 4) {
        enum { kGridW = 96, kGridH = 54 };
        for (size_t gy = 0; gy < kGridH; gy++) {
            size_t py = ((gy * 2 + 1) * height) / (kGridH * 2);
            if (py >= height) py = height - 1;
            const uint8_t *row = base + py * bpr;
            for (size_t gx = 0; gx < kGridW; gx++) {
                size_t px = ((gx * 2 + 1) * width) / (kGridW * 2);
                if (px >= width) px = width - 1;
                const uint8_t *p = row + px * 4;
                // Quantized 6-bit luminance + 2-bit R-B chroma signature (catches color-only active states!)
                uint32_t lum = ((uint32_t)p[0] * 29u + (uint32_t)p[1] * 150u + (uint32_t)p[2] * 77u) >> 8;
                uint32_t chroma = ((uint32_t)(p[2] >> 6) << 6) | (uint32_t)(lum >> 2);
                h ^= (uint64_t)(chroma & 0xFFu);
                h *= 1099511628211ULL;
            }
        }
        if (outSig) {
            for (size_t sy = 0; sy < (size_t)kHaloSigGridH; sy++) {
                size_t py = ((sy * 2 + 1) * height) / ((size_t)kHaloSigGridH * 2);
                if (py >= height) py = height - 1;
                const uint8_t *row = base + py * bpr;
                for (size_t sx = 0; sx < (size_t)kHaloSigGridW; sx++) {
                    size_t px = ((sx * 2 + 1) * width) / ((size_t)kHaloSigGridW * 2);
                    if (px >= width) px = width - 1;
                    const uint8_t *p = row + px * 4;
                    uint32_t lum = ((uint32_t)p[0] * 29u + (uint32_t)p[1] * 150u + (uint32_t)p[2] * 77u) >> 8;
                    uint32_t chroma = ((uint32_t)(p[2] >> 6) << 6) | (uint32_t)(lum >> 2);
                    outSig[sy * (size_t)kHaloSigGridW + sx] = (uint8_t)(chroma & 0xFFu);
                }
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
    return h == 0 ? 1 : h;
}

double computeSignatureDiffRatio(const uint8_t *a, const uint8_t *b) {
    if (!a || !b) return 0.0;
    int changed = 0;
    for (int i = 0; i < kHaloSigLen; i++) {
        uint8_t va = a[i];
        uint8_t vb = b[i];
        int lumA = (int)(va & 0x3Fu);
        int lumB = (int)(vb & 0x3Fu);
        int chA = (int)((va >> 6) & 0x03u);
        int chB = (int)((vb >> 6) & 0x03u);
        int dLum = lumA - lumB;
        if (dLum < 0) dLum = -dLum;
        if (dLum >= 3 || chA != chB) {
            changed += 1;
        }
    }
    return (double)changed / (double)kHaloSigLen;
}

// High-density local ROI hash over a 144x144px patch centered at display-normalized (normX, normY).
// Samples every 4px (36x36 = 1296 pixels, <0.04ms) so even a 16x16 play/pause icon flip,
// checkbox tick, or blinking text caret triggers instant change detection.
uint64_t computeBGRAPixelBufferRoiHash(
    CVPixelBufferRef pixelBuffer,
    double normX,
    double normY
) {
    if (!pixelBuffer || normX < 0.0 || normY < 0.0) return 0;
    if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return 0;
    }
    size_t width = CVPixelBufferGetWidth(pixelBuffer);
    size_t height = CVPixelBufferGetHeight(pixelBuffer);
    size_t bpr = CVPixelBufferGetBytesPerRow(pixelBuffer);
    const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(pixelBuffer);
    uint64_t h = 14695981039346656037ULL;
    if (base && width > 8 && height > 8 && bpr >= width * 4) {
        double cx = fmax(0.0, fmin(1.0, normX)) * (double)(width - 1);
        double cy = fmax(0.0, fmin(1.0, normY)) * (double)(height - 1);
        NSInteger half = 72;
        NSInteger x0 = (NSInteger)llround(cx) - half;
        NSInteger y0 = (NSInteger)llround(cy) - half;
        NSInteger x1 = (NSInteger)llround(cx) + half;
        NSInteger y1 = (NSInteger)llround(cy) + half;
        if (x0 < 0) x0 = 0;
        if (y0 < 0) y0 = 0;
        if (x1 >= (NSInteger)width) x1 = (NSInteger)width - 1;
        if (y1 >= (NSInteger)height) y1 = (NSInteger)height - 1;
        for (NSInteger py = y0; py <= y1; py += 4) {
            const uint8_t *row = base + (size_t)py * bpr;
            for (NSInteger px = x0; px <= x1; px += 4) {
                const uint8_t *p = row + (size_t)px * 4;
                uint32_t lum = ((uint32_t)p[0] * 29u + (uint32_t)p[1] * 150u + (uint32_t)p[2] * 77u) >> 8;
                uint32_t sig = ((uint32_t)(p[2] >> 6) << 6) | (uint32_t)(lum >> 2);
                h ^= (uint64_t)(sig & 0xFFu);
                h *= 1099511628211ULL;
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
    return h == 0 ? 1 : h;
}

CGImageRef createSRGBCGImageFromBGRAPixelBuffer(CVPixelBufferRef pixelBuffer) {
    if (!pixelBuffer) return NULL;
    if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return NULL;
    }
    size_t width = CVPixelBufferGetWidth(pixelBuffer);
    size_t height = CVPixelBufferGetHeight(pixelBuffer);
    size_t srcBpr = CVPixelBufferGetBytesPerRow(pixelBuffer);
    const uint8_t *srcBase = (const uint8_t *)CVPixelBufferGetBaseAddress(pixelBuffer);
    if (!srcBase || width == 0 || height == 0) {
        CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
        return NULL;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) cs = CGColorSpaceCreateDeviceRGB();
    size_t dstBpr = width * 4;
    CGContextRef ctx = CGBitmapContextCreate(
        NULL,
        width,
        height,
        8,
        dstBpr,
        cs,
        kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst
    );
    CGColorSpaceRelease(cs);

    CGImageRef outImg = NULL;
    if (ctx) {
        uint8_t *dstBase = (uint8_t *)CGBitmapContextGetData(ctx);
        if (dstBase) {
            size_t copyBytes = (srcBpr < dstBpr) ? srcBpr : dstBpr;
            for (size_t row = 0; row < height; row++) {
                memcpy(dstBase + row * dstBpr, srcBase + row * srcBpr, copyBytes);
            }
            outImg = CGBitmapContextCreateImage(ctx);
        }
        CGContextRelease(ctx);
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
    return outImg;
}


void haloInvalidateCachedShareableContent(void) {
    sCachedContentAt = 0.0;
}

void halo_bridge_free_str(char *ptr) {
    if (ptr) free(ptr);
}

