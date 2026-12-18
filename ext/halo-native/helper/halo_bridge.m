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

static void pickAlignedResolution(
    CGFloat displayW,
    CGFloat displayH,
    NSInteger maxDim,
    BOOL aspectAlign,
    NSInteger *outW,
    NSInteger *outH
) {
    CGFloat w = fmax(1.0, displayW);
    CGFloat h = fmax(1.0, displayH);
    CGFloat ratio = w / h;

    if (aspectAlign) {
        const struct { NSInteger w; NSInteger h; double r; } presets[3] = {
            { 1024, 768,  1024.0 / 768.0 },  // 4:3
            { 1280, 800,  1280.0 / 800.0 },  // 16:10 (most MacBooks)
            { 1366, 768,  1366.0 / 768.0 },  // ~16:9
        };
        int best = 1;
        double bestDiff = 1e9;
        for (int i = 0; i < 3; i++) {
            double diff = fabs((double)ratio - presets[i].r);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = i;
            }
        }
        *outW = presets[best].w;
        *outH = presets[best].h;
        return;
    }

    if (w >= h) {
        *outW = maxDim;
        *outH = (NSInteger)llround((double)maxDim / (double)ratio);
    } else {
        *outH = maxDim;
        *outW = (NSInteger)llround((double)maxDim * (double)ratio);
    }
    if (*outW < 160) *outW = 160;
    if (*outH < 160) *outH = 160;
    // Keep even dimensions for hardware scaler & encoder alignment
    if ((*outW & 1) != 0) *outW += 1;
    if ((*outH & 1) != 0) *outH += 1;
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
    if (!forceRefresh && sCachedContent && (now - sCachedContentAt) < 0.45) {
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
        // Damage-driven up to 20 FPS (50ms min interval): static screens emit 0 frames (0% CPU),
        // while clicks, typing, menus, and window switches surface within 16-50ms instead of 500ms!
        cfg.minimumFrameInterval = CMTimeMake(1, 20);
        cfg.queueDepth = 3;
    }
    return cfg;
}

// Fast 64-bit quantized perceptual fingerprint directly over a 32x18 grid sampled from a BGRA
// CVPixelBuffer (<0.05ms, zero CGImage allocation) for event-driven post-action freshness checks.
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
        enum { kGridW = 32, kGridH = 18 };
        for (size_t gy = 0; gy < kGridH; gy++) {
            size_t py = (gy * height) / kGridH;
            const uint8_t *row = base + py * bpr;
            for (size_t gx = 0; gx < kGridW; gx++) {
                size_t px = (gx * width) / kGridW;
                const uint8_t *p = row + px * 4;
                // BGRA -> fast integer luminance quantized to 5-bit bins (ignores sub-pixel jitter)
                uint32_t lum = ((uint32_t)p[0] * 29u + (uint32_t)p[1] * 150u + (uint32_t)p[2] * 77u) >> 8;
                uint8_t q = (uint8_t)(lum >> 3);
                h ^= (uint64_t)q;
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
@end

static os_unfair_lock sActionEpochLock = OS_UNFAIR_LOCK_INIT;
static uint64_t sActionStartSeq = 0;
static uint64_t sActionStartHash = 0;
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

- (void)snapshotSeq:(uint64_t *)outSeq hash:(uint64_t *)outHash {
    [_frameCond lock];
    if (outSeq) *outSeq = _latestSeq;
    if (outHash) *outHash = _latestHash;
    [_frameCond unlock];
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
    if (self.running && self.stream &&
        self.displayID == display.displayID &&
        self.width == targetW &&
        self.height == targetH &&
        self.showCursor == showCursor) {
        // Periodically refresh excluded windows filter (every ~2.5s) without restarting the stream
        if ((now - self.lastFilterUpdateAt) >= 2.5) {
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
    return YES;
}

- (CGImageRef)copyLatestImageWithSeq:(uint64_t *)outSeq
                   unchangedSinceSeq:(uint64_t)expectedSeq
                     outWasUnchanged:(BOOL *)outWasUnchanged {
    [_frameCond lock];
    uint64_t seq = _latestSeq;
    if (expectedSeq > 0 && seq > 0 && seq == expectedSeq && _latestBuffer != NULL) {
        [_frameCond unlock];
        if (outSeq) *outSeq = seq;
        if (outWasUnchanged) *outWasUnchanged = YES;
        return NULL;
    }
    CVPixelBufferRef retained = _latestBuffer ? CVPixelBufferRetain(_latestBuffer) : NULL;
    [_frameCond unlock];

    if (outSeq) *outSeq = seq;
    if (outWasUnchanged) *outWasUnchanged = NO;
    if (!retained) return NULL;

    CGImageRef img = createSRGBCGImageFromBGRAPixelBuffer(retained);
    CVPixelBufferRelease(retained);
    return img;
}

// Event-driven post-action freshness barrier: wakes IMMEDIATELY the millisecond ScreenCaptureKit
// delivers a new damage frame whose perceptual hash differs from the pre-action frame (often 16-50ms).
// Never returns a stale pre-action buffer; returns NULL on timeout so caller takes an authoritative
// one-shot SCScreenshotManager snapshot.
- (CGImageRef)copyFreshImageAfterActionWithBudgetMs:(int32_t)budgetMs outSeq:(uint64_t *)outSeq {
    os_unfair_lock_lock(&sActionEpochLock);
    uint64_t startSeq = sActionStartSeq;
    uint64_t startHash = sActionStartHash;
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
    // For clicks/keys/scrolls, require frames composited AFTER mouse-up/key-up (endAt) so we never
    // return a mid-click frame; for open_app/open_url, window paint may finish right before endAt.
    CFAbsoluteTime minFrameAt = (expectWin != 0) ? startAt : endAt;
    double budgetSec = (double)(budgetMs > 40 ? (budgetMs < 1500 ? budgetMs : 1500) : 240) / 1000.0;
    CFAbsoluteTime deadline = now + budgetSec;

    CVPixelBufferRef retained = NULL;
    uint64_t pickedSeq = 0;

    [_frameCond lock];
    while (self.running) {
        BOOL hasNewerSeq = (_latestBuffer != NULL && _latestSeq > startSeq && _latestFrameAt >= minFrameAt);
        BOOL hashChanged = (startHash != 0 && _latestHash != 0 && _latestHash != startHash);
        // Immediate wake when a genuine post-action visual change arrives (0 wasted delay!)
        if (hasNewerSeq && hashChanged) {
            retained = CVPixelBufferRetain(_latestBuffer);
            pickedSeq = _latestSeq;
            break;
        }
        // If we had no pre-action hash (stream just started), accept any frame arriving after action end
        if (hasNewerSeq && startHash == 0 && _latestFrameAt >= endAt) {
            retained = CVPixelBufferRetain(_latestBuffer);
            pickedSeq = _latestSeq;
            break;
        }
        CFAbsoluteTime cur = CFAbsoluteTimeGetCurrent();
        if (cur >= deadline) {
            break;
        }
        NSDate *waitUntil = [NSDate dateWithTimeIntervalSinceReferenceDate:deadline];
        [_frameCond waitUntilDate:waitUntil];
    }
    [_frameCond unlock];

    if (outSeq) *outSeq = pickedSeq;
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
        [[HaloStreamFrameCache shared] snapshotSeq:&seq hash:&hash];
        CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
        os_unfair_lock_lock(&sActionEpochLock);
        sActionStartSeq = seq;
        sActionStartHash = hash;
        sActionStartAt = now;
        sActionEndAt = 0.0;
        sActionExpectWindowChange = expect_window_change;
        os_unfair_lock_unlock(&sActionEpochLock);
    }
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

char *halo_capture_probe_json(int32_t exclude_pid, int32_t cursor_pid) {
    @autoreleasepool {
        halo_ensure_windows_shareable();
        NSLock *lock = haloCaptureLock();
        [lock lock];
        BOOL lockHeld = YES;
        @try {
            NSError *contentErr = nil;
            BOOL contentTimedOut = NO;
            SCShareableContent *content = fetchShareableContentCached(YES, &contentErr, &contentTimedOut);
            if (!content || content.displays.count == 0) {
                return copyJsonCString(@{
                    @"ok": @NO,
                    @"width": @(0),
                    @"height": @(0),
                    @"errorCode": classifySckErrorCode(contentErr, contentTimedOut),
                    @"error": contentTimedOut
                        ? @"SCShareableContent timed out"
                        : (contentErr ? (contentErr.localizedDescription ?: @"No shareable displays") : @"No shareable displays"),
                });
            }

            BOOL recordingActive = NO;
            NSMutableArray<SCWindow *> *excluded = buildExcludedCaptureWindows(
                content,
                (pid_t)exclude_pid,
                (pid_t)cursor_pid,
                &recordingActive
            );
            SCDisplay *firstDisplay = content.displays.firstObject;
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:firstDisplay
                                                              excludingWindows:excluded];

            NSError *capErr = nil;
            BOOL capTimedOut = NO;
            CGImageRef img = captureOneShotImage(filter, 320, 240, NO, &capErr, &capTimedOut);
            size_t w = 0, h = 0;
            if (img) {
                w = CGImageGetWidth(img);
                h = CGImageGetHeight(img);
                CGImageRelease(img);
            }

            BOOL ok = (w > 0 && h > 0);
            return copyJsonCString(@{
                @"ok": @(ok),
                @"width": @(w),
                @"height": @(h),
                @"recordingActive": @(recordingActive),
                @"excludedWindowCount": @(excluded.count),
                @"errorCode": ok ? @"" : classifySckErrorCode(capErr, capTimedOut),
                @"error": ok ? @"" : (capTimedOut ? @"Capture timed out" : (capErr ? (capErr.localizedDescription ?: @"") : @"")),
            });
        } @finally {
            [lock unlock];
        }
    }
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
    int32_t fresh_wait_budget_ms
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

            // Thread-safe CoreGraphics display bounds (top-left origin, logical points)
            NSArray<SCDisplay *> *sortedDisplays = [content.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
                CGRect ra = CGDisplayBounds(a.displayID);
                CGRect rb = CGDisplayBounds(b.displayID);
                BOOL aHas = CGRectContainsPoint(ra, cursorCg);
                BOOL bHas = CGRectContainsPoint(rb, cursorCg);
                if (aHas != bHas) return aHas ? NSOrderedAscending : NSOrderedDescending;
                return NSOrderedSame;
            }];

            NSUInteger totalDisplays = sortedDisplays.count;
            if (cursor_only && totalDisplays > 1) {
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
                cursorFlags[idx] = CGRectContainsPoint(bounds, cursorCg) || (totalDisplays <= 1 && idx == 0);
            }

            // Phase 1 (under lock): acquire raw CGImageRefs (fast stream path for single screen,
            // parallel GCD dispatch_apply for multi-monitor one-shot captures).
            if (screenCount == 1) {
                SCDisplay *display = sortedDisplays[0];
                CGRect bounds = screenBounds[0];
                NSInteger targetW = 1280, targetH = 800;
                pickAlignedResolution(bounds.size.width, bounds.size.height, maxW, aspect_align != 0, &targetW, &targetH);
                SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                                  excludingWindows:excluded];
                CGImageRef capturedImg = NULL;

                if (use_stream_cache && cursor_only) {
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
                            capturedImg = [cache copyFreshImageAfterActionWithBudgetMs:fresh_wait_budget_ms
                                                                                outSeq:&seq];
                            if (capturedImg) {
                                cache.lastReadSeq = seq;
                            }
                        } else {
                            BOOL streamUnchanged = NO;
                            uint64_t checkSeq = (skip_if_unchanged != 0 && prev_frame_hash != 0) ? cache.lastReadSeq : 0;
                            capturedImg = [cache copyLatestImageWithSeq:&seq
                                                      unchangedSinceSeq:checkSeq
                                                        outWasUnchanged:&streamUnchanged];
                            if (streamUnchanged) {
                                earlyUnchanged = YES;
                                earlyUnchangedHash = prev_frame_hash;
                            } else if (capturedImg) {
                                cache.lastReadSeq = seq;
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
                    if (err) lastCapErr = err;
                    if (timedOut) lastCapTimedOut = YES;
                }
                rawImages[0] = capturedImg;
            } else {
                // Multi-monitor parallel acquisition via GCD concurrent queue
                os_unfair_lock errLock = OS_UNFAIR_LOCK_INIT;
                os_unfair_lock *errLockPtr = &errLock;
                dispatch_queue_t qCap = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
                dispatch_apply(screenCount, qCap, ^(size_t idx) {
                    @autoreleasepool {
                        SCDisplay *display = sortedDisplays[idx];
                        CGRect bounds = screenBounds[idx];
                        NSInteger targetW = 1280, targetH = 800;
                        pickAlignedResolution(bounds.size.width, bounds.size.height, maxW, aspect_align != 0, &targetW, &targetH);
                        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                                          excludingWindows:excluded];
                        NSError *err = nil;
                        BOOL timedOut = NO;
                        CGImageRef img = captureOneShotImage(filter, targetW, targetH, show_cursor != 0, &err, &timedOut);
                        rawImages[idx] = img;
                        if (err || timedOut) {
                            os_unfair_lock_lock(errLockPtr);
                            if (err) lastCapErr = err;
                            if (timedOut) lastCapTimedOut = YES;
                            os_unfair_lock_unlock(errLockPtr);
                        }
                    }
                });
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

            return copyJsonCString(@{
                @"ok": @YES,
                @"unchanged": @NO,
                @"frameHash": [NSString stringWithFormat:@"%llu", (unsigned long long)primaryFrameHash],
                @"recordingActive": @(recordingActive),
                @"excludedWindowCount": @(excludedCount),
                @"captureMs": @((NSInteger)llround(elapsedMs)),
                @"screens": captured,
                @"cursorX": @(cursorCg.x),
                @"cursorY": @(cursorCg.y),
                @"activeSystemOverlays": activeOverlays,
            });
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

// ============================================================================
// 4. Active System Input Method (TIS) & Hanzi-to-Pinyin Conversion (ICU)
// ============================================================================

static NSDictionary *readActiveImeDictOnMain(void) {
    TISInputSourceRef src = TISCopyCurrentKeyboardInputSource();
    if (!src) return nil;

    NSString *srcId = (__bridge NSString *)TISGetInputSourceProperty(src, kTISPropertyInputSourceID) ?: @"";
    NSString *name = (__bridge NSString *)TISGetInputSourceProperty(src, kTISPropertyLocalizedName) ?: srcId;
    NSString *srcType = (__bridge NSString *)TISGetInputSourceProperty(src, kTISPropertyInputSourceType) ?: @"";
    NSArray *langs = (__bridge NSArray *)TISGetInputSourceProperty(src, kTISPropertyInputSourceLanguages);
    NSString *primaryLang = (langs.count > 0 && [langs[0] isKindOfClass:[NSString class]]) ? (NSString *)langs[0] : @"";

    BOOL isLayout = [srcType isEqualToString:(__bridge NSString *)kTISTypeKeyboardLayout];
    NSString *lowerId = [srcId lowercaseString];
    NSString *lowerName = [name lowercaseString];

    BOOL isNonPinyinCn = [lowerId containsString:@"shuangpin"]
        || [lowerId containsString:@"wubi"]
        || [lowerId containsString:@".wbx"]
        || [lowerId containsString:@".wbh"]
        || [lowerId containsString:@"cangjie"]
        || [lowerId containsString:@"sucheng"]
        || [lowerId containsString:@"zhuyin"]
        || [lowerId containsString:@"stroke"]
        || [lowerId containsString:@"handwriting"]
        || [lowerId containsString:@"trackpad"]
        || [lowerName containsString:@"双拼"]
        || [lowerName containsString:@"五笔"]
        || [lowerName containsString:@"手写"]
        || [lowerName containsString:@"笔画"]
        || [lowerName containsString:@"注音"]
        || [lowerName containsString:@"仓颉"];

    BOOL isPinyin = !isLayout && !isNonPinyinCn && (
        [lowerId isEqualToString:@"com.apple.inputmethod.scim.itabc"]
        || [lowerId hasPrefix:@"com.apple.inputmethod.tcim.pinyin"]
        || [lowerId containsString:@"pinyin"]
        || [lowerId containsString:@"wetype"]
        || [lowerId containsString:@"sogou"]
        || [lowerId containsString:@"baidu.inputmethod"]
        || [lowerId containsString:@"iflytek"]
        || [lowerId containsString:@"qqinput"]
        || [lowerName containsString:@"拼音"]
        || [lowerName containsString:@"pinyin"]
    );

    BOOL isCjk = !isLayout && (
        isPinyin
        || [primaryLang hasPrefix:@"zh"]
        || [primaryLang hasPrefix:@"ja"]
        || [primaryLang hasPrefix:@"ko"]
        || [lowerId containsString:@".scim."]
        || [lowerId containsString:@".tcim."]
        || [lowerId containsString:@"kotoeri"]
        || [lowerId containsString:@"japanese"]
        || [lowerId containsString:@"korean"]
    );

    NSDictionary *result = @{
        @"id": srcId,
        @"name": name,
        @"lang": primaryLang,
        @"isLayout": @(isLayout),
        @"isPinyin": @(isPinyin),
        @"isCjk": @(isCjk),
    };
    CFRelease(src);
    return result;
}

char *halo_active_ime_json(void) {
    @autoreleasepool {
        __block NSDictionary *info = nil;
        if ([NSThread isMainThread]) {
            info = readActiveImeDictOnMain();
        } else {
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            dispatch_async(dispatch_get_main_queue(), ^{
                @autoreleasepool {
                    info = readActiveImeDictOnMain();
                }
                dispatch_semaphore_signal(sem);
            });
            long waitRes = dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(120 * NSEC_PER_MSEC)));
            if (waitRes != 0) {
                return NULL;
            }
        }
        return copyJsonCString(info);
    }
}

char *halo_hanzi_to_pinyin_utf8(const char *utf8) {
    @autoreleasepool {
        if (!utf8) return NULL;
        NSString *input = [NSString stringWithUTF8String:utf8];
        if (!input || input.length == 0) return NULL;

        NSMutableString *buf = [input mutableCopy];
        CFStringTransform((__bridge CFMutableStringRef)buf, NULL, kCFStringTransformToLatin, false);
        // Normalize to NFC so accented ü forms (ǖ/ǘ/ǚ/ǜ/ü) convert cleanly to 'v' before stripping tone marks.
        NSString *nfc = [buf precomposedStringWithCanonicalMapping];
        NSMutableString *vBuf = [nfc mutableCopy];
        for (NSString *uForm in @[@"ü", @"ǖ", @"ǘ", @"ǚ", @"ǜ", @"Ü", @"Ǖ", @"Ǘ", @"Ǚ", @"Ǜ"]) {
            [vBuf replaceOccurrencesOfString:uForm withString:@"v" options:0 range:NSMakeRange(0, vBuf.length)];
        }
        CFStringTransform((__bridge CFMutableStringRef)vBuf, NULL, kCFStringTransformStripCombiningMarks, false);

        // Emit compact lowercase ASCII pinyin letters (e.g. "nihao") so Space commits the full phrase via IME.
        NSString *lower = [vBuf lowercaseString];
        NSMutableString *out = [NSMutableString stringWithCapacity:lower.length];
        for (NSUInteger i = 0; i < lower.length; i++) {
            unichar c = [lower characterAtIndex:i];
            if (c >= 'a' && c <= 'z') {
                [out appendFormat:@"%c", (char)c];
            }
        }
        const char *cstr = [out UTF8String];
        if (!cstr) return NULL;
        return strdup(cstr);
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
