#pragma once

#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <stdio.h>

static const int64_t kHaloSyntheticEventTag = 0x48414C4F53594E54LL;
static const CGFloat kWindowWidth = 480.0;
static const CGFloat kWindowHeight = 112.0;
static const CGFloat kHotspotX = 44.0;
static const CGFloat kHotspotY = 48.0;

#define MAX_RIPPLES 6
#define MAX_TRAIL_POINTS 48
#define MAX_TRACE_POINTS 2048
#define MAX_COMMITTED_STROKES 32
#define MAX_SCREEN_NOTES 16
static const NSTimeInterval kRippleDuration = 0.34;
static const NSTimeInterval kClickPressDuration = 0.15;
static const NSTimeInterval kTrailLifetime = 0.19;
static const NSTimeInterval kScrollEffectDuration = 0.44;
static const NSTimeInterval kDragTrailFadeDuration = 0.28;
static const NSTimeInterval kAnnotationFadeDuration = 1.15;
static const NSTimeInterval kAnnotationFastFadeDuration = 0.26;
static const NSTimeInterval kAnnotationFifoStaggerSec = 0.55;
static const CGFloat kGlassNoteCornerRadius = 16.0;
static const CGFloat kGlassNotePadding = 16.0;

typedef NS_ENUM(NSInteger, HaloVisualMode) {
    HaloVisualModePointer = 0,
    HaloVisualModeWaveform = 1,
    HaloVisualModeSpinner = 2,
    HaloVisualModeLive = 3,
};

typedef NS_ENUM(NSInteger, HaloCirclePhase) {
    HaloCirclePhaseNone = 0,
    HaloCirclePhaseSwoop = 1,   // Bezier arc flying to circle start point
    HaloCirclePhaseDraw = 2,    // Tracing organic hand-drawn annotation around target
    HaloCirclePhaseHold = 3,    // Resting beside target with subtle breathing stroke
    HaloCirclePhaseFade = 4,    // Smooth fade-out
};

typedef NS_ENUM(NSInteger, HaloAnnotationStyle) {
    HaloAnnotationStyleCircle = 0,
    HaloAnnotationStyleUnderline = 1,
    HaloAnnotationStyleBox = 2,
    HaloAnnotationStyleArrow = 3,
    HaloAnnotationStyleBracket = 4,
};

typedef NS_ENUM(NSInteger, HaloRippleStyle) {
    HaloRippleStyleLeft = 0,
    HaloRippleStyleRight = 1,
    HaloRippleStyleDetach = 2,
    HaloRippleStyleDrop = 3,
};

typedef struct {
    BOOL active;
    NSTimeInterval startTime;
    HaloRippleStyle style;
} RippleEvent;

typedef struct {
    CGPoint ptCG;
    NSTimeInterval time;
} TrailSample;

typedef struct {
    CGPoint ptCG;
    BOOL moveTo;
} TracePoint;


static inline CGFloat lerpF(CGFloat a, CGFloat b, CGFloat t) {
    return a + (b - a) * t;
}

static inline CGFloat easeInOutCubic(CGFloat t) {
    CGFloat x = fmax(0.0, fmin(1.0, t));
    return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5;
}

static inline CGFloat easeInOutNatural(CGFloat t) {
    CGFloat x = fmax(0.0, fmin(1.0, t));
    CGFloat t2 = x * x;
    CGFloat t3 = t2 * x;
    return 10.0 * t3 - 15.0 * t2 * t2 + 6.0 * t3 * t2;
}

typedef struct {
    CGPoint tail;
    CGPoint ctrl;
    CGPoint tip;
} HaloArrowGeom;

@class HaloScreenNote;

BOOL haloIsSystemDarkMode(void);
NSString *haloDetectActiveImeTag(void);
CGPoint haloHandDrawnPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat t, CGFloat seed);
HaloAnnotationStyle haloResolveAnnotationStyle(
    NSString *styleStr,
    CGPoint localCenter,
    CGFloat rx,
    CGFloat ry,
    CGSize viewSize,
    NSString *cmd
);
HaloArrowGeom haloComputeArrowGeom(CGPoint center, CGFloat rx, CGFloat ry, CGSize viewSize, CGFloat seed);
CGPoint haloQuadBezier(CGPoint p0, CGPoint p1, CGPoint p2, CGFloat t);
CGPoint haloHandDrawnBoxPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat u, CGFloat seed);
void haloResolveInkColor(NSString *colorStr, CGFloat darkMix, CGFloat *outR, CGFloat *outG, CGFloat *outB);

NSImage *haloRoundedMaskImage(CGFloat radius);
NSFont *haloScreenNoteFont(CGFloat fontSize);
CGFloat haloScreenNoteVerticalPad(CGFloat fontSize);
NSMutableParagraphStyle *haloScreenNoteParagraphStyle(CGFloat fontSize);
NSSize haloMeasureScreenNoteText(NSString *text, CGFloat fontSize, CGFloat maxInnerWidth);

@interface HaloCommittedStroke : NSObject
@property(nonatomic, strong) NSData *pointsData;
@property(nonatomic, assign) NSInteger pointCount;
@property(nonatomic, assign) CGFloat inkR;
@property(nonatomic, assign) CGFloat inkG;
@property(nonatomic, assign) CGFloat inkB;
@property(nonatomic, assign) BOOL isHighlighter;
@property(nonatomic, assign) HaloAnnotationStyle style;
@property(nonatomic, assign) CGPoint centerCG;
@property(nonatomic, assign) CGFloat rx;
@property(nonatomic, assign) CGFloat ry;
@property(nonatomic, assign) CGFloat strokeSeed;
@property(nonatomic, assign) BOOL hasArrowTail;
@property(nonatomic, assign) CGPoint arrowTailCG;
@property(nonatomic, copy) NSString *hintLabel;
@property(nonatomic, assign) NSTimeInterval finishedAt;
@property(nonatomic, assign) NSTimeInterval holdSeconds;
@property(nonatomic, assign) NSTimeInterval fadeStartTime;
@property(nonatomic, assign) NSTimeInterval fadeDuration;
@property(nonatomic, assign) CGFloat currentAlpha;
@property(nonatomic, assign) CGFloat hintFadeOffsetY;
@end


@interface HaloGlassNotePanel : NSPanel
@end


@interface HaloGlassNoteContentView : NSView
@property(nonatomic, weak) HaloScreenNote *note;
@property(nonatomic, assign) CGFloat darkMix;
@property(nonatomic, copy) void (^onDismiss)(void);
- (NSRect)closeButtonRect;
@end


@interface HaloScreenNote : NSObject
@property(nonatomic, assign) CGPoint anchorCG;
@property(nonatomic, copy) NSString *fullText;
@property(nonatomic, assign) NSUInteger visibleLength;
@property(nonatomic, assign) CGFloat maxWidth;
@property(nonatomic, assign) CGFloat fontSize;
@property(nonatomic, assign) CGFloat inkR;
@property(nonatomic, assign) CGFloat inkG;
@property(nonatomic, assign) CGFloat inkB;
@property(nonatomic, assign) BOOL writingActive;
@property(nonatomic, assign) BOOL autoAnimate;
@property(nonatomic, assign) NSTimeInterval lastAutoStepTime;
@property(nonatomic, assign) CGPoint penPosCG;
@property(nonatomic, assign) CGRect cachedLocalRect;
@property(nonatomic, assign) CGSize textBoxSize;
@property(nonatomic, assign) CGSize cardSize;
@property(nonatomic, assign) CGRect placedScreenRectCG;
@property(nonatomic, assign) BOOL layoutPlaced;
@property(nonatomic, assign) NSTimeInterval createdAt;
@property(nonatomic, assign) CGFloat appearAlpha;
@property(nonatomic, assign) CGFloat hoverAlpha;
@property(nonatomic, assign) CGFloat closeHoverAlpha;
@property(nonatomic, assign) BOOL isHovered;
@property(nonatomic, assign) BOOL isCloseHovered;
@property(nonatomic, assign) BOOL userDismissed;
@property(nonatomic, assign) NSTimeInterval finishedAt;
@property(nonatomic, assign) NSTimeInterval holdSeconds;
@property(nonatomic, assign) NSTimeInterval fadeStartTime;
@property(nonatomic, assign) NSTimeInterval fadeDuration;
@property(nonatomic, assign) CGFloat currentAlpha;
@property(nonatomic, assign) CGFloat fadeOffsetY;
@property(nonatomic, assign) CGFloat lastRenderedDarkMix;
@property(nonatomic, assign) NSUInteger lastRenderedVisibleLen;
@property(nonatomic, assign) CGFloat lastRenderedHoverAlpha;
@property(nonatomic, assign) CGFloat lastRenderedCloseHoverAlpha;
@property(nonatomic, strong) HaloGlassNotePanel *notePanel;
@property(nonatomic, strong) NSVisualEffectView *effectView;
@property(nonatomic, strong) HaloGlassNoteContentView *contentView;
- (void)teardownPanel;
@end


@interface HaloCircleOverlayView : NSView {
    @package
    TrailSample _trail[MAX_TRAIL_POINTS];
    int _trailCount;
    TracePoint _tracePoints[MAX_TRACE_POINTS];
    int _traceCount;
}
@property(nonatomic, assign) CGPoint screenOriginCG; // Top-left of this screen in global CG coords
@property(nonatomic, assign) CGPoint centerCG;
@property(nonatomic, assign) CGFloat rx;
@property(nonatomic, assign) CGFloat ry;
@property(nonatomic, assign) HaloAnnotationStyle annotationStyle;
@property(nonatomic, assign) CGFloat strokeSeed;
@property(nonatomic, assign) CGFloat drawProgress;   // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat strokeAlpha;    // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat darkMix;        // 0.0 = Light, 1.0 = Dark
@property(nonatomic, assign) CGFloat breathPhase;
@property(nonatomic, assign) BOOL useLiveTrace;      // True when Rust streams real-cursor 120Hz trace points
@property(nonatomic, assign) BOOL drawingLive;       // True while active stroke is being traced
@property(nonatomic, assign) CGFloat activeInkR;
@property(nonatomic, assign) CGFloat activeInkG;
@property(nonatomic, assign) CGFloat activeInkB;
@property(nonatomic, assign) BOOL activeIsHighlighter;
@property(nonatomic, strong) NSMutableArray<HaloCommittedStroke *> *committedStrokes;
@property(nonatomic, strong) NSMutableArray<HaloScreenNote *> *screenNotes;
@property(nonatomic, copy) NSString *hintLabel;      // Independent hint pill anchored cleanly near annotation
@property(nonatomic, assign) CGFloat hintAlpha;      // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat hintOffsetY;    // Gentle upward float during slow fade-out

// Live drag path overlay
@property(nonatomic, assign) CGPoint dragStartCG;
@property(nonatomic, assign) CGPoint dragEndCG;
@property(nonatomic, assign) CGFloat dragAlpha;      // 0.0 .. 1.0
@property(nonatomic, assign) NSRect lastPaintedDirtyRect;

- (void)appendTrailPointCG:(CGPoint)ptCG atTime:(NSTimeInterval)now;
- (BOOL)pruneTrailAtTime:(NSTimeInterval)now;
- (BOOL)hasTrailSamples;
- (void)clearTrail;
- (void)resetLiveTrace;
- (NSTimeInterval)nextFifoFadeStartForNow:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec;
- (void)commitCurrentLiveTraceAtTime:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec;
- (void)beginFastFadeExistingLayersAtTime:(NSTimeInterval)now;
- (void)refreshHoldForExistingLayersAtTime:(NSTimeInterval)now minHoldSeconds:(NSTimeInterval)holdSec;
- (BOOL)advanceCommittedLifecyclesAtTime:(NSTimeInterval)now;
- (void)clearAllLayers;
- (BOOL)hasAnyAnnotationContent;
- (void)appendLiveTracePointCG:(CGPoint)ptCG moveTo:(BOOL)moveTo;
- (BOOL)hasLiveTrace;
- (NSRect)computeActiveDirtyRect;
@end


@interface HaloCursorView : NSView {
    @package
    RippleEvent _ripples[MAX_RIPPLES];
}
@property(nonatomic, copy) NSString *statusLabel;
@property(nonatomic, copy) NSString *statusBadge;
@property(nonatomic, assign) HaloVisualMode visualMode;
@property(nonatomic, assign) CGFloat audioLevel;
@property(nonatomic, assign) CGFloat popScale;
@property(nonatomic, assign) CGFloat popOffsetY;
@property(nonatomic, assign) CGFloat clickScale;
@property(nonatomic, assign) CGFloat flightScale;
@property(nonatomic, assign) CGFloat tiltAngleDeg;
@property(nonatomic, assign) BOOL useAbsoluteAngle;
@property(nonatomic, assign) CGFloat labelAlpha;
@property(nonatomic, assign) CGFloat darkMix;
@property(nonatomic, assign) BOOL followingRealCursor;
@property(nonatomic, assign) BOOL isDragging;

// Scroll indicator animation
@property(nonatomic, assign) NSTimeInterval scrollStartTime;
@property(nonatomic, assign) NSTimeInterval scrollDuration;
@property(nonatomic, assign) CGFloat scrollDx;
@property(nonatomic, assign) CGFloat scrollDy;

// Live typing caret, IME tag & micro-pulse
@property(nonatomic, assign) BOOL typingActive;
@property(nonatomic, assign) NSTimeInterval typingPulseTime;
@property(nonatomic, copy) NSString *imeLabel;
@property(nonatomic, copy) NSString *cursorShape; // "arrow" | "hand" | "open_hand" | "closed_hand" | "grab" | "ibeam" | "ibeam_vertical" | "crosshair" | "resize_ew" | "resize_ns" | "resize_nwse" | "resize_nesw" | "not_allowed" | "busy" | "drag_copy" | "drag_link" | "context_menu" | "zoom_in" | "zoom_out"

// Live mirrored macOS system cursor snapshot (captured directly on halo-cursor's main thread)
@property(nonatomic, assign) BOOL mirrorSystemCursor;
@property(nonatomic, strong) NSImage *mirroredCursorImage;
@property(nonatomic, assign) NSPoint mirroredCursorHotSpot;

// Event-driven hotkey status state (kept until next semantic event or hide)
@property(nonatomic, assign) BOOL hotkeyActive;

- (void)triggerRippleAt:(NSTimeInterval)now style:(HaloRippleStyle)style;
- (BOOL)hasActiveRipplesAt:(NSTimeInterval)now;
- (BOOL)hasActiveScrollAt:(NSTimeInterval)now;
@end


@interface HaloCursorController : NSObject
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) HaloCursorView *cursorView;
@property(nonatomic, strong) NSWindow *circleWindow;
@property(nonatomic, strong) HaloCircleOverlayView *circleView;
@property(nonatomic, strong) NSTimer *animTimer;
@property(nonatomic, strong) id<NSObject> animActivityToken;
@property(nonatomic, assign) NSTimeInterval lastTickTime;
@property(nonatomic, assign) NSTimeInterval lastThemeCheckTime;

@property(nonatomic, assign) CGFloat curX;
@property(nonatomic, assign) CGFloat curY;
@property(nonatomic, assign) CGFloat velX;
@property(nonatomic, assign) CGFloat velY;
@property(nonatomic, assign) CGFloat targetX;
@property(nonatomic, assign) CGFloat targetY;

@property(nonatomic, assign) CGFloat curDarkMix;
@property(nonatomic, assign) CGFloat targetDarkMix;

@property(nonatomic, assign) BOOL desiredVisible;
@property(nonatomic, assign) BOOL followMouse;
@property(nonatomic, assign) BOOL detachedForTask; // Once detached, NEVER jumps back to real mouse mid-task!
@property(nonatomic, assign) BOOL hasResumePos;    // Preserved across task finish so follow-up resumes right here!
@property(nonatomic, assign) CGPoint resumePosCG;
@property(nonatomic, assign) CGFloat curAlpha;
@property(nonatomic, assign) CGFloat popScale;
@property(nonatomic, assign) CGFloat popVel;
@property(nonatomic, assign) CGFloat popOffsetY;
@property(nonatomic, assign) CGFloat popOffsetVel;
@property(nonatomic, assign) CGFloat tiltDeg;
@property(nonatomic, assign) CGFloat curAudioLevel;
@property(nonatomic, assign) CGFloat targetAudioLevel;
@property(nonatomic, assign) NSTimeInterval hideStartTime;
@property(nonatomic, assign) NSTimeInterval clickStartTime;
@property(nonatomic, assign) BOOL initializedPos;

// Smooth Return-Home Flight (glides dynamically into user's live real cursor and merges cleanly)
@property(nonatomic, assign) BOOL returningHome;
@property(nonatomic, assign) NSTimeInterval returnStartTime;
@property(nonatomic, assign) NSTimeInterval returnDuration;
@property(nonatomic, assign) CGPoint returnStart;
@property(nonatomic, assign) CGFloat returnArcH;

// Bezier flight state & decoupled zero-delay arrival effects
@property(nonatomic, assign) BOOL bezierActive;
@property(nonatomic, assign) NSTimeInterval bezierStartTime;
@property(nonatomic, assign) NSTimeInterval bezierDuration;
@property(nonatomic, assign) CGPoint bezierStart;
@property(nonatomic, assign) CGPoint bezierControl;
@property(nonatomic, assign) CGPoint bezierEnd;
@property(nonatomic, assign) BOOL bezierRocketMode;
@property(nonatomic, copy) NSString *pendingArrivalShape;
@property(nonatomic, copy) NSString *pendingArrivalAction;
@property(nonatomic, assign) CGFloat pendingScrollDx;
@property(nonatomic, assign) CGFloat pendingScrollDy;
@property(nonatomic, assign) NSTimeInterval pendingScrollDuration;

// Drag trail & live system cursor mirror state
@property(nonatomic, assign) BOOL isDragging;
@property(nonatomic, assign) NSTimeInterval dragFadeStartTime;
@property(nonatomic, assign) BOOL mirrorSystemCursor;
@property(nonatomic, assign) NSTimeInterval lastCursorMirrorTime;
@property(nonatomic, assign) NSTimeInterval lastGlideStepTime;

// Live 120Hz hand-drawn circle state
@property(nonatomic, assign) HaloCirclePhase circlePhase;
@property(nonatomic, assign) CGPoint circleCenter;
@property(nonatomic, assign) CGFloat circleRx;
@property(nonatomic, assign) CGFloat circleRy;
@property(nonatomic, assign) NSTimeInterval circlePhaseStart;
@property(nonatomic, assign) NSTimeInterval circleHoldSec;
@property(nonatomic, assign) NSTimeInterval circleCommandTime;
@property(nonatomic, assign) NSTimeInterval lastActiveCommandTime;

@property(nonatomic, strong) id mouseMoveMonitor;
@property(nonatomic, assign) CFMachPortRef mouseEventTap;
@property(nonatomic, assign) CFRunLoopSourceRef mouseEventTapSource;
@property(nonatomic, assign) CGFloat cachedPrimaryH;
@property(nonatomic, assign) CGFloat lastWinX;
@property(nonatomic, assign) CGFloat lastWinY;
@property(nonatomic, assign) NSTimeInterval lastIdleRedrawTime;
@property(nonatomic, assign) NSTimeInterval lastCircleBreathRedrawTime;
@property(nonatomic, assign) NSInteger targetFps;
- (void)snapFollowToCGPoint:(CGPoint)mouseCg;
@end


@interface HaloCircleOverlayView (PillAndHelpers)
- (CGRect)resolvePillRectForStyle:(HaloAnnotationStyle)style
                         centerCG:(CGPoint)centerCG
                               rx:(CGFloat)rx
                               ry:(CGFloat)ry
                     hasArrowTail:(BOOL)hasArrowTail
                      arrowTailCG:(CGPoint)arrowTailCG
                       strokeSeed:(CGFloat)seed
                            width:(CGFloat)pillW
                           height:(CGFloat)pillH
                     floatOffsetY:(CGFloat)floatOffsetY
                         occupied:(NSMutableArray<NSValue *> *)occupied;
- (CGRect)computeHintPillRectForWidth:(CGFloat)pillW height:(CGFloat)pillH;
- (void)drawHintPillText:(NSString *)text
               inContext:(CGContextRef)ctx
                   style:(HaloAnnotationStyle)style
                centerCG:(CGPoint)centerCG
                      rx:(CGFloat)rx
                      ry:(CGFloat)ry
            hasArrowTail:(BOOL)hasArrowTail
             arrowTailCG:(CGPoint)arrowTailCG
              strokeSeed:(CGFloat)seed
                    inkR:(CGFloat)inkR
                    inkG:(CGFloat)inkG
                    inkB:(CGFloat)inkB
                   alpha:(CGFloat)ha
            floatOffsetY:(CGFloat)floatOffsetY
                occupied:(NSMutableArray<NSValue *> *)occupied;
- (NSRect)computeActiveDirtyRect;
- (void)drawInkPath:(CGPathRef)path
          inContext:(CGContextRef)ctx
               inkR:(CGFloat)inkR
               inkG:(CGFloat)inkG
               inkB:(CGFloat)inkB
       primaryWidth:(CGFloat)primaryWidth
      isHighlighter:(BOOL)isHighlighter
              alpha:(CGFloat)alpha
             breath:(CGFloat)breath
            darkMix:(CGFloat)dm;
- (void)drawScreenNotesInContext:(CGContextRef)ctx
                         darkMix:(CGFloat)dm
                        occupied:(NSMutableArray<NSValue *> *)occupied;
- (void)drawResizeCursorInContext:(CGContextRef)ctx
                           center:(CGPoint)c
                            scale:(CGFloat)scale
                         angleDeg:(CGFloat)deg
                          darkMix:(CGFloat)dm;
- (void)drawCrosshairCursorInContext:(CGContextRef)ctx
                              center:(CGPoint)c
                               scale:(CGFloat)scale
                             darkMix:(CGFloat)dm;
- (void)drawNotAllowedBadgeAt:(CGPoint)c radius:(CGFloat)r inContext:(CGContextRef)ctx;
- (void)drawZoomCursorInContext:(CGContextRef)ctx
                         center:(CGPoint)c
                          scale:(CGFloat)scale
                         zoomIn:(BOOL)zoomIn;
@end

@interface HaloCursorController (Notes)
- (NSRect)appKitFrameForNoteRectCG:(CGRect)rectCG verticalOffset:(CGFloat)offsetY;
- (void)syncBorderAndAppearanceForNote:(HaloScreenNote *)note darkMix:(CGFloat)dm;
- (void)createAndPlaceGlassPanelForNote:(HaloScreenNote *)note atTime:(NSTimeInterval)now;
- (void)syncAllNoteBatchHoldAtTime:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec;
- (void)updateNoteHoverPauseAtTime:(NSTimeInterval)now dt:(NSTimeInterval)dt;
- (void)syncGlassNotePanelsAtTime:(NSTimeInterval)now dt:(NSTimeInterval)dt;
@end

@interface HaloCursorController (Commands)
- (void)applyVisualModeString:(NSString *)modeStr;
- (void)launchBezierToPoint:(CGPoint)endPt duration:(NSTimeInterval)dur atTime:(NSTimeInterval)now;
- (void)handlePayload:(NSDictionary *)dict;
@end

@interface HaloCursorController (CoreInternal)
- (void)ensureAnimTimerRunning;
- (void)updateTargetFps:(NSInteger)fps;
- (void)invalidateCircleOverlayDirtyRect;
- (void)pauseAnimTimer;
- (void)syncFollowMouseImmediately;
- (void)handleSystemThemeChanged:(NSNotification *)note;
- (CGFloat)primaryScreenHeight;
- (CGPoint)currentMouseInCGCoords;
- (void)positionCircleOverlayForCGPoint:(CGPoint)ptCG;
- (void)ensureOverlayVisibleAtCGPoint:(CGPoint)ptCG;
- (void)clearCircleOnly;
- (void)clearCircleOverlay;
- (void)finishHideAndReset;
- (void)startDissolveHideAt:(NSTimeInterval)now saveResume:(BOOL)saveResume;
- (void)startReturnHomeAt:(NSTimeInterval)now fast:(BOOL)fast;
- (void)updateWindowFrame;
- (BOOL)refreshMirroredSystemCursor;
@end
