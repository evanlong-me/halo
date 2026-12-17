// Minimal in-process macOS Objective-C bridge compiled into `libhalo_macos_bridge.a`.
// Linked statically into `halo-native` (zero subprocess spawn, zero disk extraction):
//   1. AVFoundation microphone TCC status & native permission prompt
//   2. ScreenCaptureKit zero-disk-IO multi-monitor capture (thread-safe CoreGraphics bounds,
//      no AppKit main-thread dependency, automatically excludes Halo's own windows)

#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Carbon/Carbon.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <math.h>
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
// 2. ScreenCaptureKit Zero-Disk-IO Multi-Monitor Capture (In-Process)
// ============================================================================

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

static CGPoint currentCursorCGPoint(void) {
    CGEventRef ev = CGEventCreate(NULL);
    if (!ev) return CGPointZero;
    CGPoint pt = CGEventGetLocation(ev);
    CFRelease(ev);
    return pt;
}

static NSMutableArray<SCWindow *> *buildExcludedHaloWindows(SCShareableContent *content, pid_t excludePid) {
    NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
    for (SCWindow *win in content.windows) {
        SCRunningApplication *owner = win.owningApplication;
        if (!owner) continue;
        NSString *bid = owner.bundleIdentifier ?: @"";
        NSString *name = owner.applicationName ?: @"";
        if ([bid isEqualToString:@"me.evanlong.halo"] ||
            (excludePid > 0 && owner.processID == excludePid) ||
            [name isEqualToString:@"halo-cursor"]) {
            [excluded addObject:win];
        }
    }
    return excluded;
}

static SCShareableContent *fetchShareableContent(NSError **outErr) {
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
    dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));
    if (outErr) *outErr = err;
    return result;
}

char *halo_capture_probe_json(int32_t exclude_pid) {
    @autoreleasepool {
        NSError *contentErr = nil;
        SCShareableContent *content = fetchShareableContent(&contentErr);
        if (!content || content.displays.count == 0) {
            return copyJsonCString(@{
                @"ok": @NO,
                @"width": @(0),
                @"height": @(0),
                @"error": contentErr ? (contentErr.localizedDescription ?: @"No shareable displays") : @"No shareable displays",
            });
        }

        NSMutableArray<SCWindow *> *excluded = buildExcludedHaloWindows(content, (pid_t)exclude_pid);
        SCDisplay *firstDisplay = content.displays.firstObject;
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:firstDisplay
                                                          excludingWindows:excluded];
        SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
        cfg.width = 320;
        cfg.height = 240;
        cfg.showsCursor = NO;

        dispatch_semaphore_t capSem = dispatch_semaphore_create(0);
        __block size_t w = 0, h = 0;
        __block NSError *capErr = nil;
        [SCScreenshotManager captureImageWithFilter:filter
                                      configuration:cfg
                                  completionHandler:^(CGImageRef sampleImage, NSError *error) {
            if (sampleImage) {
                w = CGImageGetWidth(sampleImage);
                h = CGImageGetHeight(sampleImage);
            }
            capErr = error;
            dispatch_semaphore_signal(capSem);
        }];
        dispatch_semaphore_wait(capSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC)));

        BOOL ok = (w > 0 && h > 0);
        return copyJsonCString(@{
            @"ok": @(ok),
            @"width": @(w),
            @"height": @(h),
            @"error": capErr ? (capErr.localizedDescription ?: @"") : @"",
        });
    }
}

char *halo_capture_screens_json(
    int32_t max_width,
    double quality,
    int32_t cursor_only,
    int32_t aspect_align,
    int32_t show_cursor,
    int32_t exclude_pid
) {
    @autoreleasepool {
        NSInteger maxW = max_width;
        if (maxW < 320) maxW = 320;
        if (maxW > 2560) maxW = 2560;
        double q = quality;
        if (q < 0.25) q = 0.25;
        if (q > 0.95) q = 0.95;

        NSError *contentErr = nil;
        SCShareableContent *content = fetchShareableContent(&contentErr);
        if (!content || content.displays.count == 0) {
            return NULL;
        }

        NSMutableArray<SCWindow *> *excluded = buildExcludedHaloWindows(content, (pid_t)exclude_pid);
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

        NSMutableArray<NSDictionary *> *captured = [NSMutableArray array];

        for (NSUInteger idx = 0; idx < sortedDisplays.count; idx++) {
            SCDisplay *display = sortedDisplays[idx];
            CGRect bounds = CGDisplayBounds(display.displayID);
            if (bounds.size.width <= 0 || bounds.size.height <= 0) {
                bounds = CGRectMake(display.frame.origin.x, display.frame.origin.y, (CGFloat)display.width, (CGFloat)display.height);
            }
            BOOL isCursorScreen = CGRectContainsPoint(bounds, cursorCg) || (totalDisplays <= 1 && idx == 0);

            NSInteger targetW = 1280, targetH = 800;
            pickAlignedResolution(bounds.size.width, bounds.size.height, maxW, aspect_align != 0, &targetW, &targetH);

            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                              excludingWindows:excluded];
            SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
            cfg.width = (size_t)targetW;
            cfg.height = (size_t)targetH;
            cfg.showsCursor = (show_cursor != 0);

            dispatch_semaphore_t capSem = dispatch_semaphore_create(0);
            __block CGImageRef capturedImg = NULL;
            [SCScreenshotManager captureImageWithFilter:filter
                                          configuration:cfg
                                      completionHandler:^(CGImageRef sampleImage, NSError *error) {
                (void)error;
                if (sampleImage) {
                    capturedImg = CGImageRetain(sampleImage);
                }
                dispatch_semaphore_signal(capSem);
            }];
            dispatch_semaphore_wait(capSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));

            if (!capturedImg) continue;

            NSInteger actualW = (NSInteger)CGImageGetWidth(capturedImg);
            NSInteger actualH = (NSInteger)CGImageGetHeight(capturedImg);
            NSData *jpegData = encodeCGImageAsJPEG(capturedImg, q);
            CGImageRelease(capturedImg);

            if (!jpegData || jpegData.length == 0) continue;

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

            [captured addObject:@{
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
            }];
        }

        if (captured.count == 0) {
            return NULL;
        }

        return copyJsonCString(@{
            @"screens": captured,
            @"cursorX": @(cursorCg.x),
            @"cursorY": @(cursorCg.y),
        });
    }
}

void halo_bridge_free_str(char *ptr) {
    if (ptr) free(ptr);
}

// ============================================================================
// 3. In-Process Frontmost App Query (NSWorkspace — Zero Automation TCC Required)
// ============================================================================

char *halo_frontmost_app_json(void) {
    @autoreleasepool {
        NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
        if (!front) {
            return NULL;
        }
        NSString *appName = front.localizedName ?: @"";
        NSString *bundleId = front.bundleIdentifier ?: @"";
        pid_t pid = front.processIdentifier;
        return copyJsonCString(@{
            @"appName": appName,
            @"bundleId": bundleId,
            @"pid": @(pid),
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
