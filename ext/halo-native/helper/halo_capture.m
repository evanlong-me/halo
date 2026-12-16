// Native macOS ScreenCaptureKit multi-monitor zero-disk-IO screenshot helper for Halo.
// Usage:
//   halo-capture [--all-screens | --cursor-only] [--max-width 1280] [--quality 0.78]
//                [--aspect-align] [--show-cursor] [--exclude-pid <pid>] [--probe]
// Prints a single JSON object to stdout and exits 0 on success.

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <math.h>
#import <stdio.h>

static void pickAlignedResolution(CGFloat displayW, CGFloat displayH, NSInteger maxDim, BOOL aspectAlign, NSInteger *outW, NSInteger *outH) {
    CGFloat w = fmax(1.0, displayW);
    CGFloat h = fmax(1.0, displayH);
    CGFloat ratio = w / h;

    if (aspectAlign) {
        // Anthropic Computer Use recommended aspect-aligned resolutions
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

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        BOOL cursorOnly = NO;
        BOOL aspectAlign = NO;
        BOOL showCursor = NO;
        BOOL probeOnly = NO;
        NSInteger maxWidth = 1280;
        double quality = 0.78;
        pid_t excludePid = 0;

        for (int i = 1; i < argc; i++) {
            NSString *arg = [NSString stringWithUTF8String:argv[i]];
            if ([arg isEqualToString:@"--cursor-only"]) {
                cursorOnly = YES;
            } else if ([arg isEqualToString:@"--all-screens"]) {
                cursorOnly = NO;
            } else if ([arg isEqualToString:@"--aspect-align"]) {
                aspectAlign = YES;
            } else if ([arg isEqualToString:@"--show-cursor"]) {
                showCursor = YES;
            } else if ([arg isEqualToString:@"--probe"]) {
                probeOnly = YES;
            } else if ([arg isEqualToString:@"--max-width"] && i + 1 < argc) {
                maxWidth = atoi(argv[++i]);
                if (maxWidth < 320) maxWidth = 320;
                if (maxWidth > 2560) maxWidth = 2560;
            } else if ([arg isEqualToString:@"--quality"] && i + 1 < argc) {
                quality = atof(argv[++i]);
                if (quality < 0.25) quality = 0.25;
                if (quality > 0.95) quality = 0.95;
            } else if ([arg isEqualToString:@"--exclude-pid"] && i + 1 < argc) {
                excludePid = (pid_t)atoi(argv[++i]);
            }
        }

        // Ensure AppKit screen info is available without activating UI
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];

        dispatch_semaphore_t contentSem = dispatch_semaphore_create(0);
        __block SCShareableContent *shareableContent = nil;
        __block NSError *contentErr = nil;

        [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                                   onScreenWindowsOnly:YES
                                                     completionHandler:^(SCShareableContent *content, NSError *error) {
            shareableContent = content;
            contentErr = error;
            dispatch_semaphore_signal(contentSem);
        }];

        dispatch_semaphore_wait(contentSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));

        if (!shareableContent || shareableContent.displays.count == 0) {
            NSString *msg = contentErr ? contentErr.localizedDescription : @"No shareable displays available";
            fprintf(stderr, "ERR:%s\n", msg.UTF8String);
            return 2;
        }

        // Build exclude list: all windows from Halo bundle ID, excludePid, or halo-cursor
        NSMutableArray<SCWindow *> *excludedWindows = [NSMutableArray array];
        for (SCWindow *win in shareableContent.windows) {
            SCRunningApplication *owner = win.owningApplication;
            if (!owner) continue;
            NSString *bid = owner.bundleIdentifier ?: @"";
            NSString *name = owner.applicationName ?: @"";
            if ([bid isEqualToString:@"me.evanlong.halo"] ||
                (excludePid > 0 && owner.processID == excludePid) ||
                [name isEqualToString:@"halo-cursor"] ||
                [name isEqualToString:@"halo-capture"]) {
                [excludedWindows addObject:win];
            }
        }

        if (probeOnly) {
            SCDisplay *firstDisplay = shareableContent.displays.firstObject;
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:firstDisplay
                                                              excludingWindows:excludedWindows];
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
            NSDictionary *res = @{
                @"ok": @(ok),
                @"width": @(w),
                @"height": @(h),
                @"error": capErr ? (capErr.localizedDescription ?: @"") : @"",
            };
            NSData *json = [NSJSONSerialization dataWithJSONObject:res options:0 error:nil];
            fwrite(json.bytes, 1, json.length, stdout);
            fputc('\n', stdout);
            fflush(stdout);
            return ok ? 0 : 3;
        }

        // Map CGDirectDisplayID -> NSScreen for exact AppKit <-> CoreGraphics coordinate alignment
        NSArray<NSScreen *> *nsScreens = [NSScreen screens];
        CGFloat primaryH = nsScreens.count > 0 ? nsScreens[0].frame.size.height : 900.0;
        NSMutableDictionary<NSNumber *, NSScreen *> *screenMap = [NSMutableDictionary dictionary];
        for (NSScreen *scr in nsScreens) {
            NSNumber *num = scr.deviceDescription[@"NSScreenNumber"];
            if (num) {
                screenMap[num] = scr;
            }
        }

        NSPoint mouseAppKit = [NSEvent mouseLocation];
        CGFloat cursorCgX = mouseAppKit.x;
        CGFloat cursorCgY = primaryH - mouseAppKit.y;

        // Sort displays so the screen containing the user's cursor is always first
        NSArray<SCDisplay *> *sortedDisplays = [shareableContent.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
            NSScreen *sa = screenMap[@(a.displayID)];
            NSScreen *sb = screenMap[@(b.displayID)];
            BOOL aHas = sa ? NSPointInRect(mouseAppKit, sa.frame) : NO;
            BOOL bHas = sb ? NSPointInRect(mouseAppKit, sb.frame) : NO;
            if (aHas != bHas) return aHas ? NSOrderedAscending : NSOrderedDescending;
            return NSOrderedSame;
        }];

        NSUInteger totalDisplays = sortedDisplays.count;
        if (cursorOnly && totalDisplays > 1) {
            sortedDisplays = @[sortedDisplays.firstObject];
        }

        NSMutableArray<NSDictionary *> *captured = [NSMutableArray array];

        for (NSUInteger idx = 0; idx < sortedDisplays.count; idx++) {
            SCDisplay *display = sortedDisplays[idx];
            NSScreen *nsScr = screenMap[@(display.displayID)];
            BOOL isCursorScreen = nsScr ? NSPointInRect(mouseAppKit, nsScr.frame) : (idx == 0);

            CGFloat logicalOriginX = nsScr ? nsScr.frame.origin.x : display.frame.origin.x;
            CGFloat logicalOriginY = nsScr ? (primaryH - (nsScr.frame.origin.y + nsScr.frame.size.height)) : display.frame.origin.y;
            CGFloat logicalWidth = nsScr ? nsScr.frame.size.width : (CGFloat)display.width;
            CGFloat logicalHeight = nsScr ? nsScr.frame.size.height : (CGFloat)display.height;

            NSInteger targetW = 1280, targetH = 800;
            pickAlignedResolution(logicalWidth, logicalHeight, maxWidth, aspectAlign, &targetW, &targetH);

            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                              excludingWindows:excludedWindows];
            SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
            cfg.width = (size_t)targetW;
            cfg.height = (size_t)targetH;
            cfg.showsCursor = showCursor;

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
            NSData *jpegData = encodeCGImageAsJPEG(capturedImg, quality);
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
                @"logicalOriginX": @(logicalOriginX),
                @"logicalOriginY": @(logicalOriginY),
                @"logicalWidth": @(logicalWidth),
                @"logicalHeight": @(logicalHeight),
            }];
        }

        if (captured.count == 0) {
            fprintf(stderr, "ERR:Failed to capture any display\n");
            return 4;
        }

        NSDictionary *result = @{
            @"screens": captured,
            @"cursorX": @(cursorCgX),
            @"cursorY": @(cursorCgY),
        };
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        fwrite(json.bytes, 1, json.length, stdout);
        fputc('\n', stdout);
        fflush(stdout);
        return 0;
    }
}
