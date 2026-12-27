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


void haloResetActionEpochSeqs(void) {
    os_unfair_lock_lock(&sActionEpochLock);
    sActionStartSeq = 0;
    sActionStartHash = 0;
    sActionStartRoiHash = 0;
    os_unfair_lock_unlock(&sActionEpochLock);
}

@implementation HaloStreamFrameCache (FreshFrames)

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


