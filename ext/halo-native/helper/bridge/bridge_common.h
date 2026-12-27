#pragma once

#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Carbon/Carbon.h>
#import <CFNetwork/CFNetwork.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreServices/CoreServices.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <SystemConfiguration/SystemConfiguration.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#import <QuickLookUI/QuickLookUI.h>
#import <math.h>
#import <os/lock.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>

enum {
    kHaloSigGridW = 16,
    kHaloSigGridH = 12,
    kHaloSigLen = kHaloSigGridW * kHaloSigGridH,
};

// Shared capture helpers (bridge_capture_common.m)
int32_t halo_ensure_windows_shareable(void);
void haloInvalidateCachedShareableContent(void);
void halo_bridge_free_str(char *ptr);
void haloResetActionEpochSeqs(void);
NSArray<NSDictionary *> *collectProtectedWindowsOnScreens(
    const CGRect *screenBounds,
    NSUInteger screenCount,
    pid_t selfPid,
    pid_t cursorPid
);
NSLock *haloPasteboardLock(void);
NSString *classifySckErrorCode(NSError *err, BOOL timedOut);
uint64_t computeBGRAPixelBufferHashAndSig(CVPixelBufferRef pixelBuffer, uint8_t *outSig);
uint64_t computeBGRAPixelBufferRoiHash(
    CVPixelBufferRef pixelBuffer,
    double normX,
    double normY
);
uint64_t computeCGImageFrameHash(CGImageRef cgImage);
double computeSignatureDiffRatio(const uint8_t *a, const uint8_t *b);
char *copyJsonCString(NSDictionary *dict);
CGImageRef createSRGBCGImageFromBGRAPixelBuffer(CVPixelBufferRef pixelBuffer);
CGPoint currentCursorCGPoint(void);
BOOL detectRecordingActive(SCShareableContent *content);
CGFloat displayBackingScaleFactor(CGDirectDisplayID displayID, CGFloat logicalW);
NSData *encodeCGImageAsJPEG(CGImageRef cgImage, double quality);
SCShareableContent *fetchShareableContentCached(
    BOOL forceRefresh,
    NSError **outErr,
    BOOL *outTimedOut
);
NSLock *haloCaptureLock(void);
BOOL isAlwaysExcludedRecorderBundle(NSString *lowerBid);
SCStreamConfiguration *makeLowOverheadStreamConfig(
    NSInteger targetW,
    NSInteger targetH,
    BOOL showCursor,
    BOOL forContinuousStream
);
void pickAlignedResolution(
    CGFloat displayW,
    CGFloat displayH,
    CGFloat backingScale,
    NSInteger maxDim,
    BOOL anthropicCap,
    NSInteger *outW,
    NSInteger *outH
);

// Lightweight persistent SCStream frame cache used by Realtime live perception so we avoid
// repeatedly spinning up and tearing down SCScreenshotManager sessions during concurrent recording.
@interface HaloStreamFrameCache : NSObject <SCStreamOutput, SCStreamDelegate> {
    @package
    NSCondition *_frameCond;
    CVPixelBufferRef _latestBuffer;
    uint8_t _latestSig[kHaloSigLen];
    BOOL _hasLatestSig;
    uint8_t _baselineSig[kHaloSigLen];
    BOOL _hasBaselineSig;
    uint64_t _baselineSeq;
    pid_t _baselineFrontPid;
    double _lastChangeRatio;
    CFAbsoluteTime _lastMeaningfulChangeAt;
    uint64_t _latestSeq;
    uint64_t _latestHash;
    uint64_t _lastReadSeq;
    CFAbsoluteTime _latestFrameAt;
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
@property(nonatomic, assign) pid_t lastFilterFrontPid;
@property(nonatomic, assign) CFAbsoluteTime frontmostChangedAt;
@end


@interface HaloStreamFrameCache (BridgeShared)
+ (instancetype)shared;
+ (instancetype)cacheForDisplayID:(CGDirectDisplayID)displayID setPrimary:(BOOL)isPrimary;
+ (void)stopAllStreams;
- (void)clearBufferedFrame;
- (void)snapshotSeq:(uint64_t *)outSeq
               hash:(uint64_t *)outHash
           roiNormX:(double)normX
           roiNormY:(double)normY
            roiHash:(uint64_t *)outRoiHash;
- (void)markVisualBaselineWithFrontPid:(pid_t)frontPid;
- (NSDictionary *)snapshotVisualPulseWithFrontPid:(pid_t)frontPid frontApp:(NSString *)frontApp;
- (CGRect)currentDisplayBounds;
- (void)stopStream;
- (BOOL)ensureRunningForDisplay:(SCDisplay *)display
                         filter:(SCContentFilter *)filter
                          width:(NSInteger)targetW
                         height:(NSInteger)targetH
                     showCursor:(BOOL)showCursor
                          error:(NSError **)outErr;
- (CGImageRef)copyLatestImageWithSeq:(uint64_t *)outSeq
                       outFrameAgeMs:(int64_t *)outFrameAgeMs
                   unchangedSinceSeq:(uint64_t)expectedSeq
                       maxFrameAgeMs:(int32_t)maxFrameAgeMs
                     outWasUnchanged:(BOOL *)outWasUnchanged;
- (CGImageRef)copyFreshImageAfterActionWithBudgetMs:(int32_t)budgetMs
                                             outSeq:(uint64_t *)outSeq
                                   outScreenChanged:(BOOL *)outScreenChanged
                                      outRoiChanged:(BOOL *)outRoiChanged
                                      outFrameAgeMs:(int64_t *)outFrameAgeMs;
- (CGImageRef)copyFreshImageSinceHash:(uint64_t)prevHash
                         waitBudgetMs:(int32_t)budgetMs
                              outHash:(uint64_t *)outHash
                           outChanged:(BOOL *)outChanged;
@end
