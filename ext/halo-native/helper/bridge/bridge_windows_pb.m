#import "bridge_common.h"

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
                [lowerBid isEqualToString:@"com.apple.screencaptureui"] ||
                [lowerBid isEqualToString:@"com.apple.controls.screenshot"] ||
                [lowerBid isEqualToString:@"com.apple.screenshot.launcher"] ||
                [lowerBid isEqualToString:@"com.apple.spotlight"] ||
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

NSLock *haloPasteboardLock(void) {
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

