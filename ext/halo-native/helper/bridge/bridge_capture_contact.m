#import "bridge_common.h"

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

NSArray<NSDictionary *> *collectProtectedWindowsOnScreens(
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

