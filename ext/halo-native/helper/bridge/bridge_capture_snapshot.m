#import "bridge_common.h"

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

static NSArray<NSDictionary *> *collectProtectedWindowsOnScreens(
    const CGRect *screenBounds,
    NSUInteger screenCount,
    pid_t selfPid,
    pid_t cursorPid
) {
    if (!screenBounds || screenCount == 0) return @[];
    CFArrayRef cfList = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID
    );
    if (!cfList) return @[];
    NSArray *winList = CFBridgingRelease(cfList);
    NSMutableArray<NSDictionary *> *protectedList = [NSMutableArray array];
    NSMutableSet<NSString *> *seenKeys = [NSMutableSet set];

    for (NSDictionary *info in winList) {
        NSNumber *sharingNum = info[(NSString *)kCGWindowSharingState];
        if (!sharingNum || sharingNum.intValue != kCGWindowSharingNone) continue;

        NSNumber *pidNum = info[(NSString *)kCGWindowOwnerPID];
        if (!pidNum || pidNum.intValue <= 0) continue;
        pid_t pid = (pid_t)pidNum.intValue;
        if ((selfPid > 0 && pid == selfPid) || (cursorPid > 0 && pid == cursorPid)) continue;

        NSNumber *alphaNum = info[(NSString *)kCGWindowAlpha];
        if (alphaNum && alphaNum.doubleValue < 0.05) continue;

        NSDictionary *boundsDict = info[(NSString *)kCGWindowBounds];
        CGRect rect = CGRectZero;
        if (!boundsDict || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
            continue;
        }
        // Ignore tiny 1x1 helper/anchor windows (e.g. Bob/IME/status probes)
        if (rect.size.width < 80.0 || rect.size.height < 60.0) continue;

        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        NSString *ownerName = info[(NSString *)kCGWindowOwnerName];
        NSString *appName = app.localizedName ?: ([ownerName isKindOfClass:[NSString class]] ? ownerName : @"");
        NSString *bundleId = app.bundleIdentifier ?: @"";
        NSString *lowerBid = bundleId.lowercaseString;
        NSString *lowerName = appName.lowercaseString;

        if ([lowerName isEqualToString:@"halo-cursor"]
            || [lowerBid isEqualToString:@"me.evanlong.halo"]
            || [lowerBid isEqualToString:@"com.apple.screencaptureui"]
            || [lowerBid isEqualToString:@"com.apple.windowmanager"]
            || [lowerBid isEqualToString:@"com.apple.wallpaper"]
            || [lowerBid isEqualToString:@"com.apple.dock"]
            || [lowerName isEqualToString:@"window server"]) {
            continue;
        }

        // Find the display with the largest overlap
        NSUInteger bestIdx = 0;
        CGFloat bestArea = -1.0;
        CGRect bestInter = CGRectZero;
        for (NSUInteger i = 0; i < screenCount; i++) {
            CGRect inter = CGRectIntersection(screenBounds[i], rect);
            CGFloat area = CGRectIsNull(inter) ? 0.0 : (inter.size.width * inter.size.height);
            if (area > bestArea) {
                bestArea = area;
                bestIdx = i;
                bestInter = inter;
            }
        }
        if (bestArea <= 0.0) continue;

        CGRect disp = screenBounds[bestIdx];
        double dw = fmax(1.0, disp.size.width);
        double dh = fmax(1.0, disp.size.height);
        NSInteger normX1 = (NSInteger)llround(fmax(0.0, fmin(1000.0, ((bestInter.origin.x - disp.origin.x) / dw) * 1000.0)));
        NSInteger normY1 = (NSInteger)llround(fmax(0.0, fmin(1000.0, ((bestInter.origin.y - disp.origin.y) / dh) * 1000.0)));
        NSInteger normX2 = (NSInteger)llround(fmax(0.0, fmin(1000.0, ((CGRectGetMaxX(bestInter) - disp.origin.x) / dw) * 1000.0)));
        NSInteger normY2 = (NSInteger)llround(fmax(0.0, fmin(1000.0, ((CGRectGetMaxY(bestInter) - disp.origin.y) / dh) * 1000.0)));
        if (normX2 <= normX1 || normY2 <= normY1) continue;

        NSString *winName = info[(NSString *)kCGWindowName];
        NSString *title = [winName isKindOfClass:[NSString class]] ? winName : @"";
        NSString *dedupKey = [NSString stringWithFormat:@"%d:%ld:%ld:%ld:%ld", pid, (long)normX1, (long)normY1, (long)normX2, (long)normY2];
        if ([seenKeys containsObject:dedupKey]) continue;
        [seenKeys addObject:dedupKey];

        [protectedList addObject:@{
            @"appName": appName.length > 0 ? appName : bundleId,
            @"bundleId": bundleId,
            @"windowTitle": title,
            @"pid": @(pid),
            @"screenIndex": @(bestIdx + 1),
            @"logicalX": @(rect.origin.x),
            @"logicalY": @(rect.origin.y),
            @"logicalWidth": @(rect.size.width),
            @"logicalHeight": @(rect.size.height),
            @"normX1": @(normX1),
            @"normY1": @(normY1),
            @"normX2": @(normX2),
            @"normY2": @(normY2),
        }];
        if (protectedList.count >= 6) break;
    }

    return protectedList;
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
    (void)cursor_only;
    (void)prev_frame_hash;
    (void)skip_if_unchanged;
    (void)compose_multi_display;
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
            SCShareableContent *content = fetchShareableContentCached(NO, &contentErr, &contentTimedOut);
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

            BOOL recordingActive = detectRecordingActive(content);
            CGPoint cursorCg = currentCursorCGPoint();

            // Always capture EVERY connected display completely (zero hiding, zero cropping,
            // zero excluded windows), placing the display holding the cursor first.
            NSArray<SCDisplay *> *sortedDisplays = [content.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
                CGRect ra = CGDisplayBounds(a.displayID);
                CGRect rb = CGDisplayBounds(b.displayID);
                BOOL aHas = CGRectContainsPoint(ra, cursorCg);
                BOOL bHas = CGRectContainsPoint(rb, cursorCg);
                if (aHas != bHas) return aHas ? NSOrderedAscending : NSOrderedDescending;
                return NSOrderedSame;
            }];

            NSUInteger totalDisplays = sortedDisplays.count;
            NSUInteger screenCount = totalDisplays;
            CGImageRef *rawImages = (CGImageRef *)calloc(screenCount, sizeof(CGImageRef));
            CGRect *screenBounds = (CGRect *)calloc(screenCount, sizeof(CGRect));
            BOOL *cursorFlags = (BOOL *)calloc(screenCount, sizeof(BOOL));
            __block NSError *lastCapErr = nil;
            __block BOOL lastCapTimedOut = NO;
            uint64_t primaryFrameHash = 0;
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
                cursorFlags[idx] = CGRectContainsPoint(bounds, cursorCg) || (totalDisplays <= 1 && idx == 0);
            }

            // Phase 1 (under lock): acquire raw full-screen CGImageRefs from persistent per-display
            // 30fps SCStreams with ZERO excluded windows (`excludingWindows:@[]`).
            os_unfair_lock errLock = OS_UNFAIR_LOCK_INIT;
            os_unfair_lock *errLockPtr = &errLock;
            __block NSString *primarySource = @"oneshot";
            __block BOOL primaryChanged = YES;
            __block BOOL primaryRoiChanged = NO;
            __block int64_t primaryAgeMs = 0;
            dispatch_queue_t qCap = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);

            void (^captureDisplayAt)(size_t) = ^(size_t idx) {
                @autoreleasepool {
                    SCDisplay *display = sortedDisplays[idx];
                    CGRect bounds = screenBounds[idx];
                    CGFloat backingScale = displayBackingScaleFactor(display.displayID, bounds.size.width);
                    NSInteger targetW = 1280, targetH = 800;
                    pickAlignedResolution(bounds.size.width, bounds.size.height, backingScale, maxW, aspect_align != 0, &targetW, &targetH);
                    // Unobstructed full-display filter: ZERO excluded windows, ZERO shielding
                    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                                                      excludingWindows:@[]];
                    if ([filter respondsToSelector:@selector(setIncludeMenuBar:)]) {
                        [filter setValue:@YES forKey:@"includeMenuBar"];
                    }
                    CGImageRef img = NULL;
                    NSError *err = nil;
                    BOOL timedOut = NO;

                    if (use_stream_cache) {
                        HaloStreamFrameCache *cache = [HaloStreamFrameCache cacheForDisplayID:display.displayID setPrimary:(idx == 0)];
                        NSError *streamErr = nil;
                        BOOL streamReady = [cache ensureRunningForDisplay:display
                                                                   filter:filter
                                                                    width:targetW
                                                                   height:targetH
                                                               showCursor:(show_cursor != 0)
                                                                    error:&streamErr];
                        if (streamReady) {
                            uint64_t seq = 0;
                            if (idx == 0 && require_fresh_after_action != 0) {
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
                                    primarySource = chg ? @"scstream_fresh" : @"scstream_live";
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
                                    if (idx == 0) {
                                        primaryAgeMs = age;
                                        primarySource = @"scstream_live";
                                    }
                                }
                            }
                        } else if (streamErr) {
                            err = streamErr;
                        }
                    }

                    if (!img) {
                        img = captureOneShotImage(filter, targetW, targetH, show_cursor != 0, &err, &timedOut);
                        if (idx == 0 && img) {
                            primarySource = use_stream_cache ? @"oneshot_fallback" : @"oneshot";
                            primaryAgeMs = 0;
                        }
                    }
                    rawImages[idx] = img;
                    if (err || timedOut) {
                        os_unfair_lock_lock(errLockPtr);
                        if (err) lastCapErr = err;
                        if (timedOut) lastCapTimedOut = YES;
                        os_unfair_lock_unlock(errLockPtr);
                    }
                }
            };

            if (screenCount == 1) {
                captureDisplayAt(0);
            } else {
                dispatch_apply(screenCount, qCap, captureDisplayAt);
            }

            if (rawImages[0]) {
                primaryFrameHash = computeCGImageFrameHash(rawImages[0]);
                frameSource = primarySource;
                screenChangedFlag = primaryChanged;
                roiChangedFlag = primaryRoiChanged;
                frameAgeMs = primaryAgeMs;
            }

            // Anchor visual baseline on the exact live frame handed to the brain so zero-encode
            // `halo_capture_stream_pulse_json()` can measure real-time scene drift immediately!
            NSRunningApplication *baselineFront = [[NSWorkspace sharedWorkspace] frontmostApplication];
            pid_t baselineFrontPid = baselineFront ? baselineFront.processIdentifier : 0;
            NSString *baselineFrontName = baselineFront.localizedName ?: @"";
            HaloStreamFrameCache *primaryCache = [HaloStreamFrameCache shared];
            NSDictionary *streamPulseAtCapture = [primaryCache snapshotVisualPulseWithFrontPid:baselineFrontPid
                                                                                      frontApp:baselineFrontName];
            [primaryCache markVisualBaselineWithFrontPid:baselineFrontPid];

            NSArray<NSDictionary *> *protectedWindows = collectProtectedWindowsOnScreens(
                screenBounds,
                screenCount,
                (pid_t)exclude_pid,
                (pid_t)cursor_pid
            );

            // Release capture lock BEFORE CPU-intensive parallel JPEG/Base64 encoding!
            [lock unlock];
            lockHeld = NO;

            // Phase 2 (off-lock, multi-threaded): encode all display JPEGs + Base64 in parallel
            dispatch_queue_t qWork = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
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
                    @"excludedWindowCount": @(0),
                    @"captureMs": @((NSInteger)llround(elapsedMs)),
                });
            }

            return copyJsonCString(@{
                @"ok": @YES,
                @"unchanged": @NO,
                @"screenChanged": @(screenChangedFlag),
                @"roiChanged": @(roiChangedFlag),
                @"frameSource": frameSource ?: @"scstream_live",
                @"frameAgeMs": @(frameAgeMs),
                @"frameHash": [NSString stringWithFormat:@"%llu", (unsigned long long)primaryFrameHash],
                @"streamSeq": streamPulseAtCapture[@"seq"] ?: @(0),
                @"motionActive": streamPulseAtCapture[@"motionActive"] ?: @NO,
                @"quietMs": streamPulseAtCapture[@"quietMs"] ?: @(0),
                @"lastChangeRatio": streamPulseAtCapture[@"lastChangeRatio"] ?: @(0.0),
                @"recordingActive": @(recordingActive),
                @"excludedWindowCount": @(0),
                @"captureMs": @((NSInteger)llround(elapsedMs)),
                @"screens": captured,
                @"cursorX": @(cursorCg.x),
                @"cursorY": @(cursorCg.y),
                @"activeSystemOverlays": @[],
                @"protectedWindows": protectedWindows ?: @[],
            });
        } @finally {
            if (lockHeld) {
                [lock unlock];
            }
        }
    }
}

