// Minimal in-process macOS Objective-C bridge compiled into `libhalo_macos_bridge.a`.
// Linked statically into `halo-native` (zero subprocess spawn, zero disk extraction):
//   1. AVFoundation microphone TCC status & native permission prompt
//   2. ScreenCaptureKit zero-disk-IO multi-monitor capture with:
//        - Global screen visibility ("what the user sees, Halo sees"): EVERY user, Halo, and
//          system window on screen is captured and visible to Agent (never excludes Halo windows,
//          Control Center, menu bar popovers, Snipaste/Shottr/CleanShot, meeting bars, etc.)
//        - ONLY Halo's own transparent synthetic cursor animation overlay (`halo-cursor` / `__halo_*`)
//          is excluded from Halo's own SCContentFilter (while keeping NSWindowSharingReadOnly for external recorders)
//        - Multi-threaded GCD parallel capture, off-lock parallel JPEG/Base64 encoding, and concurrent overlay probe
//        - Optional lightweight persistent SCStream frame cache + quantized 32x18 frame dedup
//   3. Z-order-aware target app & display bounds query (immune to Halo panel & recorder bar focus)
//   4. Active System Input Method (TIS) & Hanzi-to-Pinyin Conversion (ICU)

#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Carbon/Carbon.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreServices/CoreServices.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#import <QuickLookUI/QuickLookUI.h>
#import <math.h>
#import <os/lock.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>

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

static char *copyJsonCString(NSDictionary *dict) {
    if (!dict) return NULL;
    NSData *json = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    if (!json || json.length == 0) return NULL;
    char *out = (char *)malloc(json.length + 1);
    if (!out) return NULL;
    memcpy(out, json.bytes, json.length);
    out[json.length] = '\0';
    return out;
}

static CGFloat displayBackingScaleFactor(CGDirectDisplayID displayID, CGFloat logicalW) {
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
static void pickAlignedResolution(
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

static NSData *encodeCGImageAsJPEG(CGImageRef cgImage, double quality) {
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
static uint64_t computeCGImageFrameHash(CGImageRef cgImage) {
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

static CGPoint currentCursorCGPoint(void) {
    CGEventRef ev = CGEventCreate(NULL);
    if (!ev) return CGPointZero;
    CGPoint pt = CGEventGetLocation(ev);
    CFRelease(ev);
    return pt;
}

static BOOL isAlwaysExcludedRecorderBundle(NSString *lowerBid) {
    if (lowerBid.length == 0) return NO;
    // Note: Do NOT force-exclude com.apple.screencaptureui here. macOS itself marks the
    // Cmd+Shift+5 toolbar NSWindowSharingNone, while any shareable sub-menu/options popover
    // should remain visible when the user is controlling the system recording bar.
    return [lowerBid isEqualToString:@"io.github.keycastr"]
        || [lowerBid isEqualToString:@"com.keycastr"];
}

static BOOL isInteractiveSystemOverlayBundle(NSString *lowerBid) {
    if (lowerBid.length == 0) return NO;
    return [lowerBid isEqualToString:@"com.apple.screencaptureui"]
        || [lowerBid isEqualToString:@"com.apple.controls.screenshot"]
        || [lowerBid isEqualToString:@"com.apple.screenshot.launcher"]
        || [lowerBid isEqualToString:@"com.apple.spotlight"];
}

static NSArray<NSDictionary *> *collectActiveSystemOverlays(
    pid_t selfPid,
    pid_t cursorPid,
    NSString *targetAppHint
) {
    NSString *hintLower = [(targetAppHint ?: @"") stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].lowercaseString;
    BOOL hasHint = hintLower.length > 0;
    NSRunningApplication *frontApp = [[NSWorkspace sharedWorkspace] frontmostApplication];
    pid_t frontPid = frontApp ? frontApp.processIdentifier : 0;

    CFArrayRef cfList = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly,
        kCGNullWindowID
    );
    NSArray *winList = cfList ? CFBridgingRelease(cfList) : @[];

    NSMutableDictionary<NSNumber *, NSMutableDictionary *> *byPid = [NSMutableDictionary dictionary];
    NSMutableArray<NSNumber *> *orderedPids = [NSMutableArray array];

    for (NSDictionary *info in winList) {
        NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
        if (!pidNum || pidNum.intValue <= 0) continue;
        pid_t pid = (pid_t)pidNum.intValue;
        // Only skip the non-interactive halo-cursor overlay daemon; Halo's own UI windows remain inspectable!
        if (cursorPid > 0 && pid == cursorPid) {
            continue;
        }

        NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
        if (alphaNum && alphaNum.doubleValue < 0.05) continue;

        NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
        CGRect rect = CGRectZero;
        if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
            continue;
        }
        // Skip tiny menu-bar status icons (e.g. 24x24 recording stop icon at top edge) unless explicitly targeted
        NSNumber *layerNum = info[(NSString *)kCGWindowLayer];
        NSInteger layer = layerNum ? layerNum.integerValue : 0;
        if (!hasHint) {
            if (layer <= 0 && !(selfPid > 0 && pid == selfPid && frontPid == selfPid)) continue;
            if (rect.size.width < 40.0 || rect.size.height < 24.0) continue;
            if (rect.origin.y <= 32.0 && rect.size.height <= 30.0 && rect.size.width <= 120.0) continue;
        } else {
            if (rect.size.width < 20.0 || rect.size.height < 16.0) continue;
        }

        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        NSString *bid = app.bundleIdentifier ?: @"";
        NSString *lowerBid = bid.lowercaseString;
        NSString *ownerName = info[(NSString *)kCGWindowOwnerName];
        NSString *appName = app.localizedName ?: ([ownerName isKindOfClass:[NSString class]] ? ownerName : @"");
        NSString *lowerName = appName.lowercaseString;

        if ([lowerName isEqualToString:@"halo-cursor"]) {
            continue;
        }

        BOOL isHaloSelf = (selfPid > 0 && pid == selfPid) || [lowerBid isEqualToString:@"me.evanlong.halo"];
        BOOL matched = NO;
        if (hasHint) {
            matched = [lowerName containsString:hintLower] || [lowerBid containsString:hintLower];
        } else {
            matched = isInteractiveSystemOverlayBundle(lowerBid)
                || [lowerName isEqualToString:@"screencaptureui"]
                || [lowerName isEqualToString:@"screenshotcontrols"]
                || [lowerName isEqualToString:@"screenshot"]
                // When Halo's own UI (HUD / Settings / Board / Update Prompt) is actively focused,
                // surface its AX controls alongside the underlying app so Agent can interact with it directly.
                || (isHaloSelf && frontPid == pid);
        }
        if (!matched) continue;

        NSNumber *sharingNum = info[(NSString *)kCGWindowSharingState];
        BOOL hiddenFromScreenshot = (sharingNum != nil && sharingNum.intValue == kCGWindowSharingNone);

        NSMutableDictionary *entry = byPid[pidNum];
        if (!entry) {
            entry = [@{
                @"appName": appName.length > 0 ? appName : bid,
                @"bundleId": bid,
                @"pid": @(pid),
                @"hiddenFromScreenshot": @(hiddenFromScreenshot),
                @"windowCount": @(1),
            } mutableCopy];
            byPid[pidNum] = entry;
            [orderedPids addObject:pidNum];
        } else {
            NSInteger prevCount = [entry[@"windowCount"] integerValue];
            entry[@"windowCount"] = @(prevCount + 1);
            if (hiddenFromScreenshot) {
                entry[@"hiddenFromScreenshot"] = @YES;
            }
        }
    }

    // Also check runningApplications when explicitly targeting a process (or for screencaptureui
    // whose HUD window may be hosted with non-standard CGWindowList attributes on newer macOS).
    for (NSRunningApplication *app in [[NSWorkspace sharedWorkspace] runningApplications]) {
        pid_t pid = app.processIdentifier;
        if (pid <= 0 || (cursorPid > 0 && pid == cursorPid)) {
            continue;
        }
        NSNumber *pidNum = @(pid);
        if (byPid[pidNum]) continue;

        NSString *bid = app.bundleIdentifier ?: @"";
        NSString *lowerBid = bid.lowercaseString;
        NSString *appName = app.localizedName ?: @"";
        NSString *lowerName = appName.lowercaseString;
        if ([lowerName isEqualToString:@"halo-cursor"]) {
            continue;
        }

        BOOL matched = NO;
        if (hasHint) {
            matched = [lowerName containsString:hintLower] || [lowerBid containsString:hintLower];
        } else if ([lowerBid isEqualToString:@"com.apple.screencaptureui"]) {
            // Only probe screencaptureui when running; AX walk will naturally yield 0 nodes if closed.
            matched = YES;
        }
        if (!matched) continue;

        NSMutableDictionary *entry = [@{
            @"appName": appName.length > 0 ? appName : bid,
            @"bundleId": bid,
            @"pid": @(pid),
            @"hiddenFromScreenshot": @([lowerBid isEqualToString:@"com.apple.screencaptureui"]),
            @"windowCount": @(0),
        } mutableCopy];
        byPid[pidNum] = entry;
        [orderedPids addObject:pidNum];
    }

    NSMutableArray<NSDictionary *> *out = [NSMutableArray arrayWithCapacity:orderedPids.count];
    for (NSNumber *pidNum in orderedPids) {
        [out addObject:byPid[pidNum]];
        if (out.count >= 4) break;
    }
    return out;
}

char *halo_active_system_overlays_json(int32_t exclude_pid, int32_t cursor_pid, const char *target_app_hint) {
    @autoreleasepool {
        NSString *hint = (target_app_hint && target_app_hint[0] != '\0')
            ? [NSString stringWithUTF8String:target_app_hint]
            : nil;
        NSArray<NSDictionary *> *overlays = collectActiveSystemOverlays(
            (pid_t)exclude_pid,
            (pid_t)cursor_pid,
            hint
        );
        return copyJsonCString(@{ @"overlays": overlays });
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

/// Identifies ONLY Halo's synthetic non-interactive cursor & circle-guide overlay windows
/// (`halo-cursor` helper process and `__halo_*` overlay titles). Halo's actual UI windows
/// (main HUD, Settings, Permissions, Trajectories, Board, Update Prompt, QuickLook) return NO
/// so "what the user sees, Halo sees" in both screenshots and live screen sharing!
static BOOL isHaloSyntheticOverlayWindow(
    SCWindow *win,
    pid_t cursorPid
) {
    NSString *title = win.title ?: @"";
    if ([title hasPrefix:@"__halo_"]) {
        return YES;
    }
    SCRunningApplication *owner = win.owningApplication;
    if (!owner) {
        return NO;
    }
    NSString *name = owner.applicationName ?: @"";
    if ((cursorPid > 0 && owner.processID == cursorPid) ||
        [name isEqualToString:@"halo-cursor"]) {
        return YES;
    }
    return NO;
}

static NSMutableArray<SCWindow *> *buildExcludedCaptureWindows(
    SCShareableContent *content,
    pid_t excludePid,
    pid_t cursorPid,
    BOOL *outRecordingActive
) {
    (void)excludePid; // Global visibility: Halo & all visible desktop/system/app windows stay visible.
    NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
    BOOL recordingActive = NO;

    for (SCWindow *win in content.windows) {
        // Exclude ONLY Halo's synthetic transparent pointer/circle animation helper (`halo-cursor`),
        // never any real user, Halo, third-party, or macOS system window!
        if (isHaloSyntheticOverlayWindow(win, cursorPid)) {
            [excluded addObject:win];
            continue;
        }

        // Read-only telemetry: detect active screen recording so `halo-cursor` smoothly adapts cadence,
        // WITHOUT hiding any recorder, Control Center, menu bar, or meeting window from Agent vision.
        if (!recordingActive && win.isOnScreen) {
            SCRunningApplication *owner = win.owningApplication;
            if (owner) {
                NSString *lowerBid = [(owner.bundleIdentifier ?: @"") lowercaseString];
                NSInteger layer = win.windowLayer;
                if (isAlwaysExcludedRecorderBundle(lowerBid) ||
                    (isRecorderOverlayBundle(lowerBid) && layer > 0) ||
                    (([lowerBid isEqualToString:@"com.apple.controlcenter"] ||
                      [lowerBid isEqualToString:@"com.apple.systemuiserver"]) && layer > 25) ||
                    (isMeetingShareOverlayBundle(lowerBid) && layer > 0 &&
                     (win.frame.size.height <= 140.0 || win.frame.size.width <= 420.0))) {
                    recordingActive = YES;
                }
            }
        }
    }

    if (outRecordingActive) {
        *outRecordingActive = recordingActive;
    }
    return excluded;
}

static NSString *classifySckErrorCode(NSError *err, BOOL timedOut) {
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
static NSLock *haloCaptureLock(void) {
    static NSLock *sLock = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        sLock = [[NSLock alloc] init];
    });
    return sLock;
}

static SCShareableContent *sCachedContent = nil;
static CFAbsoluteTime sCachedContentAt = 0.0;

static SCShareableContent *fetchShareableContentCached(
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

static SCStreamConfiguration *makeLowOverheadStreamConfig(
    NSInteger targetW,
    NSInteger targetH,
    BOOL showCursor,
    BOOL forContinuousStream
) {
    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = (size_t)targetW;
    cfg.height = (size_t)targetH;
    cfg.showsCursor = showCursor;
    cfg.capturesAudio = NO;
    cfg.scalesToFit = YES;
    cfg.pixelFormat = kCVPixelFormatType_32BGRA;
    cfg.colorSpaceName = kCGColorSpaceSRGB;
    if (forContinuousStream) {
        // Damage-driven up to 30 FPS (33ms min interval): static screens emit 0 frames (0% CPU),
        // while clicks, typing, menus, and window switches surface within 16-33ms!
        cfg.minimumFrameInterval = CMTimeMake(1, 30);
        cfg.queueDepth = 3;
    }
    return cfg;
}

// Fast 64-bit perceptual fingerprint over a 96x54 grid sampled from a BGRA CVPixelBuffer
// (<0.12ms, zero CGImage allocation) — 9x denser than 32x18 and chroma-aware so small UI buttons,
// toggle switches, play/pause icons, and text carets are reliably detected.
static uint64_t computeBGRAPixelBufferHash(CVPixelBufferRef pixelBuffer) {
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
    }
    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
    return h == 0 ? 1 : h;
}

// High-density local ROI hash over a 144x144px patch centered at display-normalized (normX, normY).
// Samples every 4px (36x36 = 1296 pixels, <0.04ms) so even a 16x16 play/pause icon flip,
// checkbox tick, or blinking text caret triggers instant change detection.
static uint64_t computeBGRAPixelBufferRoiHash(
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

static CGImageRef createSRGBCGImageFromBGRAPixelBuffer(CVPixelBufferRef pixelBuffer) {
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

// Lightweight persistent SCStream frame cache used by Realtime live perception so we avoid
// repeatedly spinning up and tearing down SCScreenshotManager sessions during concurrent recording.
@interface HaloStreamFrameCache : NSObject <SCStreamOutput, SCStreamDelegate> {
    NSCondition *_frameCond;
    CVPixelBufferRef _latestBuffer;
}
@property(nonatomic, strong) SCStream *stream;
@property(nonatomic, strong) dispatch_queue_t sampleQueue;
@property(nonatomic, assign) CGDirectDisplayID displayID;
@property(nonatomic, assign) NSInteger width;
@property(nonatomic, assign) NSInteger height;
@property(nonatomic, assign) BOOL showCursor;
@property(nonatomic, assign) BOOL running;
@property(nonatomic, assign) uint64_t latestSeq;
@property(nonatomic, assign) uint64_t latestHash;
@property(nonatomic, assign) uint64_t lastReadSeq;
@property(nonatomic, assign) CFAbsoluteTime latestFrameAt;
@property(nonatomic, assign) CFAbsoluteTime lastFilterUpdateAt;
@property(nonatomic, assign) pid_t lastFilterFrontPid;
@property(nonatomic, assign) CFAbsoluteTime frontmostChangedAt;
@end

static os_unfair_lock sActionEpochLock = OS_UNFAIR_LOCK_INIT;
static uint64_t sActionStartSeq = 0;
static uint64_t sActionStartHash = 0;
static uint64_t sActionStartRoiHash = 0;
static double sActionRoiNormX = -1.0;
static double sActionRoiNormY = -1.0;
static CFAbsoluteTime sActionStartAt = 0.0;
static CFAbsoluteTime sActionEndAt = 0.0;
static int32_t sActionExpectWindowChange = 0;

@implementation HaloStreamFrameCache

+ (instancetype)shared {
    static HaloStreamFrameCache *sInst = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        sInst = [[HaloStreamFrameCache alloc] init];
    });
    return sInst;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _frameCond = [[NSCondition alloc] init];
        _latestBuffer = NULL;
        _sampleQueue = dispatch_queue_create("me.evanlong.halo.sck.stream", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}

- (void)dealloc {
    [_frameCond lock];
    if (_latestBuffer) {
        CVPixelBufferRelease(_latestBuffer);
        _latestBuffer = NULL;
    }
    [_frameCond unlock];
}

- (void)clearBufferedFrame {
    [_frameCond lock];
    if (_latestBuffer) {
        CVPixelBufferRelease(_latestBuffer);
        _latestBuffer = NULL;
    }
    _latestSeq = 0;
    _latestHash = 0;
    _lastReadSeq = 0;
    _latestFrameAt = 0.0;
    [_frameCond broadcast];
    [_frameCond unlock];
}

- (void)snapshotSeq:(uint64_t *)outSeq
               hash:(uint64_t *)outHash
           roiNormX:(double)normX
           roiNormY:(double)normY
            roiHash:(uint64_t *)outRoiHash {
    [_frameCond lock];
    if (outSeq) *outSeq = _latestSeq;
    if (outHash) *outHash = _latestHash;
    CVPixelBufferRef retained = (_latestBuffer && normX >= 0.0 && normY >= 0.0)
        ? CVPixelBufferRetain(_latestBuffer)
        : NULL;
    [_frameCond unlock];
    if (outRoiHash) {
        *outRoiHash = retained ? computeBGRAPixelBufferRoiHash(retained, normX, normY) : 0;
    }
    if (retained) {
        CVPixelBufferRelease(retained);
    }
}

- (CGRect)currentDisplayBounds {
    if (self.displayID == 0) return CGRectZero;
    return CGDisplayBounds(self.displayID);
}

- (void)stopStream {
    SCStream *old = self.stream;
    self.stream = nil;
    self.running = NO;
    self.displayID = 0;
    [self clearBufferedFrame];
    if (old) {
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        [old stopCaptureWithCompletionHandler:^(NSError *error) {
            (void)error;
            dispatch_semaphore_signal(sem);
        }];
        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1500 * NSEC_PER_MSEC)));
    }
}

- (BOOL)ensureRunningForDisplay:(SCDisplay *)display
                         filter:(SCContentFilter *)filter
                          width:(NSInteger)targetW
                         height:(NSInteger)targetH
                     showCursor:(BOOL)showCursor
                          error:(NSError **)outErr {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    NSRunningApplication *frontApp = [[NSWorkspace sharedWorkspace] frontmostApplication];
    pid_t frontPid = frontApp ? frontApp.processIdentifier : 0;
    if (self.running && self.stream &&
        self.displayID == display.displayID &&
        self.width == targetW &&
        self.height == targetH &&
        self.showCursor == showCursor) {
        BOOL frontChanged = (frontPid > 0 && self.lastFilterFrontPid > 0 && frontPid != self.lastFilterFrontPid);
        if (frontChanged) {
            self.frontmostChangedAt = now;
            self.lastFilterFrontPid = frontPid;
        } else if (frontPid > 0 && self.lastFilterFrontPid == 0) {
            self.lastFilterFrontPid = frontPid;
        }
        // Refresh excluded windows filter immediately on app switch or every ~1.2s without restarting stream
        if (frontChanged || (now - self.lastFilterUpdateAt) >= 1.2) {
            self.lastFilterUpdateAt = now;
            [self.stream updateContentFilter:filter completionHandler:^(NSError *error) {
                (void)error;
            }];
        }
        return YES;
    }

    [self stopStream];

    SCStreamConfiguration *cfg = makeLowOverheadStreamConfig(targetW, targetH, showCursor, YES);
    SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:self];
    NSError *addErr = nil;
    BOOL added = [stream addStreamOutput:self
                                    type:SCStreamOutputTypeScreen
                      sampleHandlerQueue:self.sampleQueue
                                   error:&addErr];
    if (!added) {
        if (outErr) *outErr = addErr;
        return NO;
    }

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSError *startErr = nil;
    [stream startCaptureWithCompletionHandler:^(NSError *error) {
        startErr = error;
        dispatch_semaphore_signal(sem);
    }];
    long waitRes = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));
    if (waitRes != 0 || startErr) {
        if (outErr) *outErr = startErr;
        [stream stopCaptureWithCompletionHandler:^(NSError *e) { (void)e; }];
        return NO;
    }

    self.stream = stream;
    self.displayID = display.displayID;
    self.width = targetW;
    self.height = targetH;
    self.showCursor = showCursor;
    self.running = YES;
    self.lastFilterUpdateAt = now;
    self.lastFilterFrontPid = frontPid;
    self.frontmostChangedAt = 0.0;

    // Wait briefly (<= 180ms) for the initial SCStream frame so live calls immediately get a
    // real-time stream frame instead of falling back to a one-shot screenshot on startup/display switch.
    CFAbsoluteTime firstFrameDeadline = CFAbsoluteTimeGetCurrent() + 0.18;
    [_frameCond lock];
    while (self.running && _latestBuffer == NULL) {
        CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
        if (cur >= firstFrameDeadline) break;
        [_frameCond waitUntilDate:[NSDate dateWithTimeIntervalSinceReferenceDate:firstFrameDeadline]];
    }
    [_frameCond unlock];
    return YES;
}

- (CGImageRef)copyLatestImageWithSeq:(uint64_t *)outSeq
                    outFrameAgeMs:(int64_t *)outFrameAgeMs
                   unchangedSinceSeq:(uint64_t)expectedSeq
                       maxFrameAgeMs:(int32_t)maxFrameAgeMs
                     outWasUnchanged:(BOOL *)outWasUnchanged {
    [_frameCond lock];
    // If the frontmost app just changed and no SCStream damage frame has landed yet, wait briefly
    // (<= 120ms) for the live damage frame before falling back to a fresh one-shot capture.
    if (self.running && self.frontmostChangedAt > 0.0 && _latestFrameAt < self.frontmostChangedAt) {
        CFAbsoluteTime waitDeadline = CFAbsoluteTimeGetCurrent() + 0.12;
        while (self.running && _latestFrameAt < self.frontmostChangedAt) {
            CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
            if (cur >= waitDeadline) break;
            [_frameCond waitUntilDate:[NSDate dateWithTimeIntervalSinceReferenceDate:waitDeadline]];
        }
    }

    uint64_t seq = _latestSeq;
    CFAbsoluteTime frameAt = _latestFrameAt;
    int64_t ageMs = frameAt > 0.0
        ? (int64_t)llround(fmax(0.0, (CFAbsoluteTimeGetCurrent() - frameAt) * 1000.0))
        : -1;
    BOOL staleByAppSwitch = (self.frontmostChangedAt > 0.0 && frameAt < self.frontmostChangedAt);
    BOOL staleByAge = (maxFrameAgeMs > 0 && (ageMs < 0 || ageMs > (int64_t)maxFrameAgeMs));

    if (_latestBuffer == NULL || staleByAppSwitch || staleByAge) {
        [_frameCond unlock];
        if (outSeq) *outSeq = seq;
        if (outFrameAgeMs) *outFrameAgeMs = ageMs;
        if (outWasUnchanged) *outWasUnchanged = NO;
        return NULL;
    }

    if (expectedSeq > 0 && seq > 0 && seq == expectedSeq) {
        [_frameCond unlock];
        if (outSeq) *outSeq = seq;
        if (outFrameAgeMs) *outFrameAgeMs = ageMs;
        if (outWasUnchanged) *outWasUnchanged = YES;
        return NULL;
    }
    CVPixelBufferRef retained = CVPixelBufferRetain(_latestBuffer);
    [_frameCond unlock];

    if (outSeq) *outSeq = seq;
    if (outFrameAgeMs) *outFrameAgeMs = ageMs;
    if (outWasUnchanged) *outWasUnchanged = NO;
    if (!retained) return NULL;

    CGImageRef img = createSRGBCGImageFromBGRAPixelBuffer(retained);
    CVPixelBufferRelease(retained);
    return img;
}

// Event-driven post-action freshness barrier with short animation-settle window and ZERO silent
// fallback to discrete SCScreenshotManager snapshots when SCStream is healthy:
//   1) Wakes on the first post-action damage frame whose full-frame OR local-ROI hash changed.
//   2) Allows a brief ~70ms settle window for UI animations/popovers to finish painting.
//   3) If no visual change occurred within budget while SCStream is running & has a buffered frame,
//      returns the live SCStream frame directly with `outScreenChanged = NO` (`scstream_unchanged`)
//      so callers know explicitly that the screen did not change without wasting a one-shot screenshot!
- (CGImageRef)copyFreshImageAfterActionWithBudgetMs:(int32_t)budgetMs
                                             outSeq:(uint64_t *)outSeq
                                   outScreenChanged:(BOOL *)outScreenChanged
                                      outRoiChanged:(BOOL *)outRoiChanged
                                      outFrameAgeMs:(int64_t *)outFrameAgeMs {
    os_unfair_lock_lock(&sActionEpochLock);
    uint64_t startSeq = sActionStartSeq;
    uint64_t startHash = sActionStartHash;
    uint64_t startRoiHash = sActionStartRoiHash;
    double roiNormX = sActionRoiNormX;
    double roiNormY = sActionRoiNormY;
    CFAbsoluteTime startAt = sActionStartAt;
    CFAbsoluteTime endAt = sActionEndAt;
    int32_t expectWin = sActionExpectWindowChange;
    os_unfair_lock_unlock(&sActionEpochLock);

    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    if (startAt <= 0.0 || (now - startAt) > 10.0) {
        startAt = now - 0.01;
    }
    if (endAt < startAt) {
        endAt = now;
    }
    // Always evaluate frames produced AFTER `startAt` (not `endAt`): fast clicks and multi-char
    // typing often trigger WindowServer repaints BEFORE `GuiActionEpochGuard` drops at `endAt`,
    // and comparing against `startSeq` + `startHash` / `startRoiHash` guarantees every real change
    // is caught immediately instead of timing out with a false `scstream_unchanged`.
    CFAbsoluteTime minFrameAt = startAt - 0.005;
    double budgetSec = (double)(budgetMs > 40 ? (budgetMs < 1500 ? budgetMs : 1500) : 280) / 1000.0;
    CFAbsoluteTime deadline = now + budgetSec;
    const double settleQuietSec = (expectWin != 0) ? 0.12 : 0.08;

    CVPixelBufferRef retained = NULL;
    uint64_t pickedSeq = 0;
    CFAbsoluteTime pickedFrameAt = 0.0;
    BOOL detectedChange = NO;
    BOOL detectedRoiChange = NO;
    CFAbsoluteTime firstChangeAt = 0.0;
    uint64_t lastCheckedSeq = 0;

    [_frameCond lock];
    while (self.running) {
        BOOL hasNewerSeq = (_latestBuffer != NULL && _latestSeq > startSeq && _latestFrameAt >= minFrameAt);
        if (hasNewerSeq && _latestSeq != lastCheckedSeq) {
            lastCheckedSeq = _latestSeq;
            BOOL fullChanged = (startHash != 0 && _latestHash != 0 && _latestHash != startHash);
            BOOL roiChangedNow = NO;
            if (!fullChanged && startRoiHash != 0 && roiNormX >= 0.0 && roiNormY >= 0.0) {
                CVPixelBufferRef probe = CVPixelBufferRetain(_latestBuffer);
                [_frameCond unlock];
                uint64_t curRoi = computeBGRAPixelBufferRoiHash(probe, roiNormX, roiNormY);
                CVPixelBufferRelease(probe);
                [_frameCond lock];
                roiChangedNow = (curRoi != 0 && curRoi != startRoiHash);
            } else if (fullChanged && startRoiHash != 0 && roiNormX >= 0.0 && roiNormY >= 0.0) {
                CVPixelBufferRef probe = CVPixelBufferRetain(_latestBuffer);
                [_frameCond unlock];
                uint64_t curRoi = computeBGRAPixelBufferRoiHash(probe, roiNormX, roiNormY);
                CVPixelBufferRelease(probe);
                [_frameCond lock];
                roiChangedNow = (curRoi != 0 && curRoi != startRoiHash);
            }
            if (fullChanged || roiChangedNow || (startHash == 0 && _latestFrameAt >= endAt)) {
                detectedChange = YES;
                if (roiChangedNow) detectedRoiChange = YES;
                if (firstChangeAt <= 0.0) {
                    firstChangeAt = CFAbsoluteTimeGetCurrent();
                }
            }
        }

        CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
        if (detectedChange && _latestBuffer != NULL) {
            // Let rapid multi-frame animations/menus settle briefly (<= 80ms quiet or max +160ms)
            CFAbsoluteTime quietElapsed = cur - _latestFrameAt;
            CFAbsoluteTime sinceFirstChange = cur - firstChangeAt;
            CFAbsoluteTime maxSettleSec = (expectWin != 0) ? 0.30 : 0.16;
            if (quietElapsed >= settleQuietSec || sinceFirstChange >= maxSettleSec || cur >= deadline) {
                retained = CVPixelBufferRetain(_latestBuffer);
                pickedSeq = _latestSeq;
                pickedFrameAt = _latestFrameAt;
                break;
            }
            CFAbsoluteTime wakeAt = fmin(deadline, fmin(_latestFrameAt + settleQuietSec, firstChangeAt + maxSettleSec));
            NSDate *waitUntil = [NSDate dateWithTimeIntervalSinceReferenceDate:wakeAt];
            [_frameCond waitUntilDate:waitUntil];
            continue;
        }

        if (cur >= deadline) {
            // Budget expired with no damage frame: stay on SCStream directly if a valid buffer exists!
            if (_latestBuffer != NULL) {
                retained = CVPixelBufferRetain(_latestBuffer);
                pickedSeq = _latestSeq;
                pickedFrameAt = _latestFrameAt;
            }
            break;
        }
        NSDate *waitUntil = [NSDate dateWithTimeIntervalSinceReferenceDate:deadline];
        [_frameCond waitUntilDate:waitUntil];
    }
    [_frameCond unlock];

    if (outSeq) *outSeq = pickedSeq;
    if (outScreenChanged) *outScreenChanged = detectedChange;
    if (outRoiChanged) *outRoiChanged = detectedRoiChange;
    if (outFrameAgeMs) {
        *outFrameAgeMs = pickedFrameAt > 0.0
            ? (int64_t)llround(fmax(0.0, (CFAbsoluteTimeGetCurrent() - pickedFrameAt) * 1000.0))
            : -1;
    }
    if (!retained) return NULL;

    CGImageRef img = createSRGBCGImageFromBGRAPixelBuffer(retained);
    CVPixelBufferRelease(retained);
    return img;
}

- (CGImageRef)copyFreshImageSinceHash:(uint64_t)prevHash
                         waitBudgetMs:(int32_t)budgetMs
                              outHash:(uint64_t *)outHash
                           outChanged:(BOOL *)outChanged {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    double waitSec = (double)(budgetMs > 20 ? (budgetMs < 800 ? budgetMs : 800) : 140) / 1000.0;
    CFAbsoluteTime deadline = now + waitSec;

    [_frameCond lock];
    if (self.running && prevHash != 0) {
        while (self.running && (_latestBuffer == NULL || _latestHash == prevHash)) {
            CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
            if (cur >= deadline) break;
            [_frameCond waitUntilDate:[NSDate dateWithTimeIntervalSinceReferenceDate:deadline]];
        }
    } else if (self.running && _latestBuffer == NULL) {
        while (self.running && _latestBuffer == NULL) {
            CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
            if (cur >= deadline) break;
            [_frameCond waitUntilDate:[NSDate dateWithTimeIntervalSinceReferenceDate:deadline]];
        }
    }
    uint64_t curHash = _latestHash;
    CVPixelBufferRef retained = _latestBuffer ? CVPixelBufferRetain(_latestBuffer) : NULL;
    [_frameCond unlock];

    if (outHash) *outHash = curHash;
    if (outChanged) *outChanged = (retained != NULL) && (prevHash == 0 || curHash != prevHash);
    if (!retained) return NULL;

    CGImageRef img = createSRGBCGImageFromBGRAPixelBuffer(retained);
    CVPixelBufferRelease(retained);
    return img;
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
    (void)stream;
    if (type != SCStreamOutputTypeScreen || !sampleBuffer || !CMSampleBufferIsValid(sampleBuffer)) {
        return;
    }
    CFArrayRef attachmentsArray = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (attachmentsArray && CFArrayGetCount(attachmentsArray) > 0) {
        CFDictionaryRef attachments = CFArrayGetValueAtIndex(attachmentsArray, 0);
        CFTypeRef statusVal = CFDictionaryGetValue(attachments, (__bridge const void *)SCStreamFrameInfoStatus);
        if (statusVal) {
            NSInteger status = [(__bridge NSNumber *)statusVal integerValue];
            if (status != SCFrameStatusComplete) {
                return;
            }
        }
    }

    CVPixelBufferRef pix = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (!pix) return;
    CVPixelBufferRetain(pix);
    uint64_t frameHash = computeBGRAPixelBufferHash(pix);

    [_frameCond lock];
    if (_latestBuffer) {
        CVPixelBufferRelease(_latestBuffer);
    }
    _latestBuffer = pix;
    _latestSeq += 1;
    _latestHash = frameHash;
    _latestFrameAt = CFAbsoluteTimeGetCurrent();
    [_frameCond broadcast];
    [_frameCond unlock];
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    (void)error;
    [_frameCond lock];
    self.running = NO;
    [_frameCond broadcast];
    [_frameCond unlock];
}

@end

void halo_capture_mark_action_start(int32_t expect_window_change) {
    @autoreleasepool {
        uint64_t seq = 0;
        uint64_t hash = 0;
        uint64_t roiHash = 0;
        [[HaloStreamFrameCache shared] snapshotSeq:&seq hash:&hash roiNormX:-1.0 roiNormY:-1.0 roiHash:&roiHash];
        CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
        os_unfair_lock_lock(&sActionEpochLock);
        sActionStartSeq = seq;
        sActionStartHash = hash;
        sActionStartRoiHash = 0;
        sActionRoiNormX = -1.0;
        sActionRoiNormY = -1.0;
        sActionStartAt = now;
        sActionEndAt = 0.0;
        sActionExpectWindowChange = expect_window_change;
        os_unfair_lock_unlock(&sActionEpochLock);
    }
}

void halo_capture_mark_action_start_at(int32_t expect_window_change, double target_x, double target_y) {
    @autoreleasepool {
        HaloStreamFrameCache *cache = [HaloStreamFrameCache shared];
        CGRect bounds = [cache currentDisplayBounds];
        double normX = -1.0;
        double normY = -1.0;
        if (bounds.size.width > 1.0 && bounds.size.height > 1.0 &&
            isfinite(target_x) && isfinite(target_y)) {
            double rx = (target_x - bounds.origin.x) / bounds.size.width;
            double ry = (target_y - bounds.origin.y) / bounds.size.height;
            if (rx >= -0.05 && rx <= 1.05 && ry >= -0.05 && ry <= 1.05) {
                normX = fmax(0.0, fmin(1.0, rx));
                normY = fmax(0.0, fmin(1.0, ry));
            }
        }
        uint64_t seq = 0;
        uint64_t hash = 0;
        uint64_t roiHash = 0;
        [cache snapshotSeq:&seq hash:&hash roiNormX:normX roiNormY:normY roiHash:&roiHash];
        CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
        os_unfair_lock_lock(&sActionEpochLock);
        sActionStartSeq = seq;
        sActionStartHash = hash;
        sActionStartRoiHash = roiHash;
        sActionRoiNormX = normX;
        sActionRoiNormY = normY;
        sActionStartAt = now;
        sActionEndAt = 0.0;
        sActionExpectWindowChange = expect_window_change;
        os_unfair_lock_unlock(&sActionEpochLock);
    }
}

void halo_capture_reset_action_epoch(void) {
    os_unfair_lock_lock(&sActionEpochLock);
    sActionStartSeq = 0;
    sActionStartHash = 0;
    sActionStartRoiHash = 0;
    sActionRoiNormX = -1.0;
    sActionRoiNormY = -1.0;
    sActionStartAt = 0.0;
    sActionEndAt = 0.0;
    sActionExpectWindowChange = 0;
    os_unfair_lock_unlock(&sActionEpochLock);
}

void halo_capture_mark_action_end(void) {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    os_unfair_lock_lock(&sActionEpochLock);
    sActionEndAt = now;
    int32_t expectWin = sActionExpectWindowChange;
    os_unfair_lock_unlock(&sActionEpochLock);
    if (expectWin != 0) {
        sCachedContentAt = 0.0;
    }
}

static CGImageRef captureOneShotImage(
    SCContentFilter *filter,
    NSInteger targetW,
    NSInteger targetH,
    BOOL showCursor,
    NSError **outErr,
    BOOL *outTimedOut
) {
    SCStreamConfiguration *cfg = makeLowOverheadStreamConfig(targetW, targetH, showCursor, NO);
    dispatch_semaphore_t capSem = dispatch_semaphore_create(0);
    __block CGImageRef capturedImg = NULL;
    __block NSError *capErr = nil;
    [SCScreenshotManager captureImageWithFilter:filter
                                  configuration:cfg
                              completionHandler:^(CGImageRef sampleImage, NSError *error) {
        if (sampleImage) {
            capturedImg = CGImageRetain(sampleImage);
        }
        capErr = error;
        dispatch_semaphore_signal(capSem);
    }];
    long waitRes = dispatch_semaphore_wait(capSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(6 * NSEC_PER_SEC)));
    BOOL timedOut = (waitRes != 0);
    if (outTimedOut) *outTimedOut = timedOut;
    if (outErr) *outErr = capErr;
    if (timedOut) {
        if (capturedImg) {
            CGImageRelease(capturedImg);
            capturedImg = NULL;
        }
        return NULL;
    }
    return capturedImg;
}

void halo_capture_stream_stop(void) {
    @autoreleasepool {
        NSLock *lock = haloCaptureLock();
        [lock lock];
        [[HaloStreamFrameCache shared] stopStream];
        [lock unlock];
    }
}

void *halo_stream_grab_fresh_cgimage(
    uint64_t prev_hash,
    int32_t wait_budget_ms,
    uint64_t *out_hash,
    int32_t *out_changed
) {
    @autoreleasepool {
        uint64_t h = 0;
        BOOL changed = NO;
        CGImageRef img = [[HaloStreamFrameCache shared] copyFreshImageSinceHash:prev_hash
                                                                   waitBudgetMs:wait_budget_ms
                                                                        outHash:&h
                                                                     outChanged:&changed];
        if (out_hash) *out_hash = h;
        if (out_changed) *out_changed = changed ? 1 : 0;
        return (void *)img;
    }
}

void halo_release_cgimage(void *img) {
    if (img) {
        CGImageRelease((CGImageRef)img);
    }
}

char *halo_compose_contact_sheet_json(
    const void *const *images,
    const char *const *labels,
    int32_t count,
    int32_t tile_w,
    double quality
) {
    @autoreleasepool {
        if (!images || count <= 0) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"No images provided" });
        }
        int32_t n = count > 9 ? 9 : count;
        CGImageRef first = NULL;
        for (int32_t i = 0; i < n; i++) {
            if (images[i]) {
                first = (CGImageRef)images[i];
                break;
            }
        }
        if (!first) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"All sampled images were null" });
        }

        double srcW = (double)CGImageGetWidth(first);
        double srcH = (double)CGImageGetHeight(first);
        if (srcW <= 0.0 || srcH <= 0.0) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"Invalid source image dimensions" });
        }

        int32_t cols = (n <= 3) ? n : ((n <= 4) ? 2 : 3);
        int32_t rows = (n + cols - 1) / cols;
        int32_t tw = tile_w > 160 ? (tile_w < 720 ? tile_w : 720) : 480;
        int32_t th = (int32_t)llround((double)tw * (srcH / srcW));
        if (th < 120) th = 120;
        const int32_t gap = 4;
        int32_t sheetW = cols * tw + (cols - 1) * gap;
        int32_t sheetH = rows * th + (rows - 1) * gap;

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (!cs) cs = CGColorSpaceCreateDeviceRGB();
        CGContextRef ctx = CGBitmapContextCreate(
            NULL,
            (size_t)sheetW,
            (size_t)sheetH,
            8,
            (size_t)sheetW * 4,
            cs,
            kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst
        );
        CGColorSpaceRelease(cs);
        if (!ctx) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"Failed to allocate contact sheet canvas" });
        }

        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextSetRGBFillColor(ctx, 0.08, 0.085, 0.10, 1.0);
        CGContextFillRect(ctx, CGRectMake(0, 0, sheetW, sheetH));

        NSGraphicsContext *nsCtx = [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO];
        NSGraphicsContext *prevCtx = [NSGraphicsContext currentContext];
        [NSGraphicsContext setCurrentContext:nsCtx];

        NSDictionary *labelAttrs = @{
            NSFontAttributeName: [NSFont monospacedSystemFontOfSize:13.0 weight:NSFontWeightBold],
            NSForegroundColorAttributeName: [NSColor whiteColor],
        };

        for (int32_t i = 0; i < n; i++) {
            CGImageRef img = (CGImageRef)images[i];
            if (!img) continue;
            int32_t col = i % cols;
            int32_t row = i / cols;
            // CoreGraphics origin is bottom-left; row 0 is at the top of the contact sheet
            CGFloat x = (CGFloat)(col * (tw + gap));
            CGFloat y = (CGFloat)((rows - 1 - row) * (th + gap));
            CGRect tileRect = CGRectMake(x, y, (CGFloat)tw, (CGFloat)th);
            CGContextDrawImage(ctx, tileRect, img);

            if (labels && labels[i] && labels[i][0] != '\0') {
                NSString *tag = [NSString stringWithUTF8String:labels[i]];
                if (tag.length > 0) {
                    NSSize sz = [tag sizeWithAttributes:labelAttrs];
                    CGFloat padX = 8.0;
                    CGFloat pillW = fmin(sz.width + padX * 2.0, (CGFloat)tw - 14.0);
                    CGFloat pillH = 22.0;
                    CGFloat px = x + 7.0;
                    CGFloat py = y + (CGFloat)th - pillH - 7.0;
                    CGRect pillRect = CGRectMake(px, py, pillW, pillH);
                    CGPathRef pillPath = CGPathCreateWithRoundedRect(pillRect, 6.0, 6.0, NULL);
                    CGContextSaveGState(ctx);
                    CGContextAddPath(ctx, pillPath);
                    CGContextSetRGBFillColor(ctx, 0.05, 0.05, 0.07, 0.86);
                    CGContextFillPath(ctx);
                    CGContextAddPath(ctx, pillPath);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.42, 0.22, 0.85);
                    CGContextSetLineWidth(ctx, 1.0);
                    CGContextStrokePath(ctx);
                    CGContextRestoreGState(ctx);
                    CGPathRelease(pillPath);

                    [tag drawInRect:NSMakeRect(px + padX, py + 2.5, pillW - padX * 2.0, pillH - 3.0)
                     withAttributes:labelAttrs];
                }
            }
        }

        [NSGraphicsContext setCurrentContext:prevCtx];
        CGImageRef sheetImg = CGBitmapContextCreateImage(ctx);
        CGContextRelease(ctx);
        if (!sheetImg) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"Failed to snapshot contact sheet" });
        }

        double q = (quality >= 0.35 && quality <= 0.95) ? quality : 0.78;
        NSData *jpegData = encodeCGImageAsJPEG(sheetImg, q);
        CGImageRelease(sheetImg);
        if (!jpegData || jpegData.length == 0) {
            return copyJsonCString(@{ @"ok": @NO, @"error": @"Failed to JPEG-encode contact sheet" });
        }

        return copyJsonCString(@{
            @"ok": @YES,
            @"base64": [jpegData base64EncodedStringWithOptions:0],
            @"mimeType": @"image/jpeg",
            @"width": @(sheetW),
            @"height": @(sheetH),
            @"cols": @(cols),
            @"rows": @(rows),
        });
    }
}

// Picks the display focus point for single-screen live screen share: prefers the center of
// the frontmost non-Halo target app's topmost normal window (so multi-monitor users don't get
// stuck viewing Monitor 1 just because their resting physical cursor is on Monitor 1).
static CGPoint preferredLiveFocusPoint(pid_t excludePid, pid_t cursorPid, CGPoint fallbackCursor) {
    NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
    CFArrayRef cfList = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID
    );
    NSArray *winList = cfList ? CFBridgingRelease(cfList) : @[];
    pid_t preferredPid = 0;
    if (front) {
        pid_t fpid = front.processIdentifier;
        NSString *fbid = [(front.bundleIdentifier ?: @"") lowercaseString];
        NSString *fname = [(front.localizedName ?: @"") lowercaseString];
        BOOL skipFront = (excludePid > 0 && fpid == excludePid) ||
            (cursorPid > 0 && fpid == cursorPid) ||
            [fbid isEqualToString:@"me.evanlong.halo"] ||
            [fname isEqualToString:@"halo-cursor"];
        if (!skipFront) {
            preferredPid = fpid;
        }
    }
    for (NSDictionary *info in winList) {
        NSNumber *layerNum = info[(NSString *)kCGWindowLayer];
        if (layerNum && layerNum.intValue != 0) continue;
        NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
        if (alphaNum && alphaNum.doubleValue < 0.05) continue;
        NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
        if (!pidNum || pidNum.intValue <= 0) continue;
        pid_t pid = (pid_t)pidNum.intValue;
        if (preferredPid > 0 && pid != preferredPid) continue;
        if ((excludePid > 0 && pid == excludePid) || (cursorPid > 0 && pid == cursorPid)) continue;
        NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
        CGRect rect = CGRectZero;
        if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
            continue;
        }
        if (rect.size.width < 120.0 || rect.size.height < 80.0) continue;
        return CGPointMake(CGRectGetMidX(rect), CGRectGetMidY(rect));
    }
    return fallbackCursor;
}

char *halo_capture_screens_json(
    int32_t max_width,
    double quality,
    int32_t cursor_only,
    int32_t aspect_align,
    int32_t show_cursor,
    int32_t exclude_pid,
    int32_t cursor_pid,
    int32_t use_stream_cache,
    uint64_t prev_frame_hash,
    int32_t skip_if_unchanged,
    int32_t require_fresh_after_action,
    int32_t fresh_wait_budget_ms,
    int32_t max_frame_age_ms,
    int32_t compose_multi_display
) {
    @autoreleasepool {
        halo_ensure_windows_shareable();
        CFAbsoluteTime tStart = CFAbsoluteTimeGetCurrent();
        NSInteger maxW = max_width;
        if (maxW < 320) maxW = 320;
        if (maxW > 2560) maxW = 2560;
        double q = quality;
        if (q < 0.25) q = 0.25;
        if (q > 0.95) q = 0.95;

        NSLock *lock = haloCaptureLock();
        [lock lock];
        BOOL lockHeld = YES;
        @try {
            NSError *contentErr = nil;
            BOOL contentTimedOut = NO;
            BOOL forceRefreshContent = NO;
            if (require_fresh_after_action != 0) {
                os_unfair_lock_lock(&sActionEpochLock);
                forceRefreshContent = (sActionExpectWindowChange != 0);
                os_unfair_lock_unlock(&sActionEpochLock);
            }
            SCShareableContent *content = fetchShareableContentCached(forceRefreshContent, &contentErr, &contentTimedOut);
            if (!content || content.displays.count == 0) {
                double elapsedMs = (CFAbsoluteTimeGetCurrent() - tStart) * 1000.0;
                return copyJsonCString(@{
                    @"ok": @NO,
                    @"errorCode": classifySckErrorCode(contentErr, contentTimedOut),
                    @"error": contentTimedOut
                        ? @"SCShareableContent timed out"
                        : (contentErr ? (contentErr.localizedDescription ?: @"No shareable displays") : @"No shareable displays"),
                    @"captureMs": @((NSInteger)llround(elapsedMs)),
                });
            }

            BOOL recordingActive = NO;
            NSMutableArray<SCWindow *> *excluded = buildExcludedCaptureWindows(
                content,
                (pid_t)exclude_pid,
                (pid_t)cursor_pid,
                &recordingActive
            );
            CGPoint cursorCg = currentCursorCGPoint();
            CGPoint focusPt = (cursor_only && content.displays.count > 1)
                ? preferredLiveFocusPoint((pid_t)exclude_pid, (pid_t)cursor_pid, cursorCg)
                : cursorCg;

            // Thread-safe CoreGraphics display bounds (top-left origin, logical points)
            NSArray<SCDisplay *> *sortedDisplays = [content.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
                CGRect ra = CGDisplayBounds(a.displayID);
                CGRect rb = CGDisplayBounds(b.displayID);
                BOOL aHas = CGRectContainsPoint(ra, focusPt);
                BOOL bHas = CGRectContainsPoint(rb, focusPt);
                if (aHas != bHas) return aHas ? NSOrderedAscending : NSOrderedDescending;
                return NSOrderedSame;
            }];

            NSUInteger totalDisplays = sortedDisplays.count;
            BOOL wantMultiCompose = (compose_multi_display != 0 && totalDisplays > 1);
            if (cursor_only && !wantMultiCompose && totalDisplays > 1) {
                sortedDisplays = @[sortedDisplays.firstObject];
            }

            NSUInteger screenCount = sortedDisplays.count;
            CGImageRef *rawImages = (CGImageRef *)calloc(screenCount, sizeof(CGImageRef));
            CGRect *screenBounds = (CGRect *)calloc(screenCount, sizeof(CGRect));
            BOOL *cursorFlags = (BOOL *)calloc(screenCount, sizeof(BOOL));
            __block NSError *lastCapErr = nil;
            __block BOOL lastCapTimedOut = NO;
            uint64_t primaryFrameHash = 0;
            BOOL earlyUnchanged = NO;
            uint64_t earlyUnchangedHash = prev_frame_hash;
            NSString *frameSource = @"oneshot";
            BOOL screenChangedFlag = YES;
            BOOL roiChangedFlag = NO;
            int64_t frameAgeMs = 0;

            if (!rawImages || !screenBounds || !cursorFlags) {
                free(rawImages);
                free(screenBounds);
                free(cursorFlags);
                return copyJsonCString(@{
                    @"ok": @NO,
                    @"errorCode": @"oom",
                    @"error": @"Out of memory preparing display capture buffers",
                });
            }

            for (NSUInteger idx = 0; idx < screenCount; idx++) {
                SCDisplay *display = sortedDisplays[idx];
                CGRect bounds = CGDisplayBounds(display.displayID);
                if (bounds.size.width <= 0 || bounds.size.height <= 0) {
                    bounds = CGRectMake(display.frame.origin.x, display.frame.origin.y, (CGFloat)display.width, (CGFloat)display.height);
                }
                screenBounds[idx] = bounds;
                cursorFlags[idx] = CGRectContainsPoint(bounds, focusPt) || (totalDisplays <= 1 && idx == 0);
            }

            // Phase 1 (under lock): acquire raw CGImageRefs (fast stream path for single screen,
            // parallel GCD dispatch_apply for multi-monitor one-shot captures).
            if (screenCount == 1) {
                SCDisplay *display = sortedDisplays[0];
                CGRect bounds = screenBounds[0];
                CGFloat backingScale = displayBackingScaleFactor(display.displayID, bounds.size.width);
                NSInteger targetW = 1280, targetH = 800;
                pickAlignedResolution(bounds.size.width, bounds.size.height, backingScale, maxW, aspect_align != 0, &targetW, &targetH);
                SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                                  excludingWindows:excluded];
                CGImageRef capturedImg = NULL;

                if (use_stream_cache) {
                    HaloStreamFrameCache *cache = [HaloStreamFrameCache shared];
                    NSError *streamErr = nil;
                    BOOL streamReady = [cache ensureRunningForDisplay:display
                                                               filter:filter
                                                                width:targetW
                                                               height:targetH
                                                           showCursor:(show_cursor != 0)
                                                                error:&streamErr];
                    if (streamReady) {
                        uint64_t seq = 0;
                        if (require_fresh_after_action != 0) {
                            BOOL changed = NO;
                            BOOL roiChanged = NO;
                            int64_t age = 0;
                            capturedImg = [cache copyFreshImageAfterActionWithBudgetMs:fresh_wait_budget_ms
                                                                                outSeq:&seq
                                                                      outScreenChanged:&changed
                                                                         outRoiChanged:&roiChanged
                                                                         outFrameAgeMs:&age];
                            if (capturedImg) {
                                cache.lastReadSeq = seq;
                                screenChangedFlag = changed;
                                roiChangedFlag = roiChanged;
                                frameAgeMs = age;
                                frameSource = changed ? @"scstream_fresh" : @"scstream_unchanged";
                            }
                        } else {
                            BOOL streamUnchanged = NO;
                            int64_t age = 0;
                            uint64_t checkSeq = (skip_if_unchanged != 0 && prev_frame_hash != 0 && max_frame_age_ms <= 0) ? cache.lastReadSeq : 0;
                            capturedImg = [cache copyLatestImageWithSeq:&seq
                                                          outFrameAgeMs:&age
                                                      unchangedSinceSeq:checkSeq
                                                          maxFrameAgeMs:max_frame_age_ms
                                                        outWasUnchanged:&streamUnchanged];
                            frameAgeMs = age;
                            if (streamUnchanged) {
                                earlyUnchanged = YES;
                                earlyUnchangedHash = prev_frame_hash;
                                screenChangedFlag = NO;
                                frameSource = @"scstream_unchanged";
                            } else if (capturedImg) {
                                cache.lastReadSeq = seq;
                                frameSource = @"scstream_live";
                            }
                        }
                    } else if (streamErr) {
                        lastCapErr = streamErr;
                    }
                }

                if (!earlyUnchanged && !capturedImg) {
                    NSError *err = nil;
                    BOOL timedOut = NO;
                    capturedImg = captureOneShotImage(filter, targetW, targetH, show_cursor != 0, &err, &timedOut);
                    frameSource = use_stream_cache
                        ? (max_frame_age_ms > 0 ? @"oneshot_fresh" : @"oneshot_fallback")
                        : @"oneshot";
                    frameAgeMs = 0;
                    if (err) lastCapErr = err;
                    if (timedOut) lastCapTimedOut = YES;
                }
                rawImages[0] = capturedImg;
            } else {
                // Multi-monitor parallel acquisition via GCD concurrent queue.
                // In Skydive-style `compose_multi_display` mode, Display 0 uses the hot 30fps
                // SCStream ring buffer while secondary displays capture compact thumbnails in parallel.
                os_unfair_lock errLock = OS_UNFAIR_LOCK_INIT;
                os_unfair_lock *errLockPtr = &errLock;
                __block NSString *primarySource = @"oneshot";
                __block BOOL primaryChanged = YES;
                __block BOOL primaryRoiChanged = NO;
                __block int64_t primaryAgeMs = 0;
                dispatch_queue_t qCap = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
                dispatch_apply(screenCount, qCap, ^(size_t idx) {
                    @autoreleasepool {
                        SCDisplay *display = sortedDisplays[idx];
                        CGRect bounds = screenBounds[idx];
                        CGFloat backingScale = displayBackingScaleFactor(display.displayID, bounds.size.width);
                        NSInteger capMaxW = (wantMultiCompose && idx > 0) ? MIN((NSInteger)340, MAX((NSInteger)240, maxW / 3)) : maxW;
                        NSInteger targetW = 1280, targetH = 800;
                        pickAlignedResolution(bounds.size.width, bounds.size.height, backingScale, capMaxW, aspect_align != 0 && idx == 0, &targetW, &targetH);
                        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                                          excludingWindows:excluded];
                        CGImageRef img = NULL;
                        NSError *err = nil;
                        BOOL timedOut = NO;

                        if (idx == 0 && use_stream_cache) {
                            HaloStreamFrameCache *cache = [HaloStreamFrameCache shared];
                            NSError *streamErr = nil;
                            BOOL streamReady = [cache ensureRunningForDisplay:display
                                                                       filter:filter
                                                                        width:targetW
                                                                       height:targetH
                                                                   showCursor:(show_cursor != 0)
                                                                        error:&streamErr];
                            if (streamReady) {
                                uint64_t seq = 0;
                                if (require_fresh_after_action != 0) {
                                    BOOL chg = NO;
                                    BOOL roiChg = NO;
                                    int64_t age = 0;
                                    img = [cache copyFreshImageAfterActionWithBudgetMs:fresh_wait_budget_ms
                                                                                outSeq:&seq
                                                                      outScreenChanged:&chg
                                                                         outRoiChanged:&roiChg
                                                                         outFrameAgeMs:&age];
                                    if (img) {
                                        cache.lastReadSeq = seq;
                                        primaryChanged = chg;
                                        primaryRoiChanged = roiChg;
                                        primaryAgeMs = age;
                                        primarySource = chg ? @"scstream_fresh" : @"scstream_unchanged";
                                    }
                                } else {
                                    BOOL streamUnchanged = NO;
                                    int64_t age = 0;
                                    img = [cache copyLatestImageWithSeq:&seq
                                                          outFrameAgeMs:&age
                                                      unchangedSinceSeq:0
                                                          maxFrameAgeMs:max_frame_age_ms
                                                        outWasUnchanged:&streamUnchanged];
                                    if (img) {
                                        cache.lastReadSeq = seq;
                                        primaryAgeMs = age;
                                        primarySource = @"scstream_live";
                                    }
                                }
                            } else if (streamErr) {
                                err = streamErr;
                            }
                        }

                        if (!img) {
                            img = captureOneShotImage(filter, targetW, targetH, show_cursor != 0, &err, &timedOut);
                        }
                        rawImages[idx] = img;
                        if (err || timedOut) {
                            os_unfair_lock_lock(errLockPtr);
                            if (err) lastCapErr = err;
                            if (timedOut) lastCapTimedOut = YES;
                            os_unfair_lock_unlock(errLockPtr);
                        }
                    }
                });
                if (use_stream_cache && rawImages[0]) {
                    frameSource = primarySource;
                    screenChangedFlag = primaryChanged;
                    roiChangedFlag = primaryRoiChanged;
                    frameAgeMs = primaryAgeMs;
                }
            }

            if (!earlyUnchanged && rawImages[0]) {
                primaryFrameHash = computeCGImageFrameHash(rawImages[0]);
                if (require_fresh_after_action == 0 &&
                    skip_if_unchanged != 0 &&
                    cursor_only != 0 &&
                    prev_frame_hash != 0 &&
                    primaryFrameHash == prev_frame_hash) {
                    earlyUnchanged = YES;
                    earlyUnchangedHash = primaryFrameHash;
                }
            }

            NSUInteger excludedCount = excluded.count;

            // Release capture lock BEFORE CPU-intensive parallel JPEG/Base64 encoding & overlay probing!
            [lock unlock];
            lockHeld = NO;

            if (earlyUnchanged) {
                for (NSUInteger i = 0; i < screenCount; i++) {
                    if (rawImages[i]) CGImageRelease(rawImages[i]);
                }
                free(rawImages);
                free(screenBounds);
                free(cursorFlags);
                double elapsedMs = (CFAbsoluteTimeGetCurrent() - tStart) * 1000.0;
                return copyJsonCString(@{
                    @"ok": @YES,
                    @"unchanged": @YES,
                    @"screenChanged": @NO,
                    @"roiChanged": @NO,
                    @"frameSource": frameSource ?: @"scstream_unchanged",
                    @"frameAgeMs": @(frameAgeMs),
                    @"frameHash": [NSString stringWithFormat:@"%llu", (unsigned long long)earlyUnchangedHash],
                    @"recordingActive": @(recordingActive),
                    @"excludedWindowCount": @(excludedCount),
                    @"captureMs": @((NSInteger)llround(elapsedMs)),
                    @"cursorX": @(cursorCg.x),
                    @"cursorY": @(cursorCg.y),
                    @"screens": @[],
                });
            }

            // Phase 2 (off-lock, multi-threaded): encode all display JPEGs + Base64 in parallel
            // while concurrently probing active macOS system overlays!
            __block NSArray<NSDictionary *> *activeOverlays = @[];
            dispatch_queue_t qWork = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
            dispatch_group_t grp = dispatch_group_create();
            dispatch_group_async(grp, qWork, ^{
                @autoreleasepool {
                    activeOverlays = collectActiveSystemOverlays(
                        (pid_t)exclude_pid,
                        (pid_t)cursor_pid,
                        nil
                    );
                }
            });

            NSMutableArray *encodedSlots = [NSMutableArray arrayWithCapacity:screenCount];
            for (NSUInteger i = 0; i < screenCount; i++) {
                [encodedSlots addObject:[NSNull null]];
            }
            NSDictionary *compositeLayoutDict = nil;

            // Skydive-style MultiDisplayComposition: stitch active display (left) + secondary
            // display thumbnail strip (right) into ONE single frame so multi-monitor users pay 1x
            // vision token latency while keeping full awareness and clickable thumbnail coordinates.
            if (wantMultiCompose && screenCount > 1 && rawImages[0] != NULL) {
                CGImageRef activeImg = rawImages[0];
                NSInteger activeW = (NSInteger)CGImageGetWidth(activeImg);
                NSInteger activeH = (NSInteger)CGImageGetHeight(activeImg);
                const NSInteger gap = 8;
                const NSInteger pad = 6;
                NSInteger stripW = MIN((NSInteger)260, MAX((NSInteger)180, activeW / 4));
                NSInteger compW = activeW + gap + stripW + pad;
                NSInteger compH = activeH;

                CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
                if (!cs) cs = CGColorSpaceCreateDeviceRGB();
                CGContextRef ctx = CGBitmapContextCreate(
                    NULL,
                    (size_t)compW,
                    (size_t)compH,
                    8,
                    (size_t)compW * 4,
                    cs,
                    kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst
                );
                CGColorSpaceRelease(cs);

                if (ctx) {
                    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
                    CGContextSetRGBFillColor(ctx, 0.07, 0.075, 0.09, 1.0);
                    CGContextFillRect(ctx, CGRectMake(0, 0, compW, compH));

                    // Draw active display at top-left (CoreGraphics origin is bottom-left)
                    CGContextDrawImage(ctx, CGRectMake(0, 0, activeW, activeH), activeImg);
                    CGContextSetRGBStrokeColor(ctx, 1.0, 0.32, 0.25, 0.92);
                    CGContextSetLineWidth(ctx, 2.0);
                    CGContextStrokeRect(ctx, CGRectMake(1, 1, activeW - 2, activeH - 2));

                    NSGraphicsContext *nsCtx = [NSGraphicsContext graphicsContextWithCGContext:ctx flipped:NO];
                    NSGraphicsContext *prevCtx = [NSGraphicsContext currentContext];
                    [NSGraphicsContext setCurrentContext:nsCtx];
                    NSDictionary *pillAttrs = @{
                        NSFontAttributeName: [NSFont monospacedSystemFontOfSize:11.0 weight:NSFontWeightBold],
                        NSForegroundColorAttributeName: [NSColor whiteColor],
                    };

                    NSMutableArray<NSDictionary *> *thumbEntries = [NSMutableArray arrayWithCapacity:screenCount];
                    // Entry 0 represents active display's full rect in normalized 0..1000 space
                    double actNormW = ((double)activeW / (double)compW) * 1000.0;
                    double actNormH = 1000.0;
                    NSDictionary *activeRectDict = @{
                        @"normX": @(0.0),
                        @"normY": @(0.0),
                        @"normW": @(actNormW),
                        @"normH": @(actNormH),
                        @"screenIndex": @(1),
                        @"logicalOriginX": @(screenBounds[0].origin.x),
                        @"logicalOriginY": @(screenBounds[0].origin.y),
                        @"logicalWidth": @(screenBounds[0].size.width),
                        @"logicalHeight": @(screenBounds[0].size.height),
                    };

                    NSUInteger secondaryCount = screenCount - 1;
                    NSInteger availH = MAX((NSInteger)120, compH - pad * 2 - gap * (NSInteger)(secondaryCount > 1 ? secondaryCount - 1 : 0));
                    NSInteger maxSlotH = availH / (NSInteger)MAX((NSUInteger)1, secondaryCount);
                    NSInteger curTopY = pad; // top-down pixel offset

                    for (NSUInteger idx = 1; idx < screenCount; idx++) {
                        CGImageRef secImg = rawImages[idx];
                        if (!secImg) continue;
                        double sw = (double)CGImageGetWidth(secImg);
                        double sh = (double)CGImageGetHeight(secImg);
                        if (sw <= 0 || sh <= 0) continue;
                        double scale = fmin((double)stripW / sw, (double)maxSlotH / sh);
                        NSInteger tw = MAX((NSInteger)40, (NSInteger)llround(sw * scale));
                        NSInteger th = MAX((NSInteger)30, (NSInteger)llround(sh * scale));
                        NSInteger tx = activeW + gap + (stripW - tw) / 2;
                        NSInteger cgY = compH - curTopY - th;
                        CGRect dstRect = CGRectMake((CGFloat)tx, (CGFloat)cgY, (CGFloat)tw, (CGFloat)th);
                        CGContextDrawImage(ctx, dstRect, secImg);
                        CGContextSetRGBStrokeColor(ctx, 0.72, 0.75, 0.82, 0.75);
                        CGContextSetLineWidth(ctx, 1.5);
                        CGContextStrokeRect(ctx, dstRect);

                        NSString *tag = [NSString stringWithFormat:@"Screen %lu", (unsigned long)(idx + 1)];
                        NSSize tsz = [tag sizeWithAttributes:pillAttrs];
                        CGFloat pw = fmin(tsz.width + 12.0, (CGFloat)tw - 6.0);
                        CGFloat ph = 18.0;
                        CGRect pRect = CGRectMake((CGFloat)tx + 4.0, (CGFloat)cgY + (CGFloat)th - ph - 4.0, pw, ph);
                        CGContextSetRGBFillColor(ctx, 0.04, 0.04, 0.06, 0.85);
                        CGContextFillRect(ctx, pRect);
                        [tag drawInRect:NSMakeRect(pRect.origin.x + 5.0, pRect.origin.y + 1.5, pw - 8.0, ph - 2.0)
                         withAttributes:pillAttrs];

                        [thumbEntries addObject:@{
                            @"screenIndex": @(idx + 1),
                            @"normX": @(((double)tx / (double)compW) * 1000.0),
                            @"normY": @(((double)curTopY / (double)compH) * 1000.0),
                            @"normW": @(((double)tw / (double)compW) * 1000.0),
                            @"normH": @(((double)th / (double)compH) * 1000.0),
                            @"logicalOriginX": @(screenBounds[idx].origin.x),
                            @"logicalOriginY": @(screenBounds[idx].origin.y),
                            @"logicalWidth": @(screenBounds[idx].size.width),
                            @"logicalHeight": @(screenBounds[idx].size.height),
                        }];
                        curTopY += th + gap;
                    }

                    [NSGraphicsContext setCurrentContext:prevCtx];
                    CGImageRef compImg = CGBitmapContextCreateImage(ctx);
                    CGContextRelease(ctx);

                    if (compImg) {
                        NSData *jpegData = encodeCGImageAsJPEG(compImg, q);
                        CGImageRelease(compImg);
                        if (jpegData && jpegData.length > 0) {
                            compositeLayoutDict = @{
                                @"compositeWidth": @(compW),
                                @"compositeHeight": @(compH),
                                @"activeRect": activeRectDict,
                                @"thumbnails": thumbEntries,
                            };
                            NSString *compLabel = [NSString stringWithFormat:
                                @"composite multi-display (%lu displays: active screen 1 on left [x:0..%.0f], secondary thumbnails on right; image %ldx%ld)",
                                (unsigned long)totalDisplays, actNormW, (long)compW, (long)compH];
                            encodedSlots[0] = @{
                                @"screenIndex": @(1),
                                @"label": compLabel,
                                @"isCursorScreen": @YES,
                                @"base64": [jpegData base64EncodedStringWithOptions:0],
                                @"mimeType": @"image/jpeg",
                                @"imageWidth": @(compW),
                                @"imageHeight": @(compH),
                                @"logicalOriginX": @(screenBounds[0].origin.x),
                                @"logicalOriginY": @(screenBounds[0].origin.y),
                                @"logicalWidth": @(screenBounds[0].size.width),
                                @"logicalHeight": @(screenBounds[0].size.height),
                            };
                            for (NSUInteger i = 0; i < screenCount; i++) {
                                if (rawImages[i]) {
                                    CGImageRelease(rawImages[i]);
                                    rawImages[i] = NULL;
                                }
                            }
                        }
                    }
                }
            }

            if (!compositeLayoutDict) {
                os_unfair_lock slotLock = OS_UNFAIR_LOCK_INIT;
                os_unfair_lock *slotLockPtr = &slotLock;
                dispatch_apply(screenCount, qWork, ^(size_t idx) {
                    @autoreleasepool {
                        CGImageRef img = rawImages[idx];
                        if (!img) return;
                        NSInteger actualW = (NSInteger)CGImageGetWidth(img);
                        NSInteger actualH = (NSInteger)CGImageGetHeight(img);
                        NSData *jpegData = encodeCGImageAsJPEG(img, q);
                        CGImageRelease(img);
                        rawImages[idx] = NULL;
                        if (!jpegData || jpegData.length == 0) return;

                        CGRect bounds = screenBounds[idx];
                        BOOL isCursorScreen = cursorFlags[idx];
                        NSString *label = nil;
                        if (totalDisplays <= 1) {
                            label = [NSString stringWithFormat:@"screen 1 of 1 — cursor is here (image dimensions: %ldx%ld pixels)", (long)actualW, (long)actualH];
                        } else if (isCursorScreen) {
                            label = [NSString stringWithFormat:@"screen %lu of %lu — cursor is on this screen (primary focus) (image dimensions: %ldx%ld pixels)",
                                     (unsigned long)(idx + 1), (unsigned long)totalDisplays, (long)actualW, (long)actualH];
                        } else {
                            label = [NSString stringWithFormat:@"screen %lu of %lu — secondary screen (image dimensions: %ldx%ld pixels)",
                                     (unsigned long)(idx + 1), (unsigned long)totalDisplays, (long)actualW, (long)actualH];
                        }
                        NSDictionary *entry = @{
                            @"screenIndex": @(idx + 1),
                            @"label": label,
                            @"isCursorScreen": @(isCursorScreen),
                            @"base64": [jpegData base64EncodedStringWithOptions:0],
                            @"mimeType": @"image/jpeg",
                            @"imageWidth": @(actualW),
                            @"imageHeight": @(actualH),
                            @"logicalOriginX": @(bounds.origin.x),
                            @"logicalOriginY": @(bounds.origin.y),
                            @"logicalWidth": @(bounds.size.width),
                            @"logicalHeight": @(bounds.size.height),
                        };
                        os_unfair_lock_lock(slotLockPtr);
                        encodedSlots[idx] = entry;
                        os_unfair_lock_unlock(slotLockPtr);
                    }
                });
            }

            dispatch_group_wait(grp, DISPATCH_TIME_FOREVER);

            for (NSUInteger i = 0; i < screenCount; i++) {
                if (rawImages[i]) CGImageRelease(rawImages[i]);
            }
            free(rawImages);
            free(screenBounds);
            free(cursorFlags);

            NSMutableArray<NSDictionary *> *captured = [NSMutableArray arrayWithCapacity:screenCount];
            for (id item in encodedSlots) {
                if ([item isKindOfClass:[NSDictionary class]]) {
                    [captured addObject:(NSDictionary *)item];
                }
            }

            double elapsedMs = (CFAbsoluteTimeGetCurrent() - tStart) * 1000.0;
            if (captured.count == 0) {
                return copyJsonCString(@{
                    @"ok": @NO,
                    @"errorCode": classifySckErrorCode(lastCapErr, lastCapTimedOut),
                    @"error": lastCapTimedOut
                        ? @"ScreenCaptureKit frame capture timed out"
                        : (lastCapErr ? (lastCapErr.localizedDescription ?: @"No display frame captured") : @"No display frame captured"),
                    @"recordingActive": @(recordingActive),
                    @"excludedWindowCount": @(excludedCount),
                    @"captureMs": @((NSInteger)llround(elapsedMs)),
                });
            }

            NSMutableDictionary *respDict = [NSMutableDictionary dictionaryWithDictionary:@{
                @"ok": @YES,
                @"unchanged": @NO,
                @"screenChanged": @(screenChangedFlag),
                @"roiChanged": @(roiChangedFlag),
                @"frameSource": frameSource ?: @"oneshot",
                @"frameAgeMs": @(frameAgeMs),
                @"frameHash": [NSString stringWithFormat:@"%llu", (unsigned long long)primaryFrameHash],
                @"recordingActive": @(recordingActive),
                @"excludedWindowCount": @(excludedCount),
                @"captureMs": @((NSInteger)llround(elapsedMs)),
                @"screens": captured,
                @"cursorX": @(cursorCg.x),
                @"cursorY": @(cursorCg.y),
                @"activeSystemOverlays": activeOverlays,
            }];
            if (compositeLayoutDict) {
                respDict[@"compositeLayout"] = compositeLayoutDict;
            }
            return copyJsonCString(respDict);
        } @finally {
            if (lockHeld) {
                [lock unlock];
            }
        }
    }
}

void halo_bridge_free_str(char *ptr) {
    if (ptr) free(ptr);
}

// ============================================================================
// 3. Z-Order-Aware Target App & Display Bounds Query (Zero Automation TCC)
// ============================================================================

static CGRect displayBoundsForRectOrCursor(CGRect targetRect, BOOL hasTargetRect) {
    CGDirectDisplayID displays[16];
    uint32_t count = 0;
    if (CGGetActiveDisplayList(16, displays, &count) == kCGErrorSuccess && count > 0) {
        if (hasTargetRect && targetRect.size.width > 1.0 && targetRect.size.height > 1.0) {
            CGFloat bestArea = -1.0;
            CGRect bestBounds = CGDisplayBounds(displays[0]);
            for (uint32_t i = 0; i < count; i++) {
                CGRect db = CGDisplayBounds(displays[i]);
                CGRect inter = CGRectIntersection(db, targetRect);
                CGFloat area = CGRectIsNull(inter) ? 0.0 : (inter.size.width * inter.size.height);
                if (area > bestArea) {
                    bestArea = area;
                    bestBounds = db;
                }
            }
            if (bestArea > 0.0) {
                return bestBounds;
            }
        }
        CGPoint cur = currentCursorCGPoint();
        for (uint32_t i = 0; i < count; i++) {
            CGRect db = CGDisplayBounds(displays[i]);
            if (CGRectContainsPoint(db, cur)) {
                return db;
            }
        }
    }
    return CGDisplayBounds(CGMainDisplayID());
}

static BOOL isIgnoredFrontmostApp(NSRunningApplication *app, pid_t excludePid, pid_t cursorPid) {
    if (!app) return YES;
    pid_t pid = app.processIdentifier;
    if ((excludePid > 0 && pid == excludePid) || (cursorPid > 0 && pid == cursorPid)) {
        return YES;
    }
    NSString *lowerBid = [(app.bundleIdentifier ?: @"") lowercaseString];
    NSString *lowerName = [(app.localizedName ?: @"") lowercaseString];
    if ([lowerBid isEqualToString:@"me.evanlong.halo"] || [lowerName isEqualToString:@"halo-cursor"]) {
        return YES;
    }
    if (isAlwaysExcludedRecorderBundle(lowerBid) ||
        [lowerBid isEqualToString:@"com.apple.screencaptureui"] ||
        [lowerName isEqualToString:@"screencapture"]) {
        return YES;
    }
    // Also skip lightweight recorder HUD apps if they briefly stole focus while clicking Start/Stop
    if ([lowerBid hasPrefix:@"pl.maketheweb.cleanshot"] ||
        [lowerBid hasPrefix:@"com.cleanshot."] ||
        [lowerBid hasPrefix:@"com.timpler.screenstudio"] ||
        [lowerBid hasPrefix:@"com.screenstudio"] ||
        [lowerBid isEqualToString:@"com.loom.desktop"]) {
        return YES;
    }
    return NO;
}

static BOOL findTopmostNormalWindowForPid(
    NSArray *winList,
    pid_t targetPid,
    CGRect *outBounds,
    NSString **outTitle
) {
    for (NSDictionary *info in winList) {
        NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
        if (!pidNum || pidNum.intValue != targetPid) continue;
        NSNumber *layerNum = info[(NSString *)kCGWindowLayer];
        if (layerNum && layerNum.intValue != 0) continue;
        NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
        if (alphaNum && alphaNum.doubleValue < 0.05) continue;
        NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
        CGRect rect = CGRectZero;
        if (boundsDict && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
            if (rect.size.width >= 60.0 && rect.size.height >= 40.0) {
                if (outBounds) *outBounds = rect;
                if (outTitle) {
                    NSString *t = info[(NSString *)kCGWindowName];
                    *outTitle = [t isKindOfClass:[NSString class]] ? t : @"";
                }
                return YES;
            }
        }
    }
    return NO;
}

char *halo_frontmost_app_json(int32_t exclude_pid, int32_t cursor_pid) {
    @autoreleasepool {
        NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
        CFArrayRef cfList = CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID
        );
        NSArray *winList = cfList ? CFBridgingRelease(cfList) : @[];

        NSRunningApplication *resolvedApp = nil;
        CGRect targetWinBounds = CGRectZero;
        BOOL hasWinBounds = NO;
        NSString *fallbackWinTitle = @"";
        BOOL resolvedViaZOrder = NO;

        if (front && !isIgnoredFrontmostApp(front, (pid_t)exclude_pid, (pid_t)cursor_pid)) {
            resolvedApp = front;
            hasWinBounds = findTopmostNormalWindowForPid(
                winList,
                front.processIdentifier,
                &targetWinBounds,
                &fallbackWinTitle
            );
        } else {
            // Frontmost is Halo itself or a screen-recorder control bar: resolve the topmost
            // normal-layer (layer == 0) user application window in WindowServer Z-order.
            for (NSDictionary *info in winList) {
                NSNumber *layerNum = info[(NSString *)kCGWindowLayer];
                if (layerNum && layerNum.intValue != 0) continue;
                NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
                if (alphaNum && alphaNum.doubleValue < 0.05) continue;
                NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
                if (!pidNum || pidNum.intValue <= 0) continue;
                pid_t candPid = (pid_t)pidNum.intValue;

                NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
                CGRect rect = CGRectZero;
                if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
                    continue;
                }
                if (rect.size.width < 80.0 || rect.size.height < 60.0) continue;

                NSRunningApplication *candApp = [NSRunningApplication runningApplicationWithProcessIdentifier:candPid];
                if (!candApp || isIgnoredFrontmostApp(candApp, (pid_t)exclude_pid, (pid_t)cursor_pid)) {
                    continue;
                }
                resolvedApp = candApp;
                targetWinBounds = rect;
                hasWinBounds = YES;
                NSString *t = info[(NSString *)kCGWindowName];
                fallbackWinTitle = [t isKindOfClass:[NSString class]] ? t : @"";
                resolvedViaZOrder = YES;
                break;
            }
            if (!resolvedApp) {
                resolvedApp = front;
            }
        }

        if (!resolvedApp) {
            return NULL;
        }

        CGRect dispBounds = displayBoundsForRectOrCursor(targetWinBounds, hasWinBounds);
        NSString *appName = resolvedApp.localizedName ?: @"";
        NSString *bundleId = resolvedApp.bundleIdentifier ?: @"";
        pid_t pid = resolvedApp.processIdentifier;
        return copyJsonCString(@{
            @"appName": appName,
            @"bundleId": bundleId,
            @"pid": @(pid),
            @"fallbackWindowTitle": fallbackWinTitle ?: @"",
            @"resolvedViaZOrder": @(resolvedViaZOrder),
            @"displayOriginX": @(dispBounds.origin.x),
            @"displayOriginY": @(dispBounds.origin.y),
            @"displayWidth": @(fmax(1.0, dispBounds.size.width)),
            @"displayHeight": @(fmax(1.0, dispBounds.size.height)),
        });
    }
}

/// Identifies the topmost visible window at logical coordinate `(x, y)` (skipping only Halo's
/// transparent click-through cursor daemon) so pre-click verification can detect Halo self-occlusion
/// and inactive background windows that would otherwise swallow the first click on macOS.
char *halo_window_at_point_json(double x, double y, int32_t self_pid, int32_t cursor_pid) {
    @autoreleasepool {
        CGPoint pt = CGPointMake(x, y);
        NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
        pid_t frontPid = front ? front.processIdentifier : 0;

        CFArrayRef cfList = CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID
        );
        NSArray *winList = cfList ? CFBridgingRelease(cfList) : @[];

        for (NSDictionary *info in winList) {
            NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
            if (!pidNum || pidNum.intValue <= 0) continue;
            pid_t pid = (pid_t)pidNum.intValue;
            if (cursor_pid > 0 && pid == (pid_t)cursor_pid) continue;

            NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
            if (alphaNum && alphaNum.doubleValue < 0.05) continue;

            NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
            CGRect rect = CGRectZero;
            if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
                continue;
            }
            if (rect.size.width < 8.0 || rect.size.height < 8.0) continue;
            if (!CGRectContainsPoint(rect, pt)) continue;

            NSString *ownerName = info[(NSString *)kCGWindowOwnerName];
            NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
            NSString *appName = app.localizedName ?: ([ownerName isKindOfClass:[NSString class]] ? ownerName : @"");
            NSString *bundleId = app.bundleIdentifier ?: @"";
            NSString *lowerName = appName.lowercaseString;
            NSString *lowerBid = bundleId.lowercaseString;
            if ([lowerName isEqualToString:@"halo-cursor"]) continue;

            NSNumber *layerNum = info[(NSString *)kCGWindowLayer];
            NSInteger layer = layerNum ? layerNum.integerValue : 0;

            // Skip full-screen/transparent click-through overlays (Dock desktop/Spaces overlay,
            // WindowManager/Wallpaper layers, and screen-recorder HUD borders like CleanShot X)
            // so hover/scroll/click targeting always hits the real underlying app window!
            if ([lowerBid isEqualToString:@"com.apple.windowmanager"]
                || [lowerBid isEqualToString:@"com.apple.wallpaper"]
                || [lowerName isEqualToString:@"window server"]) {
                continue;
            }
            if ([lowerBid isEqualToString:@"com.apple.dock"]
                && (layer != 20 || (rect.size.width > 420.0 && rect.size.height > 180.0))) {
                continue;
            }
            BOOL isRecorderOverlay = isAlwaysExcludedRecorderBundle(lowerBid)
                || [lowerBid hasPrefix:@"pl.maketheweb.cleanshot"]
                || [lowerBid hasPrefix:@"com.cleanshot."]
                || [lowerBid hasPrefix:@"com.timpler.screenstudio"]
                || [lowerBid hasPrefix:@"com.screenstudio"]
                || [lowerBid isEqualToString:@"com.loom.desktop"];
            if (layer > 0 && isRecorderOverlay && rect.size.width > 500.0 && rect.size.height > 300.0) {
                continue;
            }
            BOOL isHaloSelf = (self_pid > 0 && pid == (pid_t)self_pid) || [lowerBid isEqualToString:@"me.evanlong.halo"];
            BOOL isFrontmost = (frontPid > 0 && pid == frontPid);
            BOOL isSystemOverlay = (layer > 0) ||
                isInteractiveSystemOverlayBundle(lowerBid) ||
                [lowerBid isEqualToString:@"com.apple.controlcenter"] ||
                [lowerBid isEqualToString:@"com.apple.systemuiserver"] ||
                [lowerBid isEqualToString:@"com.apple.notificationcenterui"] ||
                [lowerBid isEqualToString:@"com.apple.dock"] ||
                [lowerBid isEqualToString:@"com.apple.windowmanager"];
            NSNumber *winNum = info[(NSString *)kCGWindowNumber];
            NSString *winName = info[(NSString *)kCGWindowName];
            return copyJsonCString(@{
                @"found": @YES,
                @"pid": @(pid),
                @"windowNumber": @(winNum ? winNum.longLongValue : 0),
                @"appName": appName ?: @"",
                @"bundleId": bundleId ?: @"",
                @"windowTitle": [winName isKindOfClass:[NSString class]] ? winName : @"",
                @"layer": @(layer),
                @"isHaloSelf": @(isHaloSelf),
                @"isFrontmost": @(isFrontmost),
                @"isSystemOverlay": @(isSystemOverlay),
            });
        }
        return copyJsonCString(@{ @"found": @NO });
    }
}

/// Activates an inactive normal application window by PID before clicking so macOS does not
/// swallow the first click purely for window activation.
int32_t halo_activate_app_pid(int32_t pid) {
    @autoreleasepool {
        if (pid <= 0) return 0;
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
        if (!app) return 0;
        if (app.active) return 1;
        BOOL ok = [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
        return ok ? 1 : 0;
    }
}

// ============================================================================
// Lossless Transient NSPasteboard Snapshot & Restore (Multi-UTI Safe)
// ============================================================================

static NSLock *haloPasteboardLock(void) {
    static NSLock *sLock = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        sLock = [[NSLock alloc] init];
    });
    return sLock;
}

/// Snapshots every item and every UTI data blob on NSPasteboard.generalPasteboard, then writes
/// `utf8_text` tagged with Transient / AutoGenerated / Concealed markers so clipboard managers
/// ignore it. Returns an opaque retained handle that MUST be passed to `halo_pb_restore_snapshot`.
void *halo_pb_begin_transient_text(const char *utf8_text, int64_t *out_change_count) {
    @autoreleasepool {
        if (!utf8_text) return NULL;
        NSString *text = [NSString stringWithUTF8String:utf8_text];
        if (!text) return NULL;

        NSLock *lock = haloPasteboardLock();
        [lock lock];
        @try {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSMutableArray<NSDictionary<NSPasteboardType, NSData *> *> *snapshot = [NSMutableArray array];
            for (NSPasteboardItem *item in pb.pasteboardItems) {
                NSMutableDictionary<NSPasteboardType, NSData *> *entry = [NSMutableDictionary dictionary];
                for (NSPasteboardType uti in item.types) {
                    NSData *data = [item dataForType:uti];
                    if (data) {
                        entry[uti] = [data copy];
                    }
                }
                if (entry.count > 0) {
                    [snapshot addObject:entry];
                }
            }

            [pb clearContents];
            NSPasteboardItem *transientItem = [[NSPasteboardItem alloc] init];
            [transientItem setString:text forType:NSPasteboardTypeString];
            NSData *emptyMarker = [NSData data];
            [transientItem setData:emptyMarker forType:@"org.nspasteboard.TransientType"];
            [transientItem setData:emptyMarker forType:@"org.nspasteboard.AutoGeneratedType"];
            [transientItem setData:emptyMarker forType:@"org.nspasteboard.ConcealedType"];
            BOOL wrote = [pb writeObjects:@[transientItem]];
            if (!wrote) {
                return NULL;
            }
            if (out_change_count) {
                *out_change_count = (int64_t)pb.changeCount;
            }
            return (__bridge_retained void *)snapshot;
        } @finally {
            [lock unlock];
        }
    }
}

/// Restores a previously captured multi-UTI pasteboard snapshot ONLY if the user has not
/// modified the clipboard since `expected_change_count`. Always releases `snapshot_handle`.
void halo_pb_restore_snapshot(void *snapshot_handle, int64_t expected_change_count) {
    if (!snapshot_handle) return;
    @autoreleasepool {
        NSArray<NSDictionary<NSPasteboardType, NSData *> *> *snapshot =
            (__bridge_transfer NSArray<NSDictionary<NSPasteboardType, NSData *> *> *)snapshot_handle;
        NSLock *lock = haloPasteboardLock();
        [lock lock];
        @try {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            if ((int64_t)pb.changeCount != expected_change_count) {
                return;
            }
            [pb clearContents];
            if (snapshot.count > 0) {
                NSMutableArray<NSPasteboardItem *> *items = [NSMutableArray arrayWithCapacity:snapshot.count];
                for (NSDictionary<NSPasteboardType, NSData *> *entry in snapshot) {
                    NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
                    for (NSPasteboardType uti in entry) {
                        NSData *blob = entry[uti];
                        if (blob) {
                            [item setData:blob forType:uti];
                        }
                    }
                    [items addObject:item];
                }
                [pb writeObjects:items];
            }
        } @finally {
            [lock unlock];
        }
    }
}

// ============================================================================
// 6. Media/File Clipboard, QuickLook Thumbnails, QLPreviewPanel & Finder
// ============================================================================

static NSString *haloExpandPath(const char *rawPath) {
    if (!rawPath) return @"";
    NSString *str = [NSString stringWithUTF8String:rawPath];
    if (!str || str.length == 0) return @"";
    return [str stringByExpandingTildeInPath];
}

void halo_bridge_free_bytes(uint8_t *ptr) {
    if (ptr) free(ptr);
}

static NSData *haloEncodeCGImageToPng(CGImageRef cgImage) {
    if (!cgImage) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef dest = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data,
        (__bridge CFStringRef)UTTypePNG.identifier,
        1,
        NULL
    );
    if (!dest) return nil;
    CGImageDestinationAddImage(dest, cgImage, NULL);
    BOOL ok = CGImageDestinationFinalize(dest);
    CFRelease(dest);
    return ok ? data : nil;
}

/// Direct in-process UTF-8 NSPasteboard text read (immune to GUI-app LC_CTYPE=C `pbpaste` bugs).
char *halo_clipboard_read_text(void) {
    @autoreleasepool {
        NSLock *lock = haloPasteboardLock();
        [lock lock];
        @try {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSString *str = [pb stringForType:NSPasteboardTypeString];
            if (!str) {
                return strdup("");
            }
            const char *utf8 = [str UTF8String];
            return strdup(utf8 ? utf8 : "");
        } @finally {
            [lock unlock];
        }
    }
}

/// Direct in-process UTF-8 NSPasteboard text write with mandatory read-back verification.
/// Immune to macOS GUI-app `pbcopy` LC_CTYPE=C truncation/empty-write failures.
int32_t halo_clipboard_write_text(const char *utf8_text) {
    @autoreleasepool {
        if (!utf8_text) return 0;
        NSString *text = [NSString stringWithUTF8String:utf8_text];
        if (!text) return 0;

        NSLock *lock = haloPasteboardLock();
        [lock lock];
        @try {
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            [pb clearContents];
            BOOL ok = [pb setString:text forType:NSPasteboardTypeString];
            NSString *verify = [pb stringForType:NSPasteboardTypeString];
            if (ok && verify && [verify isEqualToString:text]) {
                return 1;
            }
            // Retry once via explicit NSPasteboardItem object write
            [pb clearContents];
            NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
            [item setString:text forType:NSPasteboardTypeString];
            BOOL wroteObj = [pb writeObjects:@[item]];
            NSString *verify2 = [pb stringForType:NSPasteboardTypeString];
            return (wroteObj && verify2 && [verify2 isEqualToString:text]) ? 1 : 0;
        } @finally {
            [lock unlock];
        }
    }
}

/// Writes an image (PNG + TIFF + FileURL) or a JSON array of file paths to NSPasteboard,
/// verifying read-back presence before returning success.
int32_t halo_clipboard_write_media(const char *image_path, const char *file_paths_json) {
    @autoreleasepool {
        NSString *imgPath = image_path ? haloExpandPath(image_path) : @"";
        NSMutableArray<NSURL *> *fileUrls = [NSMutableArray array];

        if (file_paths_json && strlen(file_paths_json) > 0) {
            NSData *jsonData = [NSData dataWithBytes:file_paths_json length:strlen(file_paths_json)];
            id parsed = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
            if ([parsed isKindOfClass:[NSArray class]]) {
                for (id item in (NSArray *)parsed) {
                    if ([item isKindOfClass:[NSString class]]) {
                        NSString *expanded = [(NSString *)item stringByExpandingTildeInPath];
                        if (expanded.length > 0 && [[NSFileManager defaultManager] fileExistsAtPath:expanded]) {
                            [fileUrls addObject:[NSURL fileURLWithPath:expanded]];
                        }
                    }
                }
            }
        }

        if (imgPath.length > 0) {
            if (![[NSFileManager defaultManager] fileExistsAtPath:imgPath]) {
                return 0;
            }
            NSImage *image = [[NSImage alloc] initWithContentsOfFile:imgPath];
            if (!image) {
                return 0;
            }
            CGImageRef cgImg = [image CGImageForProposedRect:NULL context:nil hints:nil];
            NSData *pngData = haloEncodeCGImageToPng(cgImg);
            NSData *tiffData = [image TIFFRepresentation];
            NSURL *fileUrl = [NSURL fileURLWithPath:imgPath];

            BOOL verified = NO;
            NSLock *lock = haloPasteboardLock();
            [lock lock];
            @try {
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                NSInteger beforeCount = pb.changeCount;
                [pb clearContents];
                NSPasteboardItem *item = [[NSPasteboardItem alloc] init];
                if (pngData) {
                    [item setData:pngData forType:NSPasteboardTypePNG];
                }
                if (tiffData) {
                    [item setData:tiffData forType:NSPasteboardTypeTIFF];
                }
                NSString *urlStr = fileUrl.absoluteString;
                if (urlStr.length > 0) {
                    [item setString:urlStr forType:NSPasteboardTypeFileURL];
                }
                BOOL wrote = [pb writeObjects:@[item]];
                BOOL hasPayload = ([pb dataForType:NSPasteboardTypePNG] != nil)
                    || ([pb dataForType:NSPasteboardTypeTIFF] != nil)
                    || ([pb stringForType:NSPasteboardTypeFileURL].length > 0);
                verified = wrote && (pb.changeCount != beforeCount) && hasPayload;
            } @finally {
                [lock unlock];
            }
            return verified ? 1 : 0;
        }

        if (fileUrls.count > 0) {
            BOOL verified = NO;
            NSLock *lock = haloPasteboardLock();
            [lock lock];
            @try {
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                NSInteger beforeCount = pb.changeCount;
                [pb clearContents];
                BOOL wrote = [pb writeObjects:fileUrls];
                BOOL hasUrls = ([pb stringForType:NSPasteboardTypeFileURL].length > 0)
                    || ([pb readObjectsForClasses:@[[NSURL class]] options:nil].count > 0);
                verified = wrote && (pb.changeCount != beforeCount) && hasUrls;
            } @finally {
                [lock unlock];
            }
            return verified ? 1 : 0;
        }

        return 0;
    }
}

/// Generates a PNG thumbnail for any local file using macOS QuickLookThumbnailing,
/// falling back to the system file icon if QuickLook cannot render a thumbnail.
uint8_t *halo_file_thumbnail_png(const char *path, int32_t max_size, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!path) return NULL;
    @autoreleasepool {
        NSString *expanded = haloExpandPath(path);
        if (expanded.length == 0 || ![[NSFileManager defaultManager] fileExistsAtPath:expanded]) {
            return NULL;
        }
        NSURL *url = [NSURL fileURLWithPath:expanded];
        CGFloat dim = (CGFloat)(max_size > 32 ? max_size : 320);

        __block NSData *pngData = nil;
        if (@available(macOS 10.15, *)) {
            CGFloat scale = 2.0;
            QLThumbnailGenerationRequest *req = [[QLThumbnailGenerationRequest alloc]
                initWithFileAtURL:url
                size:CGSizeMake(dim, dim)
                scale:scale
                representationTypes:QLThumbnailGenerationRequestRepresentationTypeAll];
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            [[QLThumbnailGenerator sharedGenerator] generateBestRepresentationForRequest:req
                completionHandler:^(QLThumbnailRepresentation * _Nullable rep, NSError * _Nullable error) {
                    (void)error;
                    if (rep) {
                        CGImageRef cg = rep.CGImage;
                        if (cg) {
                            pngData = haloEncodeCGImageToPng(cg);
                        }
                    }
                    dispatch_semaphore_signal(sem);
                }];
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));
        }

        if (!pngData) {
            NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:expanded];
            if (icon) {
                [icon setSize:NSMakeSize(dim, dim)];
                CGImageRef cgIcon = [icon CGImageForProposedRect:NULL context:nil hints:nil];
                pngData = haloEncodeCGImageToPng(cgIcon);
            }
        }

        if (!pngData || pngData.length == 0) {
            return NULL;
        }
        uint8_t *buf = (uint8_t *)malloc(pngData.length);
        if (!buf) return NULL;
        memcpy(buf, pngData.bytes, pngData.length);
        if (out_len) *out_len = pngData.length;
        return buf;
    }
}

@interface HaloQuickLookPanel : NSPanel
@property(nonatomic, strong) QLPreviewView *qlView;
@end

@implementation HaloQuickLookPanel
- (void)keyDown:(NSEvent *)event {
    unsigned short code = event.keyCode;
    // Escape (53) or Space (49) closes the preview panel cleanly
    if (code == 53 || code == 49) {
        [self orderOut:nil];
        return;
    }
    [super keyDown:event];
}
- (BOOL)canBecomeKeyWindow {
    return YES;
}
@end

static HaloQuickLookPanel *gHaloQuickLookPanel = nil;

/// Opens or updates a lightweight floating macOS QuickLook preview panel for any local file.
int32_t halo_quicklook_preview(const char *path) {
    if (!path) return 0;
    NSString *expanded = haloExpandPath(path);
    if (expanded.length == 0 || ![[NSFileManager defaultManager] fileExistsAtPath:expanded]) {
        return 0;
    }
    NSURL *url = [NSURL fileURLWithPath:expanded];
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            if (!gHaloQuickLookPanel) {
                NSRect frame = NSMakeRect(0, 0, 860, 640);
                HaloQuickLookPanel *panel = [[HaloQuickLookPanel alloc]
                    initWithContentRect:frame
                    styleMask:(NSWindowStyleMaskTitled |
                               NSWindowStyleMaskClosable |
                               NSWindowStyleMaskResizable |
                               NSWindowStyleMaskUtilityWindow)
                    backing:NSBackingStoreBuffered
                    defer:NO];
                panel.releasedWhenClosed = NO;
                panel.sharingType = NSWindowSharingReadOnly;
                panel.floatingPanel = YES;
                panel.level = NSFloatingWindowLevel;
                panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

                QLPreviewView *ql = [[QLPreviewView alloc] initWithFrame:panel.contentView.bounds style:QLPreviewViewStyleNormal];
                ql.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
                ql.autostarts = YES;
                [panel.contentView addSubview:ql];
                panel.qlView = ql;
                gHaloQuickLookPanel = panel;
            }
            gHaloQuickLookPanel.title = url.lastPathComponent ?: @"Quick Look";
            gHaloQuickLookPanel.qlView.previewItem = url;
            if (!gHaloQuickLookPanel.isVisible) {
                [gHaloQuickLookPanel center];
            }
            [gHaloQuickLookPanel makeKeyAndOrderFront:nil];
            [NSApp activateIgnoringOtherApps:YES];
        }
    });
    return 1;
}

/// Reveals a local file or directory in Finder.
int32_t halo_reveal_in_finder(const char *path) {
    if (!path) return 0;
    NSString *expanded = haloExpandPath(path);
    if (expanded.length == 0 || ![[NSFileManager defaultManager] fileExistsAtPath:expanded]) {
        return 0;
    }
    NSURL *url = [NSURL fileURLWithPath:expanded];
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[url]];
        }
    });
    return 1;
}

typedef void (*HaloMainThreadFn)(void *ctx);

/// Returns 1 if the caller is currently running on the macOS main thread, else 0.
int32_t halo_is_main_thread(void) {
    return [NSThread isMainThread] ? 1 : 0;
}

/// Runs `fn(ctx)` on the macOS main thread with a bounded wait timeout (ms).
/// Returns:
///   1  -> `fn(ctx)` completed on the main thread (callee consumed `ctx`).
///   0  -> dispatched to the main queue, but timed out before finishing (`fn(ctx)` will still run
///         later and consume `ctx`; caller should mark the slot cancelled).
///  -1  -> not dispatched (e.g. headless process without `NSApp` or null `fn`); caller still owns `ctx`.
int32_t halo_run_on_main_with_timeout(
    HaloMainThreadFn fn,
    void *ctx,
    uint32_t timeout_ms
) {
    if (!fn) return -1;
    if ([NSThread isMainThread]) {
        @autoreleasepool {
            fn(ctx);
        }
        return 1;
    }
    if (!NSApp) {
        return -1;
    }
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            fn(ctx);
        }
        dispatch_semaphore_signal(sem);
    });
    uint32_t clampedMs = timeout_ms == 0 ? 1 : timeout_ms;
    int64_t ns = (int64_t)clampedMs * (int64_t)NSEC_PER_MSEC;
    long waitRes = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, ns));
    return waitRes == 0 ? 1 : 0;
}

/// Thread-safe CGWindowList probe checking whether any on-screen Halo window (`self_pid`)
/// covers logical point `(x, y)` (skipping the click-through `halo-cursor` helper).
/// Returns:
///   2 -> a Halo window is the topmost visible window at `(x, y)`.
///   1 -> another app's window is topmost, but an on-screen Halo window lies underneath at `(x, y)`.
///   0 -> no on-screen Halo window overlaps `(x, y)`.
int32_t halo_self_window_hit_at_point(
    double x,
    double y,
    int32_t self_pid,
    int32_t cursor_pid
) {
    if (self_pid <= 0) return 0;
    @autoreleasepool {
        CGPoint pt = CGPointMake(x, y);
        CFArrayRef cfList = CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
            kCGNullWindowID
        );
        NSArray *winList = cfList ? CFBridgingRelease(cfList) : @[];
        BOOL sawOtherTopmost = NO;

        for (NSDictionary *info in winList) {
            NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
            if (!pidNum || pidNum.intValue <= 0) continue;
            pid_t pid = (pid_t)pidNum.intValue;
            if (cursor_pid > 0 && pid == (pid_t)cursor_pid) continue;

            NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
            if (alphaNum && alphaNum.doubleValue < 0.01) continue;

            NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
            CGRect rect = CGRectZero;
            if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
                continue;
            }
            if (rect.size.width < 4.0 || rect.size.height < 4.0) continue;

            BOOL isSelf = (pid == (pid_t)self_pid);
            // Slight margin on Halo self windows prevents 1-2px edge hit-test mismatches
            // from slipping onto a background-thread AX hit-test of Halo's own WKWebView.
            CGRect testRect = isSelf ? CGRectInset(rect, -4.0, -4.0) : rect;
            if (!CGRectContainsPoint(testRect, pt)) continue;

            if (isSelf) {
                return sawOtherTopmost ? 1 : 2;
            }
            sawOtherTopmost = YES;
        }
        return 0;
    }
}

// ============================================================================
// 8. Event-Driven macOS FSEvents Workspace Watcher (Zero Polling)
// ============================================================================

typedef void (*HaloFsWatchCallback)(const char *paths_json, void *ctx);

static os_unfair_lock g_fs_watch_lock = OS_UNFAIR_LOCK_INIT;
static FSEventStreamRef g_fs_watch_stream = NULL;
static dispatch_queue_t g_fs_watch_queue = NULL;
static HaloFsWatchCallback g_fs_watch_cb = NULL;
static void *g_fs_watch_ctx = NULL;

static void haloFsWatchStreamCallback(
    ConstFSEventStreamRef streamRef,
    void *clientCallBackInfo,
    size_t numEvents,
    void *eventPaths,
    const FSEventStreamEventFlags eventFlags[],
    const FSEventStreamEventId eventIds[]
) {
    (void)streamRef;
    (void)clientCallBackInfo;
    (void)eventFlags;
    (void)eventIds;
    @autoreleasepool {
        os_unfair_lock_lock(&g_fs_watch_lock);
        HaloFsWatchCallback cb = g_fs_watch_cb;
        void *ctx = g_fs_watch_ctx;
        os_unfair_lock_unlock(&g_fs_watch_lock);

        if (!cb || numEvents == 0 || !eventPaths) {
            return;
        }

        NSArray<NSString *> *paths = (__bridge NSArray<NSString *> *)eventPaths;
        if (![paths isKindOfClass:[NSArray class]] || paths.count == 0) {
            return;
        }

        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:paths options:0 error:nil];
        if (!jsonData || jsonData.length == 0) {
            return;
        }
        NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        if (!jsonStr || jsonStr.length == 0) {
            return;
        }
        cb(jsonStr.UTF8String, ctx);
    }
}

void halo_fs_watch_stop(void) {
    FSEventStreamRef oldStream = NULL;
    os_unfair_lock_lock(&g_fs_watch_lock);
    oldStream = g_fs_watch_stream;
    g_fs_watch_stream = NULL;
    g_fs_watch_cb = NULL;
    g_fs_watch_ctx = NULL;
    os_unfair_lock_unlock(&g_fs_watch_lock);

    if (oldStream) {
        FSEventStreamStop(oldStream);
        FSEventStreamInvalidate(oldStream);
        FSEventStreamRelease(oldStream);
    }
}

int32_t halo_fs_watch_start(
    const char *paths_json,
    HaloFsWatchCallback cb,
    void *ctx
) {
    halo_fs_watch_stop();
    if (!paths_json || !cb) {
        return 0;
    }

    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:paths_json length:strlen(paths_json)];
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![parsed isKindOfClass:[NSArray class]]) {
            return 0;
        }
        NSMutableArray<NSString *> *cleanPaths = [NSMutableArray array];
        NSMutableSet<NSString *> *seen = [NSMutableSet set];
        for (id item in (NSArray *)parsed) {
            if (![item isKindOfClass:[NSString class]]) continue;
            NSString *s = [(NSString *)item stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (s.length == 0 || [seen containsObject:s]) continue;
            [seen addObject:s];
            [cleanPaths addObject:s];
        }
        if (cleanPaths.count == 0) {
            return 0;
        }

        static dispatch_once_t queueOnce;
        dispatch_once(&queueOnce, ^{
            g_fs_watch_queue = dispatch_queue_create("me.evanlong.halo.fsevents", DISPATCH_QUEUE_SERIAL);
        });

        FSEventStreamContext streamCtx = { 0, NULL, NULL, NULL, NULL };
        FSEventStreamCreateFlags flags =
            kFSEventStreamCreateFlagUseCFTypes |
            kFSEventStreamCreateFlagFileEvents |
            kFSEventStreamCreateFlagNoDefer;

        FSEventStreamRef stream = FSEventStreamCreate(
            kCFAllocatorDefault,
            &haloFsWatchStreamCallback,
            &streamCtx,
            (__bridge CFArrayRef)cleanPaths,
            kFSEventStreamEventIdSinceNow,
            0.20,
            flags
        );
        if (!stream) {
            return 0;
        }

        os_unfair_lock_lock(&g_fs_watch_lock);
        g_fs_watch_stream = stream;
        g_fs_watch_cb = cb;
        g_fs_watch_ctx = ctx;
        os_unfair_lock_unlock(&g_fs_watch_lock);

        FSEventStreamSetDispatchQueue(stream, g_fs_watch_queue);
        if (!FSEventStreamStart(stream)) {
            halo_fs_watch_stop();
            return 0;
        }
        return 1;
    }
}
