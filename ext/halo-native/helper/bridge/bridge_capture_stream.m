#import "bridge_common.h"

static os_unfair_lock sActionEpochLock = OS_UNFAIR_LOCK_INIT;
static uint64_t sActionStartSeq = 0;
static uint64_t sActionStartHash = 0;
static uint64_t sActionStartRoiHash = 0;
static double sActionRoiNormX = -1.0;
static double sActionRoiNormY = -1.0;
static CFAbsoluteTime sActionStartAt = 0.0;
static CFAbsoluteTime sActionEndAt = 0.0;
static int32_t sActionExpectWindowChange = 0;

static NSMutableDictionary<NSNumber *, HaloStreamFrameCache *> *haloStreamCacheRegistry(void) {
    static NSMutableDictionary<NSNumber *, HaloStreamFrameCache *> *sMap = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        sMap = [NSMutableDictionary dictionary];
    });
    return sMap;
}

static HaloStreamFrameCache *sPrimaryStreamCache = nil;
static os_unfair_lock sStreamRegistryLock = OS_UNFAIR_LOCK_INIT;

@implementation HaloStreamFrameCache

+ (instancetype)shared {
    os_unfair_lock_lock(&sStreamRegistryLock);
    HaloStreamFrameCache *inst = sPrimaryStreamCache;
    if (!inst) {
        inst = [[HaloStreamFrameCache alloc] init];
        sPrimaryStreamCache = inst;
    }
    os_unfair_lock_unlock(&sStreamRegistryLock);
    return inst;
}

+ (instancetype)cacheForDisplayID:(CGDirectDisplayID)displayID setPrimary:(BOOL)isPrimary {
    NSNumber *key = @(displayID);
    os_unfair_lock_lock(&sStreamRegistryLock);
    NSMutableDictionary<NSNumber *, HaloStreamFrameCache *> *map = haloStreamCacheRegistry();
    HaloStreamFrameCache *inst = map[key];
    if (!inst) {
        inst = [[HaloStreamFrameCache alloc] init];
        map[key] = inst;
    }
    if (isPrimary || !sPrimaryStreamCache) {
        sPrimaryStreamCache = inst;
    }
    os_unfair_lock_unlock(&sStreamRegistryLock);
    return inst;
}

+ (void)stopAllStreams {
    os_unfair_lock_lock(&sStreamRegistryLock);
    NSArray<HaloStreamFrameCache *> *all = [haloStreamCacheRegistry().allValues copy];
    HaloStreamFrameCache *primary = sPrimaryStreamCache;
    [haloStreamCacheRegistry() removeAllObjects];
    sPrimaryStreamCache = nil;
    os_unfair_lock_unlock(&sStreamRegistryLock);
    for (HaloStreamFrameCache *c in all) {
        [c stopStream];
    }
    if (primary && ![all containsObject:primary]) {
        [primary stopStream];
    }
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
    _hasLatestSig = NO;
    _hasBaselineSig = NO;
    _baselineSeq = 0;
    _baselineFrontPid = 0;
    _lastChangeRatio = 0.0;
    _lastMeaningfulChangeAt = 0.0;
    [_frameCond broadcast];
    [_frameCond unlock];
    // Prevent stale pre-restart sequence numbers from stalling post-action frame waits
    os_unfair_lock_lock(&sActionEpochLock);
    sActionStartSeq = 0;
    sActionStartHash = 0;
    sActionStartRoiHash = 0;
    os_unfair_lock_unlock(&sActionEpochLock);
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

- (void)markVisualBaselineWithFrontPid:(pid_t)frontPid {
    [_frameCond lock];
    _baselineSeq = _latestSeq;
    if (_hasLatestSig) {
        memcpy(_baselineSig, _latestSig, kHaloSigLen);
        _hasBaselineSig = YES;
    } else {
        _hasBaselineSig = NO;
    }
    if (frontPid > 0) {
        _baselineFrontPid = frontPid;
    }
    [_frameCond unlock];
}

- (NSDictionary *)snapshotVisualPulseWithFrontPid:(pid_t)frontPid frontApp:(NSString *)frontApp {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    [_frameCond lock];
    BOOL running = self.running;
    uint64_t seq = _latestSeq;
    uint64_t baselineSeq = _baselineSeq;
    CFAbsoluteTime frameAt = _latestFrameAt;
    CFAbsoluteTime lastChangeAt = _lastMeaningfulChangeAt;
    double lastChangeRatio = _lastChangeRatio;
    double driftRatio = (_hasBaselineSig && _hasLatestSig)
        ? computeSignatureDiffRatio(_baselineSig, _latestSig)
        : 0.0;
    pid_t basePid = _baselineFrontPid;
    [_frameCond unlock];

    int64_t frameAgeMs = frameAt > 0.0
        ? (int64_t)llround(fmax(0.0, (now - frameAt) * 1000.0))
        : -1;
    int64_t quietMs = lastChangeAt > 0.0
        ? (int64_t)llround(fmax(0.0, (now - lastChangeAt) * 1000.0))
        : 9999;
    BOOL motionActive = (running && lastChangeAt > 0.0 && (now - lastChangeAt) < 0.42 && lastChangeRatio >= 0.015);
    BOOL frontChanged = (basePid > 0 && frontPid > 0 && frontPid != basePid);
    BOOL sceneShifted = frontChanged || (driftRatio >= 0.24);

    return @{
        @"running": @(running),
        @"seq": @(seq),
        @"baselineSeq": @(baselineSeq),
        @"frameAgeMs": @(frameAgeMs),
        @"quietMs": @(quietMs),
        @"motionActive": @(motionActive),
        @"lastChangeRatio": @(round(lastChangeRatio * 1000.0) / 1000.0),
        @"driftRatio": @(round(driftRatio * 1000.0) / 1000.0),
        @"frontmostApp": frontApp ?: @"",
        @"frontmostPid": @(frontPid),
        @"frontmostChangedSinceBaseline": @(frontChanged),
        @"sceneShifted": @(sceneShifted),
    };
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
        // Unobstructed display filter (`excludingWindows:@[]`) never excludes any window,
        // so the stream stays hot continuously with zero periodic content-filter mutations!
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
    // ScreenCaptureKit's SCStream is damage-driven: when the display is visually static, macOS
    // intentionally delivers no redundant frames while `_latestBuffer` remains 100% current.
    // Never fall back to discrete SCScreenshotManager one-shot captures solely because of age
    // while `self.running` is healthy and no app switch is pending.
    BOOL staleByAge = (!self.running && maxFrameAgeMs > 0 && (ageMs < 0 || ageMs > (int64_t)maxFrameAgeMs));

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
    const double settleQuietSec = (expectWin != 0) ? 0.16 : 0.11;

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
            // Motion-aware settling: let active UI transitions / loading animations finish painting
            // (short quiet settle <= 110..160ms, capped at 360..550ms) so we never feed half-rendered frames!
            CFAbsoluteTime quietElapsed = cur - _latestFrameAt;
            CFAbsoluteTime sinceFirstChange = cur - firstChangeAt;
            BOOL heavyPaint = (_lastChangeRatio >= 0.04);
            CFAbsoluteTime maxSettleSec = (expectWin != 0)
                ? 0.55
                : (heavyPaint ? 0.36 : 0.20);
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
    uint8_t newSig[kHaloSigLen];
    memset(newSig, 0, sizeof(newSig));
    uint64_t frameHash = computeBGRAPixelBufferHashAndSig(pix, newSig);
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();

    [_frameCond lock];
    double stepDiff = _hasLatestSig ? computeSignatureDiffRatio(_latestSig, newSig) : 0.0;
    if (_latestBuffer) {
        CVPixelBufferRelease(_latestBuffer);
    }
    _latestBuffer = pix;
    _latestSeq += 1;
    _latestHash = frameHash;
    memcpy(_latestSig, newSig, kHaloSigLen);
    _hasLatestSig = YES;
    _latestFrameAt = now;
    _lastChangeRatio = stepDiff;
    if (stepDiff >= 0.015) {
        _lastMeaningfulChangeAt = now;
    }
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
        haloInvalidateCachedShareableContent();
    }
}


void halo_capture_stream_stop(void) {
    @autoreleasepool {
        NSLock *lock = haloCaptureLock();
        [lock lock];
        [HaloStreamFrameCache stopAllStreams];
        [lock unlock];
    }
}

void halo_capture_stream_mark_baseline(void) {
    @autoreleasepool {
        NSRunningApplication *frontApp = [[NSWorkspace sharedWorkspace] frontmostApplication];
        pid_t frontPid = frontApp ? frontApp.processIdentifier : 0;
        [[HaloStreamFrameCache shared] markVisualBaselineWithFrontPid:frontPid];
    }
}

char *halo_capture_stream_pulse_json(void) {
    @autoreleasepool {
        NSRunningApplication *frontApp = [[NSWorkspace sharedWorkspace] frontmostApplication];
        pid_t frontPid = frontApp ? frontApp.processIdentifier : 0;
        NSString *frontName = frontApp.localizedName ?: @"";
        NSDictionary *pulse = [[HaloStreamFrameCache shared] snapshotVisualPulseWithFrontPid:frontPid
                                                                                    frontApp:frontName];
        return copyJsonCString(pulse);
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

