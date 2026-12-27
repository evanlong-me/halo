#import "bridge_common.h"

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

