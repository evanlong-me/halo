#import "bridge_common.h"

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

