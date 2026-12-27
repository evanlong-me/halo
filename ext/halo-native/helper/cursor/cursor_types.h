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

