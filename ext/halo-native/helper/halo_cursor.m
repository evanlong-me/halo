// Independent lightweight macOS virtual cursor & hand-drawn circle guide daemon for Halo.
// Runs with NSApplicationActivationPolicyProhibited (invisible to Dock/Cmd+Tab/other apps),
// listens on stdin for newline-delimited JSON commands, and renders at 120fps with:
//   - Persistent autonomous companion mode during tasks (never snaps back to real mouse mid-task)
//   - Silky return-home Bezier flight that dynamically tracks and merges cleanly into the real mouse on task end
//   - Smooth ease-in-out Bezier glide + fading motion ribbon on every mouse move
//   - Tactile click press-rebound + distinct left/right/drop concentric ripple rings synced to OS clicks
//   - Live drag grab state + full-screen glowing drag vector path with start anchor & smooth fade
//   - Animated directional scroll chevrons + pointer micro-nudge
//   - Live typing caret indicator & clean inline status feedback for hotkeys
//   - Quadratic Bezier arc swoop + LIVE 120Hz HAND-DRAWN CIRCLE TRACING (cmd: "circle" / "point")
//   - Zero drop-shadow flat aesthetic with automatic Light/Dark macOS appearance polarity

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
static const NSTimeInterval kRippleDuration = 0.34;
static const NSTimeInterval kClickPressDuration = 0.15;
static const NSTimeInterval kTrailLifetime = 0.19;
static const NSTimeInterval kScrollEffectDuration = 0.44;
static const NSTimeInterval kDragTrailFadeDuration = 0.28;

typedef NS_ENUM(NSInteger, HaloVisualMode) {
    HaloVisualModePointer = 0,
    HaloVisualModeWaveform = 1,
    HaloVisualModeSpinner = 2,
    HaloVisualModeLive = 3,
};

typedef NS_ENUM(NSInteger, HaloCirclePhase) {
    HaloCirclePhaseNone = 0,
    HaloCirclePhaseSwoop = 1,   // Bezier arc flying to circle start point
    HaloCirclePhaseDraw = 2,    // Tracing organic hand-drawn loop around target
    HaloCirclePhaseHold = 3,    // Resting beside target with subtle breathing stroke
    HaloCirclePhaseFade = 4,    // Smooth fade-out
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

static BOOL haloIsSystemDarkMode(void) {
    NSString *style = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleInterfaceStyle"];
    if (style && [style.lowercaseString isEqualToString:@"dark"]) {
        return YES;
    }
    NSAppearance *appAppearance = [NSApp effectiveAppearance];
    if (appAppearance) {
        NSAppearanceName match = [appAppearance bestMatchFromAppearancesWithNames:@[
            NSAppearanceNameAqua,
            NSAppearanceNameDarkAqua,
        ]];
        return [match isEqualToString:NSAppearanceNameDarkAqua];
    }
    return NO;
}

static inline CGFloat lerpF(CGFloat a, CGFloat b, CGFloat t) {
    return a + (b - a) * t;
}

static inline CGFloat easeInOutCubic(CGFloat t) {
    CGFloat x = fmax(0.0, fmin(1.0, t));
    return x < 0.5
        ? 4.0 * x * x * x
        : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5;
}

static inline CGFloat easeInOutNatural(CGFloat t) {
    CGFloat x = fmax(0.0, fmin(1.0, t));
    CGFloat cubic = easeInOutCubic(x);
    CGFloat quintic = x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
    return 0.55 * cubic + 0.45 * quintic;
}

static NSString *haloDetectActiveImeTag(void) {
    TISInputSourceRef src = TISCopyCurrentKeyboardInputSource();
    if (!src) return nil;
    NSString *sid = (__bridge NSString *)TISGetInputSourceProperty(src, kTISPropertyInputSourceID);
    NSString *name = (__bridge NSString *)TISGetInputSourceProperty(src, kTISPropertyLocalizedName);
    NSString *combined = [[NSString stringWithFormat:@"%@ %@", sid ?: @"", name ?: @""] lowercaseString];
    NSString *tag = nil;
    if ([combined containsString:@"scim"] || [combined containsString:@"tcim"]
        || [combined containsString:@"pinyin"] || [combined containsString:@"wubi"]
        || [combined containsString:@"sogou"] || [combined containsString:@"rime"]
        || [combined containsString:@"shuangpin"] || [combined containsString:@"zhuyin"]
        || [combined containsString:@"中文"] || [combined containsString:@"拼音"]) {
        tag = @"中";
    } else if ([combined containsString:@"kotoeri"] || [combined containsString:@"japanese"]
               || [combined containsString:@"hiragana"] || [combined containsString:@"katakana"]
               || [combined containsString:@"日本"]) {
        tag = @"日";
    } else if ([combined containsString:@"korean"] || [combined containsString:@"hangul"]
               || [combined containsString:@"한국"]) {
        tag = @"한";
    } else if (sid.length > 0) {
        tag = @"EN";
    }
    CFRelease(src);
    return tag;
}

// Organic hand-drawn closed ellipse parametric point in CG top-left coordinates.
// t in [0, 1] sweeps 1.07 full turns (natural hand-drawn pen overlap at closure).
static CGPoint haloHandDrawnPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat t) {
    CGFloat theta = -0.72 + t * (M_PI * 2.0 * 1.07);
    CGFloat wobble = 1.0
        + 0.036 * sin(2.0 * theta + 0.65)
        + 0.024 * cos(3.0 * theta - 0.45)
        + 0.014 * sin(5.0 * theta + 1.10);
    // Gentle inward spiral tuck on the final overlap tail
    CGFloat tailTuck = (t > 0.90) ? (1.0 - 0.045 * ((t - 0.90) / 0.10)) : 1.0;
    CGFloat rScale = wobble * tailTuck;
    return CGPointMake(
        center.x + cos(theta) * rx * rScale,
        center.y + sin(theta) * ry * rScale
    );
}

// MARK: - Full-Screen Action & Hand-Drawn Circle Overlay View

@interface HaloCircleOverlayView : NSView {
    TrailSample _trail[MAX_TRAIL_POINTS];
    int _trailCount;
}
@property(nonatomic, assign) CGPoint screenOriginCG; // Top-left of this screen in global CG coords
@property(nonatomic, assign) CGPoint centerCG;
@property(nonatomic, assign) CGFloat rx;
@property(nonatomic, assign) CGFloat ry;
@property(nonatomic, assign) CGFloat drawProgress;   // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat strokeAlpha;    // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat darkMix;        // 0.0 = Light, 1.0 = Dark
@property(nonatomic, assign) CGFloat breathPhase;
@property(nonatomic, copy) NSString *hintLabel;      // Independent hint pill anchored beside the circle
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
- (NSRect)computeActiveDirtyRect;
@end

@implementation HaloCircleOverlayView

- (BOOL)isFlipped {
    return YES;
}

- (void)appendTrailPointCG:(CGPoint)ptCG atTime:(NSTimeInterval)now {
    if (_trailCount > 0) {
        CGPoint prev = _trail[_trailCount - 1].ptCG;
        if (hypot(ptCG.x - prev.x, ptCG.y - prev.y) < 3.5) {
            return;
        }
    }
    if (_trailCount >= MAX_TRAIL_POINTS) {
        memmove(&_trail[0], &_trail[1], sizeof(TrailSample) * (MAX_TRAIL_POINTS - 1));
        _trailCount = MAX_TRAIL_POINTS - 1;
    }
    _trail[_trailCount].ptCG = ptCG;
    _trail[_trailCount].time = now;
    _trailCount += 1;
}

- (BOOL)pruneTrailAtTime:(NSTimeInterval)now {
    if (_trailCount == 0) return NO;
    int firstAlive = 0;
    while (firstAlive < _trailCount && (now - _trail[firstAlive].time) >= kTrailLifetime) {
        firstAlive += 1;
    }
    if (firstAlive > 0) {
        int remaining = _trailCount - firstAlive;
        if (remaining > 0) {
            memmove(&_trail[0], &_trail[firstAlive], sizeof(TrailSample) * remaining);
        }
        _trailCount = remaining;
    }
    return _trailCount > 0;
}

- (BOOL)hasTrailSamples {
    return _trailCount >= 2;
}

- (void)clearTrail {
    _trailCount = 0;
}

- (NSRect)computeActiveDirtyRect {
    NSRect r = NSZeroRect;
    if (_trailCount >= 2) {
        CGFloat minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        for (int i = 0; i < _trailCount; i++) {
            CGFloat lx = _trail[i].ptCG.x - self.screenOriginCG.x;
            CGFloat ly = _trail[i].ptCG.y - self.screenOriginCG.y;
            if (lx < minX) minX = lx;
            if (ly < minY) minY = ly;
            if (lx > maxX) maxX = lx;
            if (ly > maxY) maxY = ly;
        }
        NSRect trailRect = NSMakeRect(minX - 10.0, minY - 10.0, (maxX - minX) + 20.0, (maxY - minY) + 20.0);
        r = NSIsEmptyRect(r) ? trailRect : NSUnionRect(r, trailRect);
    }
    if (self.dragAlpha > 0.005) {
        CGFloat x0 = self.dragStartCG.x - self.screenOriginCG.x;
        CGFloat y0 = self.dragStartCG.y - self.screenOriginCG.y;
        CGFloat x1 = self.dragEndCG.x - self.screenOriginCG.x;
        CGFloat y1 = self.dragEndCG.y - self.screenOriginCG.y;
        CGFloat minX = fmin(x0, x1) - 16.0;
        CGFloat minY = fmin(y0, y1) - 16.0;
        CGFloat maxX = fmax(x0, x1) + 16.0;
        CGFloat maxY = fmax(y0, y1) + 16.0;
        NSRect dragRect = NSMakeRect(minX, minY, maxX - minX, maxY - minY);
        r = NSIsEmptyRect(r) ? dragRect : NSUnionRect(r, dragRect);
    }
    if (self.drawProgress > 0.005 && self.strokeAlpha > 0.005) {
        CGFloat cx = self.centerCG.x - self.screenOriginCG.x;
        CGFloat cy = self.centerCG.y - self.screenOriginCG.y;
        CGFloat padX = self.rx * 1.15 + 20.0;
        CGFloat padY = self.ry * 1.15 + 20.0;
        NSRect circleRect = NSMakeRect(cx - padX, cy - padY, padX * 2.0, padY * 2.0);
        r = NSIsEmptyRect(r) ? circleRect : NSUnionRect(r, circleRect);
        if (self.hintLabel.length > 0 && self.hintAlpha > 0.005) {
            CGFloat viewW = self.bounds.size.width;
            CGFloat viewH = self.bounds.size.height;
            CGFloat pillW = 286.0;
            CGFloat pillH = 34.0;
            CGFloat pillX = cx + self.rx + 14.0;
            if (pillX + pillW + 12.0 > viewW) {
                pillX = cx - self.rx - 14.0 - pillW;
            }
            pillX = fmax(8.0, fmin(viewW - pillW - 8.0, pillX));
            CGFloat pillY = fmax(8.0, fmin(viewH - pillH - 8.0, cy - pillH * 0.5 + self.hintOffsetY - 4.0));
            NSRect pillRect = NSMakeRect(pillX - 6.0, pillY - 6.0, pillW + 12.0, pillH + 12.0);
            r = NSUnionRect(r, pillRect);
        }
    }
    if (NSIsEmptyRect(r)) return NSZeroRect;
    return NSIntersectionRect(r, self.bounds);
}

- (void)drawResizeCursorInContext:(CGContextRef)ctx
                           center:(CGPoint)c
                            scale:(CGFloat)scale
                         angleDeg:(CGFloat)deg
                          darkMix:(CGFloat)dm {
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, c.x, c.y);
    CGContextRotateCTM(ctx, deg * M_PI / 180.0);
    CGFloat L = 7.8 * scale;
    CGFloat head = 3.9 * scale;
    CGFloat shaft = 1.45 * scale;

    CGMutablePathRef p = CGPathCreateMutable();
    CGPathMoveToPoint(p, NULL, -L, 0.0);
    CGPathAddLineToPoint(p, NULL, -L + head, -head);
    CGPathAddLineToPoint(p, NULL, -L + head, -shaft);
    CGPathAddLineToPoint(p, NULL, L - head, -shaft);
    CGPathAddLineToPoint(p, NULL, L - head, -head);
    CGPathAddLineToPoint(p, NULL, L, 0.0);
    CGPathAddLineToPoint(p, NULL, L - head, head);
    CGPathAddLineToPoint(p, NULL, L - head, shaft);
    CGPathAddLineToPoint(p, NULL, -L + head, shaft);
    CGPathAddLineToPoint(p, NULL, -L + head, head);
    CGPathCloseSubpath(p);

    // Halo white-fill + crisp dark adaptive outline aesthetic
    CGContextAddPath(ctx, p);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillPath(ctx);

    CGFloat borderAlpha = lerpF(0.92, 0.34, dm);
    CGContextAddPath(ctx, p);
    CGContextSetRGBStrokeColor(ctx, lerpF(0.07, 0.0, dm), lerpF(0.07, 0.0, dm), lerpF(0.09, 0.0, dm), borderAlpha);
    CGContextSetLineWidth(ctx, 1.35);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextStrokePath(ctx);

    CGPathRelease(p);
    CGContextRestoreGState(ctx);
}

- (void)drawCrosshairCursorInContext:(CGContextRef)ctx
                              center:(CGPoint)c
                               scale:(CGFloat)scale
                             darkMix:(CGFloat)dm {
    CGFloat arm = 7.5 * scale;
    CGFloat gap = 2.0 * scale;
    CGFloat outR = lerpF(1.0, 0.06, dm);
    CGFloat outG = lerpF(1.0, 0.06, dm);
    CGFloat outB = lerpF(1.0, 0.08, dm);
    CGFloat fgR = lerpF(0.08, 0.98, dm);
    CGFloat fgG = lerpF(0.08, 0.98, dm);
    CGFloat fgB = lerpF(0.11, 1.00, dm);

    CGContextSaveGState(ctx);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineWidth(ctx, 2.6);
    CGContextSetRGBStrokeColor(ctx, outR, outG, outB, 0.85);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - arm, c.y);
    CGContextAddLineToPoint(ctx, c.x - gap, c.y);
    CGContextMoveToPoint(ctx, c.x + gap, c.y);
    CGContextAddLineToPoint(ctx, c.x + arm, c.y);
    CGContextMoveToPoint(ctx, c.x, c.y - arm);
    CGContextAddLineToPoint(ctx, c.x, c.y - gap);
    CGContextMoveToPoint(ctx, c.x, c.y + gap);
    CGContextAddLineToPoint(ctx, c.x, c.y + arm);
    CGContextStrokePath(ctx);

    CGContextSetLineWidth(ctx, 1.3);
    CGContextSetRGBStrokeColor(ctx, fgR, fgG, fgB, 0.98);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - arm, c.y);
    CGContextAddLineToPoint(ctx, c.x - gap, c.y);
    CGContextMoveToPoint(ctx, c.x + gap, c.y);
    CGContextAddLineToPoint(ctx, c.x + arm, c.y);
    CGContextMoveToPoint(ctx, c.x, c.y - arm);
    CGContextAddLineToPoint(ctx, c.x, c.y - gap);
    CGContextMoveToPoint(ctx, c.x, c.y + gap);
    CGContextAddLineToPoint(ctx, c.x, c.y + arm);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawNotAllowedBadgeAt:(CGPoint)c radius:(CGFloat)r inContext:(CGContextRef)ctx {
    CGContextSaveGState(ctx);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.96);
    CGContextFillEllipseInRect(ctx, CGRectMake(c.x - r - 0.8, c.y - r - 0.8, (r + 0.8) * 2.0, (r + 0.8) * 2.0));
    CGContextSetRGBStrokeColor(ctx, 0.92, 0.28, 0.24, 0.96);
    CGContextSetLineWidth(ctx, 1.5);
    CGContextStrokeEllipseInRect(ctx, CGRectMake(c.x - r + 0.8, c.y - r + 0.8, (r - 0.8) * 2.0, (r - 0.8) * 2.0));
    CGFloat d = (r - 1.2) * 0.707;
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - d, c.y - d);
    CGContextAddLineToPoint(ctx, c.x + d, c.y + d);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawZoomCursorInContext:(CGContextRef)ctx
                         center:(CGPoint)c
                          scale:(CGFloat)scale
                         zoomIn:(BOOL)zoomIn {
    CGContextSaveGState(ctx);
    CGFloat r = 5.4 * scale;
    CGPoint lens = CGPointMake(c.x - 1.0, c.y - 1.0);
    // Handle
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.95);
    CGContextSetLineWidth(ctx, 4.2 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x + r * 0.72, lens.y + r * 0.72);
    CGContextAddLineToPoint(ctx, lens.x + r * 1.65, lens.y + r * 1.65);
    CGContextStrokePath(ctx);

    CGContextSetRGBStrokeColor(ctx, 0.08, 0.08, 0.10, 0.98);
    CGContextSetLineWidth(ctx, 2.1 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x + r * 0.72, lens.y + r * 0.72);
    CGContextAddLineToPoint(ctx, lens.x + r * 1.65, lens.y + r * 1.65);
    CGContextStrokePath(ctx);

    // Lens circle
    CGRect lensRect = CGRectMake(lens.x - r, lens.y - r, r * 2.0, r * 2.0);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.92);
    CGContextFillEllipseInRect(ctx, lensRect);
    CGContextSetRGBStrokeColor(ctx, 0.08, 0.08, 0.10, 0.96);
    CGContextSetLineWidth(ctx, 1.5 * scale);
    CGContextStrokeEllipseInRect(ctx, lensRect);

    // Plus / Minus glyph
    CGFloat arm = 2.6 * scale;
    CGContextSetLineWidth(ctx, 1.4 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x - arm, lens.y);
    CGContextAddLineToPoint(ctx, lens.x + arm, lens.y);
    if (zoomIn) {
        CGContextMoveToPoint(ctx, lens.x, lens.y - arm);
        CGContextAddLineToPoint(ctx, lens.x, lens.y + arm);
    }
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawBusyOrbAt:(CGPoint)c radius:(CGFloat)r now:(NSTimeInterval)now inContext:(CGContextRef)ctx {
    CGContextSaveGState(ctx);
    CGFloat angle = (CGFloat)fmod(now * 6.8, M_PI * 2.0);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.95);
    CGContextFillEllipseInRect(ctx, CGRectMake(c.x - r - 0.8, c.y - r - 0.8, (r + 0.8) * 2.0, (r + 0.8) * 2.0));
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineWidth(ctx, 1.7);
    CGContextSetRGBStrokeColor(ctx, 0.12, 0.12, 0.16, 0.16);
    CGContextStrokeEllipseInRect(ctx, CGRectMake(c.x - r + 1.0, c.y - r + 1.0, (r - 1.0) * 2.0, (r - 1.0) * 2.0));
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.96);
    CGContextBeginPath(ctx);
    CGContextAddArc(ctx, c.x, c.y, r - 1.0, angle, angle + M_PI * 1.35, 0);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] set];
    NSRectFill(dirtyRect);

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    CGFloat dm = fmax(0.0, fmin(1.0, self.darkMix));
    CGFloat inkR = lerpF(0.08, 0.96, dm);
    CGFloat inkG = lerpF(0.08, 0.96, dm);
    CGFloat inkB = lerpF(0.11, 0.99, dm);

    // 1. Subtle fading glide motion ribbon (makes every cursor flight effortlessly eye-trackable)
    if (_trailCount >= 2) {
        CGContextSaveGState(ctx);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        for (int i = 1; i < _trailCount; i++) {
            NSTimeInterval age = now - _trail[i].time;
            if (age < 0.0 || age >= kTrailLifetime) continue;
            CGFloat life = 1.0 - (CGFloat)(age / kTrailLifetime);
            CGFloat frac = (CGFloat)i / (CGFloat)_trailCount;
            CGFloat alpha = life * life * frac * lerpF(0.24, 0.30, dm);
            if (alpha < 0.008) continue;

            CGPoint p0 = CGPointMake(
                _trail[i - 1].ptCG.x - self.screenOriginCG.x,
                _trail[i - 1].ptCG.y - self.screenOriginCG.y
            );
            CGPoint p1 = CGPointMake(
                _trail[i].ptCG.x - self.screenOriginCG.x,
                _trail[i].ptCG.y - self.screenOriginCG.y
            );
            CGFloat width = 0.8 + 2.6 * life * frac;
            CGContextSetLineWidth(ctx, width);
            CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, alpha);
            CGContextBeginPath(ctx);
            CGContextMoveToPoint(ctx, p0.x, p0.y);
            CGContextAddLineToPoint(ctx, p1.x, p1.y);
            CGContextStrokePath(ctx);
        }
        CGContextRestoreGState(ctx);
    }

    // 2. Active drag vector trail (anchor ring + crisp glowing drag path from start to current)
    if (self.dragAlpha > 0.008) {
        CGPoint d0 = CGPointMake(
            self.dragStartCG.x - self.screenOriginCG.x,
            self.dragStartCG.y - self.screenOriginCG.y
        );
        CGPoint d1 = CGPointMake(
            self.dragEndCG.x - self.screenOriginCG.x,
            self.dragEndCG.y - self.screenOriginCG.y
        );
        CGFloat da = self.dragAlpha;

        // Soft warm outer glow
        CGContextSaveGState(ctx);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineWidth(ctx, 6.0);
        CGContextSetRGBStrokeColor(ctx, 1.0, 0.42, 0.22, 0.22 * da);
        CGContextBeginPath(ctx);
        CGContextMoveToPoint(ctx, d0.x, d0.y);
        CGContextAddLineToPoint(ctx, d1.x, d1.y);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);

        // Crisp inner drag line
        CGContextSaveGState(ctx);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineWidth(ctx, 2.2);
        CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.20, 0.90 * da);
        CGContextBeginPath(ctx);
        CGContextMoveToPoint(ctx, d0.x, d0.y);
        CGContextAddLineToPoint(ctx, d1.x, d1.y);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);

        // Start anchor ring + dot
        CGFloat anchorR = 5.5;
        CGRect anchorRect = CGRectMake(d0.x - anchorR, d0.y - anchorR, anchorR * 2.0, anchorR * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.95 * da);
        CGContextFillEllipseInRect(ctx, anchorRect);
        CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.20, 0.95 * da);
        CGContextSetLineWidth(ctx, 2.0);
        CGContextStrokeEllipseInRect(ctx, anchorRect);
        CGContextRestoreGState(ctx);
    }

    // 3. Hand-drawn circle guide & floating hint pill
    if (self.drawProgress <= 0.005 || self.strokeAlpha <= 0.005) return;

    CGPoint localCenter = CGPointMake(
        self.centerCG.x - self.screenOriginCG.x,
        self.centerCG.y - self.screenOriginCG.y
    );

    const int totalSteps = 128;
    int maxStep = (int)ceil(self.drawProgress * (CGFloat)totalSteps);
    if (maxStep < 2) return;

    CGMutablePathRef path = CGPathCreateMutable();
    CGPoint p0 = haloHandDrawnPoint(localCenter, self.rx, self.ry, 0.0);
    CGPathMoveToPoint(path, NULL, p0.x, p0.y);
    for (int i = 1; i <= maxStep; i++) {
        CGFloat t = fmin(self.drawProgress, (CGFloat)i / (CGFloat)totalSteps);
        CGPoint p = haloHandDrawnPoint(localCenter, self.rx, self.ry, t);
        CGPathAddLineToPoint(path, NULL, p.x, p.y);
    }

    CGFloat alpha = self.strokeAlpha;
    CGFloat breath = 0.90 + 0.10 * sin(self.breathPhase);

    // Soft outer glow halo around the hand-drawn stroke
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 6.2);
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.20 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    // Crisp outer contrast rim
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 3.8);
    CGFloat rimR = 1.0;
    CGFloat rimG = lerpF(0.98, 0.78, dm);
    CGFloat rimB = lerpF(0.96, 0.68, dm);
    CGContextSetRGBStrokeColor(ctx, rimR, rimG, rimB, 0.34 * alpha);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    // Primary crisp hand-drawn ink stroke
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 2.75);
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.38, 0.20, 0.96 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    CGPathRelease(path);

    // Independent floating hint pill anchored cleanly beside the circle
    if (self.hintLabel.length > 0 && self.hintAlpha > 0.01) {
        NSFont *font = [NSFont fontWithName:@"Maple Mono NF CN" size:12.5];
        if (!font) {
            font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightMedium];
        }
        CGFloat ha = self.hintAlpha;
        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:1.0 green:1.0 blue:1.0 alpha:0.98 * ha],
        };
        NSSize textSz = [self.hintLabel sizeWithAttributes:attrs];
        CGFloat padX = 11.0;
        CGFloat pillW = fmin(textSz.width + padX * 2.0, 280.0);
        CGFloat pillH = 26.0;
        CGFloat viewW = self.bounds.size.width;
        CGFloat viewH = self.bounds.size.height;

        CGFloat pillX = localCenter.x + self.rx + 14.0;
        if (pillX + pillW + 12.0 > viewW) {
            pillX = localCenter.x - self.rx - 14.0 - pillW;
        }
        pillX = fmax(12.0, fmin(viewW - pillW - 12.0, pillX));
        CGFloat pillY = localCenter.y - pillH * 0.5 + self.hintOffsetY;
        pillY = fmax(12.0, fmin(viewH - pillH - 12.0, pillY));

        CGRect pillRect = CGRectMake(pillX, pillY, pillW, pillH);
        CGPathRef pill = CGPathCreateWithRoundedRect(pillRect, 8.0, 8.0, NULL);
        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, pill);
        CGContextSetRGBFillColor(ctx, 1.0, 0.38, 0.20, 0.94 * ha);
        CGContextFillPath(ctx);
        CGContextAddPath(ctx, pill);
        CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.24 * ha);
        CGContextSetLineWidth(ctx, 0.9);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
        CGPathRelease(pill);

        NSRect textRect = NSMakeRect(pillX + padX, pillY + 4.5, pillW - padX * 2.0, pillH - 6.0);
        [self.hintLabel drawInRect:textRect withAttributes:attrs];
    }
}

@end

// MARK: - Pointer / Waveform / Spinner / Action Feedback View

@interface HaloCursorView : NSView {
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

@implementation HaloCursorView

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (self) {
        for (int i = 0; i < MAX_RIPPLES; i++) {
            _ripples[i].active = NO;
            _ripples[i].startTime = 0.0;
            _ripples[i].style = HaloRippleStyleLeft;
        }
        _visualMode = HaloVisualModePointer;
        _audioLevel = 0.0;
        _popScale = 0.25;
        _popOffsetY = 8.0;
        _clickScale = 1.0;
        _flightScale = 1.0;
        _tiltAngleDeg = 0.0;
        _useAbsoluteAngle = NO;
        _labelAlpha = 0.0;
        _darkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        _statusLabel = @"";
        _statusBadge = @"";
        _followingRealCursor = NO;
        _isDragging = NO;
        _scrollStartTime = 0.0;
        _scrollDuration = kScrollEffectDuration;
        _scrollDx = 0.0;
        _scrollDy = 0.0;
        _typingActive = NO;
        _typingPulseTime = 0.0;
        _imeLabel = @"";
        _cursorShape = @"arrow";
        _mirrorSystemCursor = NO;
        _mirroredCursorImage = nil;
        _mirroredCursorHotSpot = NSZeroPoint;
        _hotkeyActive = NO;
    }
    return self;
}

- (BOOL)isFlipped {
    return YES;
}

- (void)triggerRippleAt:(NSTimeInterval)now style:(HaloRippleStyle)style {
    int slot = 0;
    NSTimeInterval oldest = 1e18;
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) {
            slot = i;
            break;
        }
        if (_ripples[i].startTime < oldest) {
            oldest = _ripples[i].startTime;
            slot = i;
        }
    }
    _ripples[slot].active = YES;
    _ripples[slot].startTime = now;
    _ripples[slot].style = style;
}

- (BOOL)hasActiveRipplesAt:(NSTimeInterval)now {
    BOOL any = NO;
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (_ripples[i].active) {
            if (now - _ripples[i].startTime >= kRippleDuration) {
                _ripples[i].active = NO;
            } else {
                any = YES;
            }
        }
    }
    return any;
}

- (BOOL)hasActiveScrollAt:(NSTimeInterval)now {
    if (self.scrollStartTime <= 0.0) return NO;
    NSTimeInterval dur = fmax(0.28, self.scrollDuration);
    if (now - self.scrollStartTime >= dur) {
        self.scrollStartTime = 0.0;
        return NO;
    }
    return YES;
}

- (CGPathRef)createPointerPathWithOrigin:(CGPoint)origin scale:(CGFloat)s angleDeg:(CGFloat)deg {
    CGPoint raw[4] = {
        {  0.00, -0.96 },
        {  0.84,  0.74 },
        {  0.00,  0.32 },
        { -0.84,  0.74 },
    };
    CGFloat angle = deg * M_PI / 180.0;
    CGFloat ca = cos(angle);
    CGFloat sa = sin(angle);

    CGPoint rotated[4];
    for (int i = 0; i < 4; i++) {
        rotated[i] = CGPointMake(
            raw[i].x * ca - raw[i].y * sa,
            raw[i].x * sa + raw[i].y * ca
        );
    }

    CGPoint apex = rotated[0];
    CGPoint pts[4];
    for (int i = 0; i < 4; i++) {
        pts[i] = CGPointMake(
            origin.x + (rotated[i].x - apex.x) * s,
            origin.y + (rotated[i].y - apex.y) * s
        );
    }

    CGFloat outerR = s * 0.14;
    CGFloat innerR = s * 0.11;
    CGFloat radii[4] = { outerR, outerR, innerR, outerR };

    CGMutablePathRef path = CGPathCreateMutable();
    CGPoint startMid = CGPointMake((pts[3].x + pts[0].x) * 0.5, (pts[3].y + pts[0].y) * 0.5);
    CGPathMoveToPoint(path, NULL, startMid.x, startMid.y);
    for (int i = 0; i < 4; i++) {
        CGPoint cur = pts[i];
        CGPoint nxt = pts[(i + 1) % 4];
        CGPathAddArcToPoint(path, NULL, cur.x, cur.y, nxt.x, nxt.y, radii[i]);
    }
    CGPathCloseSubpath(path);
    return path;
}

- (void)drawChevronInContext:(CGContextRef)ctx
                      center:(CGPoint)c
                        size:(CGFloat)sz
                    angleRad:(CGFloat)rad
                       alpha:(CGFloat)alpha
                           r:(CGFloat)r
                           g:(CGFloat)g
                           b:(CGFloat)b {
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, c.x, c.y);
    CGContextRotateCTM(ctx, rad);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 1.8);
    CGContextSetRGBStrokeColor(ctx, r, g, b, alpha);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, -sz * 0.55, -sz * 0.45);
    CGContextAddLineToPoint(ctx, sz * 0.45, 0.0);
    CGContextAddLineToPoint(ctx, -sz * 0.55, sz * 0.45);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawResizeCursorInContext:(CGContextRef)ctx
                           center:(CGPoint)c
                            scale:(CGFloat)scale
                         angleDeg:(CGFloat)deg
                          darkMix:(CGFloat)dm {
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, c.x, c.y);
    CGContextRotateCTM(ctx, deg * M_PI / 180.0);
    CGFloat L = 7.8 * scale;
    CGFloat head = 3.9 * scale;
    CGFloat shaft = 1.45 * scale;

    CGMutablePathRef p = CGPathCreateMutable();
    CGPathMoveToPoint(p, NULL, -L, 0.0);
    CGPathAddLineToPoint(p, NULL, -L + head, -head);
    CGPathAddLineToPoint(p, NULL, -L + head, -shaft);
    CGPathAddLineToPoint(p, NULL, L - head, -shaft);
    CGPathAddLineToPoint(p, NULL, L - head, -head);
    CGPathAddLineToPoint(p, NULL, L, 0.0);
    CGPathAddLineToPoint(p, NULL, L - head, head);
    CGPathAddLineToPoint(p, NULL, L - head, shaft);
    CGPathAddLineToPoint(p, NULL, -L + head, shaft);
    CGPathAddLineToPoint(p, NULL, -L + head, head);
    CGPathCloseSubpath(p);

    // Halo white-fill + crisp dark adaptive outline aesthetic
    CGContextAddPath(ctx, p);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillPath(ctx);

    CGFloat borderAlpha = lerpF(0.92, 0.34, dm);
    CGContextAddPath(ctx, p);
    CGContextSetRGBStrokeColor(ctx, lerpF(0.07, 0.0, dm), lerpF(0.07, 0.0, dm), lerpF(0.09, 0.0, dm), borderAlpha);
    CGContextSetLineWidth(ctx, 1.35);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextStrokePath(ctx);

    CGPathRelease(p);
    CGContextRestoreGState(ctx);
}

- (void)drawCrosshairCursorInContext:(CGContextRef)ctx
                              center:(CGPoint)c
                               scale:(CGFloat)scale
                             darkMix:(CGFloat)dm {
    CGFloat arm = 7.5 * scale;
    CGFloat gap = 2.0 * scale;
    CGFloat outR = lerpF(1.0, 0.06, dm);
    CGFloat outG = lerpF(1.0, 0.06, dm);
    CGFloat outB = lerpF(1.0, 0.08, dm);
    CGFloat fgR = lerpF(0.08, 0.98, dm);
    CGFloat fgG = lerpF(0.08, 0.98, dm);
    CGFloat fgB = lerpF(0.11, 1.00, dm);

    CGContextSaveGState(ctx);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineWidth(ctx, 2.6);
    CGContextSetRGBStrokeColor(ctx, outR, outG, outB, 0.85);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - arm, c.y);
    CGContextAddLineToPoint(ctx, c.x - gap, c.y);
    CGContextMoveToPoint(ctx, c.x + gap, c.y);
    CGContextAddLineToPoint(ctx, c.x + arm, c.y);
    CGContextMoveToPoint(ctx, c.x, c.y - arm);
    CGContextAddLineToPoint(ctx, c.x, c.y - gap);
    CGContextMoveToPoint(ctx, c.x, c.y + gap);
    CGContextAddLineToPoint(ctx, c.x, c.y + arm);
    CGContextStrokePath(ctx);

    CGContextSetLineWidth(ctx, 1.3);
    CGContextSetRGBStrokeColor(ctx, fgR, fgG, fgB, 0.98);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - arm, c.y);
    CGContextAddLineToPoint(ctx, c.x - gap, c.y);
    CGContextMoveToPoint(ctx, c.x + gap, c.y);
    CGContextAddLineToPoint(ctx, c.x + arm, c.y);
    CGContextMoveToPoint(ctx, c.x, c.y - arm);
    CGContextAddLineToPoint(ctx, c.x, c.y - gap);
    CGContextMoveToPoint(ctx, c.x, c.y + gap);
    CGContextAddLineToPoint(ctx, c.x, c.y + arm);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawNotAllowedBadgeAt:(CGPoint)c radius:(CGFloat)r inContext:(CGContextRef)ctx {
    CGContextSaveGState(ctx);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.96);
    CGContextFillEllipseInRect(ctx, CGRectMake(c.x - r - 0.8, c.y - r - 0.8, (r + 0.8) * 2.0, (r + 0.8) * 2.0));
    CGContextSetRGBStrokeColor(ctx, 0.92, 0.28, 0.24, 0.96);
    CGContextSetLineWidth(ctx, 1.5);
    CGContextStrokeEllipseInRect(ctx, CGRectMake(c.x - r + 0.8, c.y - r + 0.8, (r - 0.8) * 2.0, (r - 0.8) * 2.0));
    CGFloat d = (r - 1.2) * 0.707;
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, c.x - d, c.y - d);
    CGContextAddLineToPoint(ctx, c.x + d, c.y + d);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawZoomCursorInContext:(CGContextRef)ctx
                         center:(CGPoint)c
                          scale:(CGFloat)scale
                         zoomIn:(BOOL)zoomIn {
    CGContextSaveGState(ctx);
    CGFloat r = 5.4 * scale;
    CGPoint lens = CGPointMake(c.x - 1.0, c.y - 1.0);
    // Handle
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.95);
    CGContextSetLineWidth(ctx, 4.2 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x + r * 0.72, lens.y + r * 0.72);
    CGContextAddLineToPoint(ctx, lens.x + r * 1.65, lens.y + r * 1.65);
    CGContextStrokePath(ctx);

    CGContextSetRGBStrokeColor(ctx, 0.08, 0.08, 0.10, 0.98);
    CGContextSetLineWidth(ctx, 2.1 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x + r * 0.72, lens.y + r * 0.72);
    CGContextAddLineToPoint(ctx, lens.x + r * 1.65, lens.y + r * 1.65);
    CGContextStrokePath(ctx);

    // Lens circle
    CGRect lensRect = CGRectMake(lens.x - r, lens.y - r, r * 2.0, r * 2.0);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.92);
    CGContextFillEllipseInRect(ctx, lensRect);
    CGContextSetRGBStrokeColor(ctx, 0.08, 0.08, 0.10, 0.96);
    CGContextSetLineWidth(ctx, 1.5 * scale);
    CGContextStrokeEllipseInRect(ctx, lensRect);

    // Plus / Minus glyph
    CGFloat arm = 2.6 * scale;
    CGContextSetLineWidth(ctx, 1.4 * scale);
    CGContextBeginPath(ctx);
    CGContextMoveToPoint(ctx, lens.x - arm, lens.y);
    CGContextAddLineToPoint(ctx, lens.x + arm, lens.y);
    if (zoomIn) {
        CGContextMoveToPoint(ctx, lens.x, lens.y - arm);
        CGContextAddLineToPoint(ctx, lens.x, lens.y + arm);
    }
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawBusyOrbAt:(CGPoint)c radius:(CGFloat)r now:(NSTimeInterval)now inContext:(CGContextRef)ctx {
    CGContextSaveGState(ctx);
    CGFloat angle = (CGFloat)fmod(now * 6.8, M_PI * 2.0);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.95);
    CGContextFillEllipseInRect(ctx, CGRectMake(c.x - r - 0.8, c.y - r - 0.8, (r + 0.8) * 2.0, (r + 0.8) * 2.0));
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineWidth(ctx, 1.7);
    CGContextSetRGBStrokeColor(ctx, 0.12, 0.12, 0.16, 0.16);
    CGContextStrokeEllipseInRect(ctx, CGRectMake(c.x - r + 1.0, c.y - r + 1.0, (r - 1.0) * 2.0, (r - 1.0) * 2.0));
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.96);
    CGContextBeginPath(ctx);
    CGContextAddArc(ctx, c.x, c.y, r - 1.0, angle, angle + M_PI * 1.35, 0);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] set];
    NSRectFill(dirtyRect);

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    CGFloat dm = fmax(0.0, fmin(1.0, self.darkMix));
    CGFloat inkR = lerpF(0.07, 0.97, dm);
    CGFloat inkG = lerpF(0.07, 0.97, dm);
    CGFloat inkB = lerpF(0.09, 0.98, dm);

    // 1. Expanding concentric tactile click / right-click / detach / drop ripples
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) continue;
        NSTimeInterval elapsed = now - _ripples[i].startTime;
        if (elapsed < 0.0 || elapsed >= kRippleDuration) continue;

        CGFloat t = (CGFloat)(elapsed / kRippleDuration);
        CGFloat ease = 1.0 - pow(1.0 - t, 3.0);
        CGFloat fade = pow(1.0 - t, 1.40);

        HaloRippleStyle style = _ripples[i].style;
        CGFloat rr = inkR, rg = inkG, rb = inkB;
        CGFloat fillOp = 0.22;
        CGFloat ringOp = 0.88;
        CGFloat maxR = 29.0;

        if (style == HaloRippleStyleRight || style == HaloRippleStyleDrop) {
            rr = 1.0; rg = 0.40; rb = 0.22;
            fillOp = 0.24;
            ringOp = 0.92;
            maxR = (style == HaloRippleStyleRight) ? 31.0 : 25.0;
        } else if (style == HaloRippleStyleDetach) {
            fillOp = 0.14;
            ringOp = 0.62;
            maxR = 22.0;
        }

        CGFloat fillRadius = 3.0 + 13.0 * ease;
        CGRect fillRect = CGRectMake(kHotspotX - fillRadius, kHotspotY - fillRadius, fillRadius * 2.0, fillRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, rr, rg, rb, fillOp * fade);
        CGContextFillEllipseInRect(ctx, fillRect);
        CGContextRestoreGState(ctx);

        CGFloat ringRadius = 4.5 + maxR * ease;
        CGRect ringRect = CGRectMake(kHotspotX - ringRadius, kHotspotY - ringRadius, ringRadius * 2.0, ringRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBStrokeColor(ctx, rr, rg, rb, ringOp * fade);
        CGContextSetLineWidth(ctx, 2.0 - 1.2 * ease);
        CGContextStrokeEllipseInRect(ctx, ringRect);
        CGContextRestoreGState(ctx);

        // Subtle crisp inner echo ring for tactile depth on clicks
        if (style == HaloRippleStyleLeft || style == HaloRippleStyleRight) {
            CGFloat t2 = fmax(0.0, fmin(1.0, (t - 0.10) / 0.90));
            if (t2 > 0.01) {
                CGFloat ease2 = 1.0 - pow(1.0 - t2, 2.5);
                CGFloat fade2 = pow(1.0 - t2, 1.5);
                CGFloat echoR = 3.0 + 17.0 * ease2;
                CGRect echoRect = CGRectMake(kHotspotX - echoR, kHotspotY - echoR, echoR * 2.0, echoR * 2.0);
                CGContextSaveGState(ctx);
                CGContextSetRGBStrokeColor(ctx, rr, rg, rb, 0.45 * fade2);
                CGContextSetLineWidth(ctx, 1.25 - 0.65 * ease2);
                CGContextStrokeEllipseInRect(ctx, echoRect);
                CGContextRestoreGState(ctx);
            }
        }
    }

    // 2. Scroll state check (keep pointer strictly anchored at hotspot — ZERO drift/nudge!)
    BOOL scrollActive = NO;
    NSTimeInterval scrollElapsed = 0.0;
    CGFloat scrollEnv = 0.0;
    CGFloat scrollDirX = 0.0;
    CGFloat scrollDirY = 0.0;
    BOOL scrollVertical = YES;
    if (self.scrollStartTime > 0.0) {
        NSTimeInterval dur = fmax(0.28, self.scrollDuration);
        scrollElapsed = now - self.scrollStartTime;
        if (scrollElapsed >= 0.0 && scrollElapsed < dur) {
            scrollActive = YES;
            CGFloat fadeIn = (CGFloat)fmin(1.0, scrollElapsed / 0.05);
            CGFloat fadeOut = (CGFloat)fmin(1.0, (dur - scrollElapsed) / 0.14);
            scrollEnv = fadeIn * fadeOut;
            // macOS CG scroll: dy < 0 scrolls down (content moves up, wheel/trackpad scrolls down)
            if (fabs(self.scrollDy) >= fabs(self.scrollDx)) {
                scrollVertical = YES;
                scrollDirY = (self.scrollDy <= 0.0) ? 1.0 : -1.0;
            } else {
                scrollVertical = NO;
                scrollDirX = (self.scrollDx >= 0.0) ? -1.0 : 1.0;
            }
        }
    }

    // Subtle micro-pulse during live typing
    CGFloat typeScale = 1.0;
    if (self.typingPulseTime > 0.0) {
        NSTimeInterval tel = now - self.typingPulseTime;
        if (tel >= 0.0 && tel < 0.16) {
            typeScale = 1.0 + 0.045 * sin((tel / 0.16) * M_PI);
        }
    }

    CGFloat combinedScale = fmax(0.01, self.popScale * self.clickScale * self.flightScale * typeScale);
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY + self.popOffsetY);
    NSString *shape = self.cursorShape.length > 0 ? self.cursorShape : @"arrow";
    if (self.typingActive) {
        shape = @"ibeam";
    }
    BOOL isIBeam = !self.followingRealCursor
        && ([shape isEqualToString:@"ibeam"] || [shape isEqualToString:@"ibeam_vertical"]);
    BOOL showScrollBadge = scrollActive && !self.followingRealCursor && !isIBeam;
    CGFloat cursorRightExtent = 15.0; // Computed from actual drawn cursor image/glyph width

    if (!self.followingRealCursor) {
        // Stationary anchor halo ring during scroll so the scroll origin stays visually locked
        if (showScrollBadge) {
            CGFloat anchorR = 5.5 + 1.2 * sin(scrollElapsed * 10.0);
            CGRect ringRect = CGRectMake(hotspot.x - anchorR, hotspot.y - anchorR, anchorR * 2.0, anchorR * 2.0);
            CGContextSaveGState(ctx);
            CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.45 * scrollEnv);
            CGContextSetLineWidth(ctx, 1.25);
            CGContextStrokeEllipseInRect(ctx, ringRect);
            CGContextRestoreGState(ctx);
        }

        // Active drag grab contact dot right beneath the tip
        if (self.isDragging) {
            CGFloat gr = 3.8;
            CGRect grabRect = CGRectMake(hotspot.x - gr, hotspot.y - gr, gr * 2.0, gr * 2.0);
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, 0.85);
            CGContextFillEllipseInRect(ctx, grabRect);
            CGContextRestoreGState(ctx);
        }

        // Halo's signature minimalist white-fill / crisp-outline vector cursor across ALL semantic states
        // (inherits every real macOS pointer state cleanly without drawing macOS's black system bitmap!).
        BOOL isHand = [shape isEqualToString:@"hand"] || [shape isEqualToString:@"pointing_hand"];
        BOOL isOpenHand = [shape isEqualToString:@"open_hand"];
        BOOL isClosedHand = [shape isEqualToString:@"closed_hand"] || [shape isEqualToString:@"grab"];
        BOOL isCrosshair = [shape isEqualToString:@"crosshair"];
        BOOL isResizeEW = [shape isEqualToString:@"resize_ew"];
        BOOL isResizeNS = [shape isEqualToString:@"resize_ns"];
        BOOL isResizeNWSE = [shape isEqualToString:@"resize_nwse"];
        BOOL isResizeNESW = [shape isEqualToString:@"resize_nesw"];
        BOOL isZoomIn = [shape isEqualToString:@"zoom_in"];
        BOOL isZoomOut = [shape isEqualToString:@"zoom_out"];
        BOOL isNotAllowed = [shape isEqualToString:@"not_allowed"];
        BOOL showBusyOrb = [shape isEqualToString:@"busy"];

        if (isIBeam) {
            // Halo's original slim, delicate hairline vector I-beam (horizontal or vertical layout)
            CGFloat halfH = 6.2 * combinedScale;
            CGFloat serifW = 2.3 * combinedScale;
            CGFloat stemW = 1.0;
            CGFloat caretBreath = self.typingActive ? (0.82 + 0.18 * sin(now * 6.5)) : 1.0;
            CGFloat outR = lerpF(1.0, 0.06, dm);
            CGFloat outG = lerpF(1.0, 0.06, dm);
            CGFloat outB = lerpF(1.0, 0.08, dm);
            CGFloat fgR = lerpF(0.08, 0.98, dm);
            CGFloat fgG = lerpF(0.08, 0.98, dm);
            CGFloat fgB = lerpF(0.11, 1.00, dm);

            CGContextSaveGState(ctx);
            if ([shape isEqualToString:@"ibeam_vertical"]) {
                CGContextTranslateCTM(ctx, hotspot.x, hotspot.y);
                CGContextRotateCTM(ctx, M_PI * 0.5);
                CGContextTranslateCTM(ctx, -hotspot.x, -hotspot.y);
            }
            CGContextSetLineCap(ctx, kCGLineCapButt);
            CGContextSetLineWidth(ctx, stemW + 1.0);
            CGContextSetRGBStrokeColor(ctx, outR, outG, outB, 0.78 * caretBreath);
            CGContextBeginPath(ctx);
            CGContextMoveToPoint(ctx, hotspot.x, hotspot.y - halfH - 0.5);
            CGContextAddLineToPoint(ctx, hotspot.x, hotspot.y + halfH + 0.5);
            CGContextMoveToPoint(ctx, hotspot.x - serifW - 0.5, hotspot.y - halfH);
            CGContextAddLineToPoint(ctx, hotspot.x + serifW + 0.5, hotspot.y - halfH);
            CGContextMoveToPoint(ctx, hotspot.x - serifW - 0.5, hotspot.y + halfH);
            CGContextAddLineToPoint(ctx, hotspot.x + serifW + 0.5, hotspot.y + halfH);
            CGContextStrokePath(ctx);

            CGContextSetLineWidth(ctx, stemW);
            CGContextSetRGBStrokeColor(ctx, fgR, fgG, fgB, 0.98 * caretBreath);
            CGContextBeginPath(ctx);
            CGContextMoveToPoint(ctx, hotspot.x, hotspot.y - halfH);
            CGContextAddLineToPoint(ctx, hotspot.x, hotspot.y + halfH);
            CGContextMoveToPoint(ctx, hotspot.x - serifW, hotspot.y - halfH);
            CGContextAddLineToPoint(ctx, hotspot.x + serifW, hotspot.y - halfH);
            CGContextMoveToPoint(ctx, hotspot.x - serifW, hotspot.y + halfH);
            CGContextAddLineToPoint(ctx, hotspot.x + serifW, hotspot.y + halfH);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            cursorRightExtent = 8.0 * combinedScale;
        } else if (isResizeEW || isResizeNS || isResizeNWSE || isResizeNESW) {
            CGFloat deg = isResizeEW ? 0.0 : (isResizeNS ? 90.0 : (isResizeNWSE ? 45.0 : -45.0));
            [self drawResizeCursorInContext:ctx center:hotspot scale:combinedScale angleDeg:deg darkMix:dm];
            cursorRightExtent = 12.0 * combinedScale;
        } else if (isCrosshair) {
            [self drawCrosshairCursorInContext:ctx center:hotspot scale:combinedScale darkMix:dm];
            cursorRightExtent = 11.0 * combinedScale;
        } else if (isZoomIn || isZoomOut) {
            [self drawZoomCursorInContext:ctx center:hotspot scale:combinedScale zoomIn:isZoomIn];
            cursorRightExtent = 14.0 * combinedScale;
        } else {
            // Signature Halo minimalist white rounded-chevron vector cursor
            CGFloat grabFactor = isClosedHand ? 0.92 : 1.0;
            CGFloat s = 11.5 * combinedScale * grabFactor;
            CGFloat pointerDeg = self.useAbsoluteAngle ? self.tiltAngleDeg : (-42.0 + self.tiltAngleDeg);
            CGPathRef ptrPath = [self createPointerPathWithOrigin:hotspot scale:s angleDeg:pointerDeg];

            // Pre-grab subtle halo ring for open_hand
            if (isOpenHand && !self.isDragging) {
                CGFloat r = 4.6 * combinedScale;
                CGContextSaveGState(ctx);
                CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.55);
                CGContextSetLineWidth(ctx, 1.25);
                CGContextStrokeEllipseInRect(ctx, CGRectMake(hotspot.x - r, hotspot.y - r, r * 2.0, r * 2.0));
                CGContextRestoreGState(ctx);
            }

            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, ptrPath);
            CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
            CGContextFillPath(ctx);
            CGContextRestoreGState(ctx);

            CGFloat borderAlpha = lerpF(0.92, 0.28, dm);
            if (isHand || isClosedHand) {
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, ptrPath);
                CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.92);
                CGContextSetLineWidth(ctx, isClosedHand ? 1.65 : 1.45);
                CGContextSetLineJoin(ctx, kCGLineJoinRound);
                CGContextStrokePath(ctx);
                CGContextRestoreGState(ctx);
            } else if (borderAlpha > 0.01) {
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, ptrPath);
                CGFloat br = lerpF(0.07, 0.0, dm);
                CGFloat bg = lerpF(0.07, 0.0, dm);
                CGFloat bb = lerpF(0.09, 0.0, dm);
                CGContextSetRGBStrokeColor(ctx, br, bg, bb, borderAlpha);
                CGContextSetLineWidth(ctx, 1.35);
                CGContextSetLineJoin(ctx, kCGLineJoinRound);
                CGContextStrokePath(ctx);
                CGContextRestoreGState(ctx);
            }
            CGPathRelease(ptrPath);
            cursorRightExtent = 14.5 * combinedScale;

            if (isNotAllowed) {
                CGPoint bCenter = CGPointMake(hotspot.x + 14.0 * combinedScale, hotspot.y + 15.0 * combinedScale);
                [self drawNotAllowedBadgeAt:bCenter radius:4.8 * combinedScale inContext:ctx];
                cursorRightExtent = fmax(cursorRightExtent, 21.0 * combinedScale);
            } else if (showBusyOrb) {
                CGPoint orbCenter = CGPointMake(hotspot.x + 14.0 * combinedScale, hotspot.y + 15.0 * combinedScale);
                [self drawBusyOrbAt:orbCenter radius:4.8 * combinedScale now:now inContext:ctx];
                cursorRightExtent = fmax(cursorRightExtent, 21.0 * combinedScale);
            }
        }

        // 2B. Crisp inline Scroll Status Icon (mouse-wheel capsule + animated wheel bead + directional arrows)
        if (showScrollBadge) {
            CGFloat badgeAnchorY = hotspot.y + 9.5 * combinedScale;
            CGFloat badgeCx = kHotspotX + fmax(25.0, cursorRightExtent + 10.5) + (scrollVertical ? 0.0 : 3.5);
            CGFloat badgeCy = badgeAnchorY;
            CGFloat capW = scrollVertical ? 11.0 : 18.0;
            CGFloat capH = scrollVertical ? 18.0 : 11.0;
            CGFloat capR = 5.5;
            CGRect capRect = CGRectMake(badgeCx - capW * 0.5, badgeCy - capH * 0.5, capW, capH);
            CGPathRef capPath = CGPathCreateWithRoundedRect(capRect, capR, capR, NULL);

            CGFloat bgR = lerpF(1.0, 0.12, dm);
            CGFloat bgG = lerpF(1.0, 0.12, dm);
            CGFloat bgB = lerpF(1.0, 0.15, dm);
            CGFloat rimR = lerpF(0.10, 0.94, dm);
            CGFloat rimG = lerpF(0.10, 0.94, dm);
            CGFloat rimB = lerpF(0.13, 0.97, dm);

            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, capPath);
            CGContextSetRGBFillColor(ctx, bgR, bgG, bgB, 0.92 * scrollEnv);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, capPath);
            CGContextSetRGBStrokeColor(ctx, rimR, rimG, rimB, 0.72 * scrollEnv);
            CGContextSetLineWidth(ctx, 1.25);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(capPath);

            // Animated inner wheel bead gliding smoothly along the scroll direction
            CGFloat beadPhase = (CGFloat)fmod(scrollElapsed * 2.5, 1.0);
            CGFloat beadTravel = lerpF(-4.2, 4.2, beadPhase);
            CGFloat beadAlpha = (0.35 + 0.65 * sin(beadPhase * M_PI)) * scrollEnv;
            CGFloat beadX = badgeCx + (scrollVertical ? 0.0 : scrollDirX * beadTravel);
            CGFloat beadY = badgeCy + (scrollVertical ? scrollDirY * beadTravel : 0.0);
            CGFloat beadR = 2.0;
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, beadAlpha);
            CGContextFillEllipseInRect(ctx, CGRectMake(beadX - beadR, beadY - beadR, beadR * 2.0, beadR * 2.0));
            CGContextRestoreGState(ctx);

            // Two cascading directional chevrons just outside the capsule pointing in the scroll direction
            CGFloat angleRad = atan2(scrollDirY, scrollDirX);
            CGFloat baseOffset = (scrollVertical ? capH * 0.5 : capW * 0.5) + 4.0;
            for (int c = 0; c < 2; c++) {
                CGFloat ph = (CGFloat)fmod(scrollElapsed * 2.5 + (CGFloat)c * 0.45, 1.0);
                CGFloat dist = baseOffset + 5.0 * ph;
                CGFloat ca = sin(ph * M_PI) * 0.95 * scrollEnv;
                CGPoint pos = CGPointMake(badgeCx + scrollDirX * dist, badgeCy + scrollDirY * dist);
                [self drawChevronInContext:ctx
                                    center:pos
                                      size:5.6
                                  angleRad:angleRad
                                     alpha:ca
                                         r:1.0
                                         g:0.40
                                         b:0.22];
            }
            cursorRightExtent = (badgeCx - kHotspotX) + capW * 0.5 + (scrollVertical ? 6.0 : 12.0);
        }
    }

    CGFloat anchorY = self.followingRealCursor
        ? hotspot.y
        : (isIBeam ? hotspot.y : (hotspot.y + 9.5 * combinedScale));
    CGFloat textOffsetX = self.followingRealCursor
        ? 2.0
        : (isIBeam ? fmax(11.0, cursorRightExtent + 4.0) : fmax(22.0, cursorRightExtent + 8.0));

    // Unified, non-redundant visual mode cues:
    // - `spinner` (thinking/executing/loading): NO left spinner ring — clean text + gentle animated ellipsis only
    // - `waveform` (speaking/hearing): left 4-bar audio-reactive waveform + clean text (no trailing ellipsis)
    // - `live` (standby/muted): left calm dot (breathing when listening, static muted ink when muted) + clean text (no trailing ellipsis)
    // - `pointer` / `typing` / `hotkey`: cursor shape + action label (+ caret/IME for typing, no ellipsis for hotkey)
    BOOL hasLeadingVisualGlyph = !showScrollBadge && !self.typingActive && !self.hotkeyActive
        && (self.visualMode == HaloVisualModeWaveform || self.visualMode == HaloVisualModeLive);
    if (hasLeadingVisualGlyph && self.labelAlpha > 0.01) {
        CGFloat la = self.labelAlpha;
        CGFloat glyphX = kHotspotX + textOffsetX;
        if (self.visualMode == HaloVisualModeWaveform) {
            CGFloat lvl = fmax(0.0, fmin(1.0, self.audioLevel));
            CGFloat barW = 1.9;
            CGFloat barGap = 1.9;
            for (int b = 0; b < 4; b++) {
                CGFloat wave = 0.5 + 0.5 * sin(now * 9.0 + (CGFloat)b * 1.15);
                CGFloat amp = (b == 1 || b == 2) ? 1.0 : 0.72;
                CGFloat barH = 3.0 + (2.2 + 8.6 * lvl) * (0.35 + 0.65 * wave) * amp;
                CGRect br = CGRectMake(
                    glyphX + (CGFloat)b * (barW + barGap),
                    anchorY - barH * 0.5,
                    barW,
                    barH
                );
                CGPathRef bp = CGPathCreateWithRoundedRect(br, 0.95, 0.95, NULL);
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, bp);
                CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, (0.68 + 0.32 * lvl) * la);
                CGContextFillPath(ctx);
                CGContextRestoreGState(ctx);
                CGPathRelease(bp);
            }
            textOffsetX += 18.0;
        } else if (self.visualMode == HaloVisualModeLive) {
            BOOL isMutedLabel = [self.statusLabel containsString:@"静音"];
            CGFloat lvl = isMutedLabel ? 0.0 : fmax(0.0, fmin(1.0, self.audioLevel));
            CGFloat dotR = 2.75;
            CGFloat dcx = glyphX + dotR + 0.5;
            CGContextSaveGState(ctx);
            if (isMutedLabel) {
                CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, 0.36 * la);
                CGContextFillEllipseInRect(ctx, CGRectMake(dcx - dotR, anchorY - dotR, dotR * 2.0, dotR * 2.0));
            } else {
                CGFloat pulse = 0.5 + 0.5 * sin(now * 3.0);
                CGFloat haloR = dotR + 1.5 + 2.0 * fmax(lvl, pulse * 0.38);
                CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, (0.12 + 0.22 * lvl) * la);
                CGContextFillEllipseInRect(ctx, CGRectMake(dcx - haloR, anchorY - haloR, haloR * 2.0, haloR * 2.0));
                CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, (0.76 + 0.24 * fmax(lvl, pulse)) * la);
                CGContextFillEllipseInRect(ctx, CGRectMake(dcx - dotR, anchorY - dotR, dotR * 2.0, dotR * 2.0));
            }
            CGContextRestoreGState(ctx);
            textOffsetX += 11.5;
        }
    }

    // 3. Strictly single-line compact status label + optional concurrency badge (+N)
    if (self.statusLabel.length > 0 && self.labelAlpha > 0.01) {
        static NSFont *sCachedFont = nil;
        static NSFont *sCachedKeycapFont = nil;
        static NSFont *sCachedBadgeFont = nil;
        static NSParagraphStyle *sSingleLineStyle = nil;
        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{
            sCachedFont = [NSFont fontWithName:@"Maple Mono NF CN" size:12.0];
            if (!sCachedFont) {
                sCachedFont = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
            }
            // Native macOS system UI font (SF Pro) for crisp modifier/key glyphs (⌘ ⇧ ⌥ ⌃ ⎋ ↵)
            sCachedKeycapFont = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
            sCachedBadgeFont = [NSFont monospacedDigitSystemFontOfSize:10.0 weight:NSFontWeightSemibold];
            NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
            ps.lineBreakMode = NSLineBreakByTruncatingTail;
            ps.allowsDefaultTighteningForTruncation = YES;
            sSingleLineStyle = [ps copy];
        });
        NSFont *font = sCachedFont;

        BOOL isHotkeyBadge = self.hotkeyActive;
        BOOL allowEllipsis = !self.typingActive && !isHotkeyBadge && !hasLeadingVisualGlyph && !showScrollBadge;
        BOOL hasEllipsis = allowEllipsis && (self.visualMode == HaloVisualModeSpinner);
        NSString *baseText = [[self.statusLabel stringByReplacingOccurrencesOfString:@"\r" withString:@" "]
                              stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
        if (!self.typingActive && !isHotkeyBadge) {
            if ([baseText hasSuffix:@"…"]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 1];
            } else if ([baseText hasSuffix:@"..."]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 3];
            }
        }

        CGFloat la = self.labelAlpha;
        CGFloat textSlideX = self.followingRealCursor ? 0.0 : (1.0 - fmin(1.0, self.popScale)) * -6.0;
        CGFloat textX = kHotspotX + textOffsetX + textSlideX;

        // Measure compact IME tag (during typing) + concurrency badge ("+2", etc.) up front
        NSString *imeTagText = (self.typingActive && self.imeLabel.length > 0) ? self.imeLabel : nil;
        CGFloat imeReserveW = 0.0;
        CGFloat imeW = 0.0;
        NSSize imeSz = NSZeroSize;
        NSDictionary *imeAttrs = nil;
        if (imeTagText) {
            imeAttrs = @{
                NSFontAttributeName: [NSFont systemFontOfSize:9.5 weight:NSFontWeightSemibold],
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.86 * la],
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            imeSz = [imeTagText sizeWithAttributes:imeAttrs];
            imeW = ceil(fmin(imeSz.width, 32.0)) + 8.0;
            imeReserveW = imeW + 5.0;
        }

        NSString *badgeText = self.statusBadge.length > 0 ? self.statusBadge : nil;
        CGFloat badgeReserveW = 0.0;
        CGFloat badgeW = 0.0;
        NSSize badgeSz = NSZeroSize;
        NSDictionary *badgeAttrs = nil;
        if (badgeText) {
            badgeAttrs = @{
                NSFontAttributeName: sCachedBadgeFont,
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:1.0 green:0.42 blue:0.22 alpha:0.96 * la],
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            badgeSz = [badgeText sizeWithAttributes:badgeAttrs];
            badgeW = ceil(fmin(badgeSz.width, 46.0)) + 10.0;
            badgeReserveW = badgeW + 6.0;
        }

        CGFloat rightEdgeLimit = fmin(kWindowWidth - 16.0, textX + 276.0);
        CGFloat tailEndX = textX;

        if (isHotkeyBadge) {
            // Clean borderless, background-free inline hotkey copy ("按下了 ⌘ C…")
            NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
            NSMutableAttributedString *line = [[NSMutableAttributedString alloc] init];
            [line appendAttributedString:[[NSAttributedString alloc] initWithString:@"按下了 "
                                                                         attributes:@{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: inkColor,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            }]];
            [line appendAttributedString:[[NSAttributedString alloc] initWithString:baseText
                                                                         attributes:@{
                NSFontAttributeName: sCachedKeycapFont,
                NSForegroundColorAttributeName: inkColor,
                NSKernAttributeName: @0.3,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            }]];

            NSSize lineSz = [line size];
            CGFloat maxTextW = fmax(40.0, rightEdgeLimit - textX - badgeReserveW);
            CGFloat clampedW = fmin(lineSz.width, maxTextW);
            CGFloat lineY = anchorY - lineSz.height * 0.5;
            [line drawWithRect:NSMakeRect(textX, lineY, clampedW + 2.0, lineSz.height + 2.0)
                       options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)];
            tailEndX = textX + clampedW;
        } else {
            NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
            NSDictionary *attrs = @{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: inkColor,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            NSSize baseSz = [baseText sizeWithAttributes:attrs];
            CGFloat suffixReserveW = hasEllipsis ? 18.0 : (self.typingActive ? (6.0 + imeReserveW) : 0.0);
            CGFloat maxTextW = fmax(40.0, rightEdgeLimit - textX - suffixReserveW - badgeReserveW);
            CGFloat clampedW = fmin(baseSz.width, maxTextW);
            CGFloat textY = anchorY - baseSz.height * 0.5;
            NSRect textRect = NSMakeRect(textX, textY, maxTextW, baseSz.height + 2.0);
            [baseText drawWithRect:textRect
                           options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                        attributes:attrs];
            tailEndX = textX + clampedW;

            if (self.typingActive) {
                // Smooth pulsing hairline typing caret right at the end of live typed preview
                CGFloat caretBlink = 0.28 + 0.72 * (0.5 + 0.5 * sin(now * 9.0));
                CGFloat caretX = textX + clampedW + 2.5;
                CGFloat caretH = fmax(10.5, baseSz.height - 2.5);
                CGRect caretRect = CGRectMake(caretX, anchorY - caretH * 0.5, 1.2, caretH);
                CGContextSaveGState(ctx);
                CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, caretBlink * la);
                CGContextFillRect(ctx, caretRect);
                CGContextRestoreGState(ctx);
                tailEndX = caretX + 3.0;
            } else if (hasEllipsis) {
                CGFloat dotStartX = textX + clampedW + 2.0;
                CGFloat cycle = (CGFloat)fmod(now * 2.6, 3.0);
                for (int d = 0; d < 3; d++) {
                    CGFloat dist = cycle - (CGFloat)d * 0.48;
                    CGFloat glow = 0.0;
                    if (dist >= 0.0 && dist < 1.15) {
                        glow = sin((dist / 1.15) * M_PI);
                    }
                    CGFloat dotOp = 0.24 + 0.76 * glow;
                    NSColor *dotColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:dotOp * la];
                    NSDictionary *dAttrs = @{
                        NSFontAttributeName: font,
                        NSForegroundColorAttributeName: dotColor,
                    };
                    NSRect dRect = NSMakeRect(dotStartX + d * 5.0, textY, 10.0, baseSz.height + 2.0);
                    [@"." drawInRect:dRect withAttributes:dAttrs];
                }
                tailEndX = dotStartX + 16.0;
            }
        }

        if (imeTagText && imeAttrs) {
            CGFloat imeX = tailEndX + 4.0;
            CGFloat imeH = 14.5;
            CGRect imeRect = CGRectMake(imeX, anchorY - imeH * 0.5, imeW, imeH);
            CGPathRef imePath = CGPathCreateWithRoundedRect(imeRect, 4.0, 4.0, NULL);
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, imePath);
            CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, lerpF(0.08, 0.14, dm) * la);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, imePath);
            CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, lerpF(0.20, 0.28, dm) * la);
            CGContextSetLineWidth(ctx, 0.7);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(imePath);

            CGFloat iTextX = imeX + (imeW - fmin(imeSz.width, 32.0)) * 0.5;
            CGFloat iTextY = anchorY - imeSz.height * 0.5;
            [imeTagText drawWithRect:NSMakeRect(iTextX, iTextY, imeW - 4.0, imeSz.height + 1.0)
                             options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                          attributes:imeAttrs];
            tailEndX = imeX + imeW;
        }

        if (badgeText && badgeAttrs) {
            CGFloat badgeX = tailEndX + 5.0;
            CGFloat badgeH = 15.5;
            CGRect badgeRect = CGRectMake(badgeX, anchorY - badgeH * 0.5, badgeW, badgeH);
            CGPathRef badgePath = CGPathCreateWithRoundedRect(badgeRect, badgeH * 0.5, badgeH * 0.5, NULL);
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, badgePath);
            CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, lerpF(0.13, 0.20, dm) * la);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, badgePath);
            CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, lerpF(0.32, 0.44, dm) * la);
            CGContextSetLineWidth(ctx, 0.75);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(badgePath);

            CGFloat bTextX = badgeX + (badgeW - fmin(badgeSz.width, 46.0)) * 0.5;
            CGFloat bTextY = anchorY - badgeSz.height * 0.5;
            [badgeText drawWithRect:NSMakeRect(bTextX, bTextY, badgeW - 6.0, badgeSz.height + 1.0)
                            options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                         attributes:badgeAttrs];
        }
    }
}

@end

// MARK: - Main 120Hz Controller

@interface HaloCursorController : NSObject
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) HaloCursorView *cursorView;
@property(nonatomic, strong) NSWindow *circleWindow;
@property(nonatomic, strong) HaloCircleOverlayView *circleView;
@property(nonatomic, strong) NSTimer *animTimer;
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

static CGEventRef haloCursorMouseTapCallback(
    CGEventTapProxy proxy,
    CGEventType type,
    CGEventRef event,
    void *userInfo
) {
    (void)proxy;
    HaloCursorController *controller = (__bridge HaloCursorController *)userInfo;
    if (!controller) return event;
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        if (controller.mouseEventTap) {
            CGEventTapEnable(controller.mouseEventTap, true);
        }
        return event;
    }
    if (CGEventGetIntegerValueField(event, kCGEventSourceUserData) == kHaloSyntheticEventTag) {
        return event;
    }
    CGPoint pt = CGEventGetLocation(event);
    [controller snapFollowToCGPoint:pt];
    return event;
}

@implementation HaloCursorController

- (instancetype)init {
    self = [super init];
    if (self) {
        NSRect screenFrame = [[NSScreen mainScreen] frame];
        _curX = screenFrame.size.width * 0.5;
        _curY = screenFrame.size.height * 0.45;
        _targetX = _curX;
        _targetY = _curY;
        _velX = 0.0;
        _velY = 0.0;
        _desiredVisible = NO;
        _followMouse = NO;
        _detachedForTask = NO;
        _hasResumePos = NO;
        _resumePosCG = CGPointZero;
        _returningHome = NO;
        _curAlpha = 0.0;
        _popScale = 0.25;
        _popVel = 0.0;
        _popOffsetY = 8.0;
        _popOffsetVel = 0.0;
        _tiltDeg = 0.0;
        _curAudioLevel = 0.0;
        _targetAudioLevel = 0.0;
        _hideStartTime = 0.0;
        _clickStartTime = 0.0;
        _initializedPos = NO;
        _bezierActive = NO;
        _isDragging = NO;
        _dragFadeStartTime = 0.0;
        _circlePhase = HaloCirclePhaseNone;
        _circleCommandTime = 0.0;
        _lastActiveCommandTime = 0.0;
        _curDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        _targetDarkMix = _curDarkMix;
        _lastTickTime = [NSDate timeIntervalSinceReferenceDate];
        _lastThemeCheckTime = _lastTickTime;

        // 1. Full-screen action & hand-drawn circle overlay window
        // Keep NSWindowSharingReadOnly so external screen recorders (OBS/QuickTime/Screen Studio)
        // cleanly capture Halo's demo animations, while Halo's own SCContentFilter excludes it by PID + title.
        _circleWindow = [[NSWindow alloc] initWithContentRect:screenFrame
                                                    styleMask:NSWindowStyleMaskBorderless
                                                      backing:NSBackingStoreBuffered
                                                        defer:YES];
        _circleWindow.title = @"__halo_circle_overlay__";
        _circleWindow.sharingType = NSWindowSharingReadOnly;
        _circleWindow.opaque = NO;
        _circleWindow.backgroundColor = [NSColor clearColor];
        _circleWindow.hasShadow = NO;
        _circleWindow.ignoresMouseEvents = YES;
        _circleWindow.level = NSScreenSaverWindowLevel;
        _circleWindow.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
            | NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehaviorStationary
            | NSWindowCollectionBehaviorIgnoresCycle;
        _circleView = [[HaloCircleOverlayView alloc] initWithFrame:NSMakeRect(0, 0, screenFrame.size.width, screenFrame.size.height)];
        _circleView.darkMix = _curDarkMix;
        _circleView.lastPaintedDirtyRect = NSZeroRect;
        _circleWindow.contentView = _circleView;

        // 2. Virtual cursor window (stays above the overlay layer)
        NSRect rect = NSMakeRect(0, 0, kWindowWidth, kWindowHeight);
        _window = [[NSWindow alloc] initWithContentRect:rect
                                              styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered
                                                  defer:YES];
        _window.title = @"__halo_cursor_overlay__";
        _window.sharingType = NSWindowSharingReadOnly;
        _window.opaque = NO;
        _window.backgroundColor = [NSColor clearColor];
        _window.hasShadow = NO;
        _window.ignoresMouseEvents = YES;
        _window.level = NSScreenSaverWindowLevel + 1;
        _window.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
            | NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehaviorStationary
            | NSWindowCollectionBehaviorIgnoresCycle;
        _window.alphaValue = 0.0;

        _cursorView = [[HaloCursorView alloc] initWithFrame:rect];
        _cursorView.darkMix = _curDarkMix;
        _window.contentView = _cursorView;

        [self updateWindowFrame];

        [[NSDistributedNotificationCenter defaultCenter]
            addObserver:self
               selector:@selector(handleSystemThemeChanged:)
                   name:@"AppleInterfaceThemeChangedNotification"
                 object:nil];

        _cachedPrimaryH = [self primaryScreenHeight];
        _lastWinX = -1e9;
        _lastWinY = -1e9;
        _lastIdleRedrawTime = 0.0;
        _lastCircleBreathRedrawTime = 0.0;
        _targetFps = 120;

        // Timer starts lazily on demand and pauses whenever completely idle & hidden (0% idle CPU).
        _animTimer = nil;

        // 0-lag HID-level CGEventTap on main CFRunLoop
        CGEventMask cgMask =
            CGEventMaskBit(kCGEventMouseMoved) |
            CGEventMaskBit(kCGEventLeftMouseDragged) |
            CGEventMaskBit(kCGEventRightMouseDragged) |
            CGEventMaskBit(kCGEventOtherMouseDragged);
        _mouseEventTap = CGEventTapCreate(
            kCGSessionEventTap,
            kCGHeadInsertEventTap,
            kCGEventTapOptionListenOnly,
            cgMask,
            haloCursorMouseTapCallback,
            (__bridge void *)self
        );
        if (_mouseEventTap) {
            _mouseEventTapSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, _mouseEventTap, 0);
            if (_mouseEventTapSource) {
                CFRunLoopAddSource(CFRunLoopGetMain(), _mouseEventTapSource, kCFRunLoopCommonModes);
                CGEventTapEnable(_mouseEventTap, true);
            }
        } else {
            __weak HaloCursorController *weakSelf = self;
            NSEventMask moveMask = NSEventMaskMouseMoved
                | NSEventMaskLeftMouseDragged
                | NSEventMaskRightMouseDragged
                | NSEventMaskOtherMouseDragged;
            _mouseMoveMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:moveMask handler:^(NSEvent *ev) {
                (void)ev;
                HaloCursorController *strongSelf = weakSelf;
                if (!strongSelf) return;
                [strongSelf syncFollowMouseImmediately];
            }];
        }
    }
    return self;
}

- (void)ensureAnimTimerRunning {
    if (!self.animTimer) {
        NSInteger fps = (self.targetFps >= 30 && self.targetFps <= 120) ? self.targetFps : 120;
        self.lastTickTime = [NSDate timeIntervalSinceReferenceDate];
        self.animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / (double)fps)
                                                          target:self
                                                        selector:@selector(tick:)
                                                        userInfo:nil
                                                         repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:self.animTimer forMode:NSRunLoopCommonModes];
    }
}

- (void)updateTargetFps:(NSInteger)fps {
    NSInteger clamped = (fps < 60) ? 60 : ((fps > 120) ? 120 : fps);
    if (self.targetFps == clamped) return;
    self.targetFps = clamped;
    if (self.animTimer) {
        [self pauseAnimTimer];
        [self ensureAnimTimerRunning];
    }
}

- (void)invalidateCircleOverlayDirtyRect {
    NSRect curRect = [self.circleView computeActiveDirtyRect];
    NSRect prevRect = self.circleView.lastPaintedDirtyRect;
    NSRect dirty = NSIsEmptyRect(prevRect)
        ? curRect
        : (NSIsEmptyRect(curRect) ? prevRect : NSUnionRect(prevRect, curRect));
    dirty = NSIntersectionRect(dirty, self.circleView.bounds);
    self.circleView.lastPaintedDirtyRect = curRect;
    if (!NSIsEmptyRect(dirty)) {
        [self.circleView setNeedsDisplayInRect:dirty];
    }
}

- (void)pauseAnimTimer {
    if (self.animTimer) {
        [self.animTimer invalidate];
        self.animTimer = nil;
    }
}

- (void)dealloc {
    [self pauseAnimTimer];
    [[NSDistributedNotificationCenter defaultCenter] removeObserver:self];
    if (_mouseEventTapSource) {
        CFRunLoopRemoveSource(CFRunLoopGetMain(), _mouseEventTapSource, kCFRunLoopCommonModes);
        CFRelease(_mouseEventTapSource);
        _mouseEventTapSource = NULL;
    }
    if (_mouseEventTap) {
        CFMachPortInvalidate(_mouseEventTap);
        CFRelease(_mouseEventTap);
        _mouseEventTap = NULL;
    }
    if (_mouseMoveMonitor) {
        [NSEvent removeMonitor:_mouseMoveMonitor];
        _mouseMoveMonitor = nil;
    }
}

- (void)snapFollowToCGPoint:(CGPoint)mouseCg {
    if (!self.desiredVisible || !self.followMouse || self.detachedForTask
        || self.bezierActive || self.returningHome
        || self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw) {
        return;
    }
    CGFloat nx = mouseCg.x + 18.0;
    CGFloat ny = mouseCg.y + 9.0;
    if (fabs(nx - self.curX) > 0.05 || fabs(ny - self.curY) > 0.05) {
        self.curX = nx;
        self.curY = ny;
        self.targetX = nx;
        self.targetY = ny;
        self.velX = 0.0;
        self.velY = 0.0;
        [self updateWindowFrame];
    }
}

- (void)syncFollowMouseImmediately {
    if (!self.desiredVisible || !self.followMouse || self.detachedForTask
        || self.bezierActive || self.returningHome
        || self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw) {
        return;
    }
    [self snapFollowToCGPoint:[self currentMouseInCGCoords]];
}

- (void)handleSystemThemeChanged:(NSNotification *)note {
    (void)note;
    dispatch_async(dispatch_get_main_queue(), ^{
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
    });
}

- (CGFloat)primaryScreenHeight {
    NSArray<NSScreen *> *screens = [NSScreen screens];
    return screens.count > 0 ? screens[0].frame.size.height : 900.0;
}

- (CGPoint)currentMouseInCGCoords {
    NSPoint p = [NSEvent mouseLocation];
    return CGPointMake(p.x, [self primaryScreenHeight] - p.y);
}

- (void)positionCircleOverlayForCGPoint:(CGPoint)ptCG {
    CGFloat primaryH = [self primaryScreenHeight];
    NSPoint appKitPt = NSMakePoint(ptCG.x, primaryH - ptCG.y);
    NSScreen *target = [NSScreen mainScreen];
    for (NSScreen *scr in [NSScreen screens]) {
        if (NSPointInRect(appKitPt, scr.frame)) {
            target = scr;
            break;
        }
    }
    if (!target) return;
    NSRect f = target.frame;
    if (!NSEqualRects(self.circleWindow.frame, f)) {
        [self.circleWindow setFrame:f display:NO];
        self.circleView.frame = NSMakeRect(0, 0, f.size.width, f.size.height);
    }
    self.circleView.screenOriginCG = CGPointMake(f.origin.x, primaryH - (f.origin.y + f.size.height));
}

- (void)ensureOverlayVisibleAtCGPoint:(CGPoint)ptCG {
    if (self.circlePhase == HaloCirclePhaseNone) {
        [self positionCircleOverlayForCGPoint:ptCG];
    }
    if (!self.circleWindow.isVisible) {
        [self.circleWindow orderFrontRegardless];
        if (self.window.isVisible) {
            [self.window orderFrontRegardless];
        }
    }
}

- (void)clearCircleOnly {
    self.circlePhase = HaloCirclePhaseNone;
    self.circleView.drawProgress = 0.0;
    self.circleView.strokeAlpha = 0.0;
    self.circleView.hintAlpha = 0.0;
    self.circleView.hintOffsetY = 0.0;
    self.circleView.hintLabel = @"";
}

- (void)clearCircleOverlay {
    [self clearCircleOnly];
    self.isDragging = NO;
    self.dragFadeStartTime = 0.0;
    self.circleView.dragAlpha = 0.0;
    [self.circleView clearTrail];
    self.circleView.lastPaintedDirtyRect = NSZeroRect;
    [self.circleView setNeedsDisplay:YES];
    [self.circleWindow orderOut:nil];
}

- (void)finishHideAndReset {
    self.curAlpha = 0.0;
    self.popScale = 0.85;
    self.popVel = 0.0;
    self.popOffsetY = 0.0;
    self.popOffsetVel = 0.0;
    self.followMouse = NO;
    self.detachedForTask = NO;
    self.returningHome = NO;
    self.bezierActive = NO;
    self.isDragging = NO;
    self.mirrorSystemCursor = NO;
    self.lastGlideStepTime = 0.0;
    self.initializedPos = NO;
    self.lastWinX = -1e9;
    self.lastWinY = -1e9;
    self.cursorView.followingRealCursor = NO;
    self.cursorView.isDragging = NO;
    self.cursorView.typingActive = NO;
    self.cursorView.hotkeyActive = NO;
    self.cursorView.imeLabel = @"";
    self.cursorView.cursorShape = @"arrow";
    self.cursorView.mirrorSystemCursor = NO;
    self.cursorView.mirroredCursorImage = nil;
    self.cursorView.mirroredCursorHotSpot = NSZeroPoint;
    self.pendingArrivalShape = nil;
    self.pendingArrivalAction = nil;
    self.cursorView.clickScale = 1.0;
    self.cursorView.flightScale = 1.0;
    self.cursorView.tiltAngleDeg = 0.0;
    self.cursorView.statusLabel = @"";
    self.cursorView.statusBadge = @"";
    self.window.alphaValue = 0.0;
    [self.window orderOut:nil];
}

- (void)startDissolveHideAt:(NSTimeInterval)now saveResume:(BOOL)saveResume {
    self.returningHome = NO;
    self.bezierActive = NO;
    self.isDragging = NO;
    self.mirrorSystemCursor = NO;
    self.lastGlideStepTime = 0.0;
    self.cursorView.isDragging = NO;
    self.cursorView.typingActive = NO;
    self.cursorView.hotkeyActive = NO;
    self.cursorView.imeLabel = @"";
    self.cursorView.statusBadge = @"";
    self.cursorView.cursorShape = @"arrow";
    self.cursorView.mirrorSystemCursor = NO;
    self.cursorView.mirroredCursorImage = nil;
    self.cursorView.mirroredCursorHotSpot = NSZeroPoint;
    self.pendingArrivalShape = nil;
    self.pendingArrivalAction = nil;

    if (saveResume && self.detachedForTask && self.initializedPos) {
        self.resumePosCG = CGPointMake(self.curX, self.curY);
        self.hasResumePos = YES;
    } else if (!saveResume) {
        self.hasResumePos = NO;
    }

    if (self.desiredVisible || self.window.isVisible) {
        if (self.desiredVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
    } else {
        // Already hidden — still ensure detached state resets cleanly
        self.detachedForTask = NO;
        self.initializedPos = NO;
    }
}

- (void)startReturnHomeAt:(NSTimeInterval)now fast:(BOOL)fast {
    (void)fast;
    // Smoothly dissolve in place when task ends, preserving last position so follow-up
    // questions in the same session reappear right from where the virtual cursor left off.
    [self startDissolveHideAt:now saveResume:YES];
}

- (void)updateWindowFrame {
    CGFloat primaryH = self.cachedPrimaryH > 0.0 ? self.cachedPrimaryH : [self primaryScreenHeight];
    CGFloat winX = self.curX - kHotspotX;
    CGFloat winY = primaryH - self.curY - (kWindowHeight - kHotspotY);
    if (self.followMouse && self.cursorView.statusLabel.length > 0) {
        NSPoint cocoaPt = NSMakePoint(self.curX, primaryH - self.curY);
        NSScreen *curScreen = [NSScreen mainScreen];
        for (NSScreen *scr in [NSScreen screens]) {
            if (NSPointInRect(cocoaPt, scr.frame)) {
                curScreen = scr;
                break;
            }
        }
        if (curScreen) {
            CGFloat maxRightX = NSMaxX(curScreen.frame) - 220.0;
            if (winX + kHotspotX > maxRightX) {
                winX = maxRightX - kHotspotX;
                winY -= 16.0; // Nudge slightly below the hardware pointer when near right display edge
            }
        }
    }
    if (fabs(winX - self.lastWinX) > 0.05 || fabs(winY - self.lastWinY) > 0.05) {
        self.lastWinX = winX;
        self.lastWinY = winY;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        [self.window setFrameOrigin:NSMakePoint(winX, winY)];
        [CATransaction commit];
    }
}

- (BOOL)refreshMirroredSystemCursor {
    // Simulated cursor renders Halo's own isolated vector shapes strictly from semantic state,
    // never mirroring or leaking the user's real hardware macOS cursor bitmap.
    return NO;
}

- (void)tick:(NSTimer *)timer {
    (void)timer;
    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    CGFloat dt = (CGFloat)(now - self.lastTickTime);
    self.lastTickTime = now;
    if (dt < 0.001) dt = 0.001;
    if (dt > 0.033) dt = 0.033;

    if (now - self.lastThemeCheckTime >= 0.5) {
        self.lastThemeCheckTime = now;
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        self.cachedPrimaryH = [self primaryScreenHeight];
    }

    BOOL overlayHasTrail = [self.circleView pruneTrailAtTime:now];
    BOOL overlayActive = (self.circlePhase != HaloCirclePhaseNone)
        || (self.circleView.dragAlpha > 0.005)
        || self.isDragging
        || overlayHasTrail;

    if (!self.window.isVisible && !self.desiredVisible && !self.returningHome && !overlayActive) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        if (self.circleWindow.isVisible) {
            [self.circleWindow orderOut:nil];
        }
        [self pauseAnimTimer];
        return;
    }

    BOOL needsRedraw = NO;
    BOOL needsCircleRedraw = overlayHasTrail;

    CGFloat dTheme = self.targetDarkMix - self.curDarkMix;
    if (fabs(dTheme) > 0.003) {
        CGFloat k = 1.0 - exp(-dt * 8.5);
        self.curDarkMix += dTheme * k;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        needsRedraw = YES;
        needsCircleRedraw = YES;
    } else if (self.curDarkMix != self.targetDarkMix) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        needsRedraw = YES;
        needsCircleRedraw = YES;
    }

    CGFloat dLvl = self.targetAudioLevel - self.curAudioLevel;
    if (fabs(dLvl) > 0.004) {
        self.curAudioLevel += dLvl * fmin(1.0, dt * 18.0);
        self.cursorView.audioLevel = self.curAudioLevel;
    }

    // Drag trail fade-out after release
    if (!self.isDragging && self.dragFadeStartTime > 0.0) {
        NSTimeInterval df = now - self.dragFadeStartTime;
        CGFloat t = (CGFloat)fmin(1.0, fmax(0.0, df / kDragTrailFadeDuration));
        self.circleView.dragAlpha = pow(1.0 - t, 1.5);
        needsCircleRedraw = YES;
        if (t >= 1.0) {
            self.dragFadeStartTime = 0.0;
            self.circleView.dragAlpha = 0.0;
        }
    }

    if (self.followMouse && !self.detachedForTask && !self.bezierActive && !self.returningHome
        && self.circlePhase != HaloCirclePhaseSwoop && self.circlePhase != HaloCirclePhaseDraw) {
        [self syncFollowMouseImmediately];
    }

    // 1A. Hand-Drawn Circle & Slow-Fade Prompt State Machine
    if (self.circlePhase == HaloCirclePhaseDraw) {
        NSTimeInterval elapsed = now - self.circlePhaseStart;
        CGFloat drawDur = 0.42;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / drawDur));
        CGFloat eased = easeInOutNatural(lin);

        CGPoint tip = haloHandDrawnPoint(self.circleCenter, self.circleRx, self.circleRy, eased);
        self.curX = tip.x;
        self.curY = tip.y;
        self.targetX = tip.x;
        self.targetY = tip.y;
        [self updateWindowFrame];

        self.circleView.drawProgress = eased;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.breathPhase = (CGFloat)(now * 3.0);
        CGFloat hintFadeIn = (eased > 0.65) ? fmin(1.0, (eased - 0.65) / 0.35) : 0.0;
        self.circleView.hintAlpha = hintFadeIn * hintFadeIn * (3.0 - 2.0 * hintFadeIn);
        self.circleView.hintOffsetY = (1.0 - self.circleView.hintAlpha) * 4.0;
        needsCircleRedraw = YES;

        self.cursorView.useAbsoluteAngle = NO;
        self.cursorView.tiltAngleDeg = sin(lin * M_PI * 2.0) * 5.0;
        needsRedraw = YES;

        if (lin >= 1.0) {
            self.circlePhase = HaloCirclePhaseHold;
            self.circlePhaseStart = now;
            self.circleView.drawProgress = 1.0;
            self.circleView.hintAlpha = 1.0;
            self.circleView.hintOffsetY = 0.0;
            // Park pointer calmly beside the circle rim — stay visible while task runs!
            self.targetX = self.circleCenter.x + self.circleRx * 0.78 + 10.0;
            self.targetY = self.circleCenter.y + self.circleRy * 0.78 + 10.0;
            self.cursorView.tiltAngleDeg = 0.0;
        }
    } else if (self.circlePhase == HaloCirclePhaseHold) {
        // Throttle subtle breathing pulse to ~30Hz (indistinguishable visually, cuts full-screen
        // compositor/WindowServer traffic during concurrent screen recording by 4x).
        if (now - self.lastCircleBreathRedrawTime >= 0.033) {
            self.lastCircleBreathRedrawTime = now;
            self.circleView.breathPhase = (CGFloat)(now * 2.8);
            self.circleView.hintAlpha = 1.0;
            self.circleView.hintOffsetY = 0.0;
            needsCircleRedraw = YES;
        }

        if (now - self.circlePhaseStart >= self.circleHoldSec) {
            self.circlePhase = HaloCirclePhaseFade;
            self.circlePhaseStart = now;
        }
    } else if (self.circlePhase == HaloCirclePhaseFade) {
        CGFloat t = (CGFloat)fmin(1.0, (now - self.circlePhaseStart) / 1.60);
        CGFloat fade = pow(1.0 - t, 1.35);
        self.circleView.strokeAlpha = fade;
        self.circleView.hintAlpha = fade;
        self.circleView.hintOffsetY = -5.0 * t;
        self.circleView.breathPhase = (CGFloat)(now * 2.8);
        needsCircleRedraw = YES;
        if (t >= 1.0) {
            [self clearCircleOnly];
            needsCircleRedraw = YES;
            // If this circle was a standalone guide (no newer desktop action after it),
            // gracefully glide the pointer back home into the user's real cursor.
            if (self.desiredVisible && !self.returningHome && self.detachedForTask
                && self.lastActiveCommandTime <= self.circleCommandTime + 0.05) {
                [self startReturnHomeAt:now fast:NO];
            }
        }
    }

    // 1B. Movement: Return-Home Flight vs Active Bezier Glide vs Spring Settle
    if (self.returningHome) {
        NSTimeInterval elapsed = now - self.returnStartTime;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / fmax(0.14, self.returnDuration)));
        CGFloat t = easeInOutCubic(lin);
        CGFloat omt = 1.0 - t;

        // Dynamically home in on the user's LIVE real mouse position!
        CGPoint liveMouse = [self currentMouseInCGCoords];
        CGPoint ctrl = CGPointMake(
            (self.returnStart.x + liveMouse.x) * 0.5,
            (self.returnStart.y + liveMouse.y) * 0.5 - self.returnArcH
        );

        self.curX = omt * omt * self.returnStart.x + 2.0 * omt * t * ctrl.x + t * t * liveMouse.x;
        self.curY = omt * omt * self.returnStart.y + 2.0 * omt * t * ctrl.y + t * t * liveMouse.y;
        [self updateWindowFrame];

        if (lin < 0.85) {
            [self.circleView appendTrailPointCG:CGPointMake(self.curX, self.curY) atTime:now];
            needsCircleRedraw = YES;
        }

        CGFloat tanX = 2.0 * omt * (ctrl.x - self.returnStart.x) + 2.0 * t * (liveMouse.x - ctrl.x);
        CGFloat bankDecay = 1.0 - fmax(0.0, (lin - 0.65) / 0.35);
        self.cursorView.useAbsoluteAngle = NO;
        self.cursorView.tiltAngleDeg = fmax(-8.5, fmin(8.5, tanX * 0.014)) * bankDecay;
        self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.05;

        // Label fades softly early so the pure pointer glides home cleanly
        self.cursorView.labelAlpha = fmax(0.0, 1.0 - lin * 3.0);

        // Smooth seamless merge into the user's real cursor tip in the final 28%
        CGFloat mergeT = (lin > 0.72) ? ((lin - 0.72) / 0.28) : 0.0;
        CGFloat mergeEase = mergeT * mergeT * (3.0 - 2.0 * mergeT);
        self.popScale = lerpF(1.0, 0.84, mergeEase);
        self.popOffsetY = 0.0;
        self.curAlpha = 1.0 - mergeEase;
        self.window.alphaValue = self.curAlpha;
        self.cursorView.popScale = self.popScale;
        self.cursorView.popOffsetY = 0.0;
        needsRedraw = YES;

        if (lin >= 1.0) {
            [self finishHideAndReset];
        }
    } else if (self.circlePhase == HaloCirclePhaseDraw) {
        // Pointer tip is locked to the active circle stroke above
    } else if (self.bezierActive) {
        NSTimeInterval elapsed = now - self.bezierStartTime;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / fmax(0.06, self.bezierDuration)));
        CGFloat t = easeInOutNatural(lin);
        CGFloat omt = 1.0 - t;

        self.curX = omt * omt * self.bezierStart.x + 2.0 * omt * t * self.bezierControl.x + t * t * self.bezierEnd.x;
        self.curY = omt * omt * self.bezierStart.y + 2.0 * omt * t * self.bezierControl.y + t * t * self.bezierEnd.y;
        [self updateWindowFrame];

        // Record trail sample for subtle eye-trackable motion ribbon
        [self.circleView appendTrailPointCG:CGPointMake(self.curX, self.curY) atTime:now];
        needsCircleRedraw = YES;

        CGFloat tanX = 2.0 * omt * (self.bezierControl.x - self.bezierStart.x) + 2.0 * t * (self.bezierEnd.x - self.bezierControl.x);
        CGFloat tanY = 2.0 * omt * (self.bezierControl.y - self.bezierStart.y) + 2.0 * t * (self.bezierEnd.y - self.bezierControl.y);
        if (self.bezierRocketMode) {
            self.cursorView.useAbsoluteAngle = YES;
            self.cursorView.tiltAngleDeg = atan2(tanY, tanX) * (180.0 / M_PI) + 90.0;
            self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.20;
        } else {
            self.cursorView.useAbsoluteAngle = NO;
            self.cursorView.tiltAngleDeg = fmax(-8.5, fmin(8.5, tanX * 0.015));
            self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.075;
        }
        needsRedraw = YES;

        if (lin >= 1.0) {
            self.bezierActive = NO;
            self.curX = self.bezierEnd.x;
            self.curY = self.bezierEnd.y;
            self.targetX = self.bezierEnd.x;
            self.targetY = self.bezierEnd.y;
            self.velX = 0.0;
            self.velY = 0.0;
            self.cursorView.useAbsoluteAngle = NO;
            self.cursorView.tiltAngleDeg = 0.0;
            self.cursorView.flightScale = 1.0;
            [self updateWindowFrame];

            if (self.pendingArrivalShape.length > 0) {
                self.cursorView.cursorShape = self.pendingArrivalShape;
                self.pendingArrivalShape = nil;
                needsRedraw = YES;
            }
            if (self.pendingArrivalAction.length > 0) {
                NSString *act = self.pendingArrivalAction;
                self.pendingArrivalAction = nil;
                if ([act isEqualToString:@"click"]) {
                    self.clickStartTime = now;
                    [self.cursorView triggerRippleAt:now style:HaloRippleStyleLeft];
                    needsRedraw = YES;
                } else if ([act isEqualToString:@"right_click"]) {
                    self.clickStartTime = now;
                    [self.cursorView triggerRippleAt:now style:HaloRippleStyleRight];
                    needsRedraw = YES;
                } else if ([act isEqualToString:@"scroll"]) {
                    self.cursorView.scrollStartTime = now;
                    self.cursorView.scrollDuration = self.pendingScrollDuration > 0.0
                        ? self.pendingScrollDuration
                        : kScrollEffectDuration;
                    self.cursorView.scrollDx = self.pendingScrollDx;
                    self.cursorView.scrollDy = self.pendingScrollDy;
                    needsRedraw = YES;
                }
            }

            if (self.circlePhase == HaloCirclePhaseSwoop) {
                self.circlePhase = HaloCirclePhaseDraw;
                self.circlePhaseStart = now;
                self.circleView.centerCG = self.circleCenter;
                self.circleView.rx = self.circleRx;
                self.circleView.ry = self.circleRy;
                self.circleView.drawProgress = 0.01;
                self.circleView.strokeAlpha = 1.0;
                [self.circleWindow orderFrontRegardless];
                [self.window orderFrontRegardless];
                needsCircleRedraw = YES;
            }
        }
    } else if (!self.followMouse) {
        CGFloat dx = self.targetX - self.curX;
        CGFloat dy = self.targetY - self.curY;
        if (fabs(dx) > 0.12 || fabs(dy) > 0.12 || fabs(self.velX) > 1.0 || fabs(self.velY) > 1.0) {
            CGFloat omega = self.isDragging ? 90.0 : 28.0;
            CGFloat ax = omega * omega * dx - 2.0 * omega * self.velX;
            CGFloat ay = omega * omega * dy - 2.0 * omega * self.velY;
            self.velX += ax * dt;
            self.velY += ay * dt;
            self.curX += self.velX * dt;
            self.curY += self.velY * dt;
            [self updateWindowFrame];
            if (self.isDragging) {
                self.circleView.dragEndCG = CGPointMake(self.curX, self.curY);
                needsCircleRedraw = YES;
            }
        } else if (dx != 0.0 || dy != 0.0) {
            self.curX = self.targetX;
            self.curY = self.targetY;
            self.velX = 0.0;
            self.velY = 0.0;
            [self updateWindowFrame];
            if (self.isDragging) {
                self.circleView.dragEndCG = CGPointMake(self.curX, self.curY);
                needsCircleRedraw = YES;
            }
        }

        CGFloat targetTilt = fmax(-6.5, fmin(6.5, self.velX * 0.0045));
        if (fabs(targetTilt - self.tiltDeg) > 0.04) {
            self.tiltDeg += (targetTilt - self.tiltDeg) * fmin(1.0, dt * 16.0);
            self.cursorView.useAbsoluteAngle = NO;
            self.cursorView.tiltAngleDeg = self.tiltDeg;
            needsRedraw = YES;
        }
    }

    // 2. Pop-in vs Calm Fade-out (non-detached)
    if (!self.returningHome) {
        if (self.desiredVisible) {
            if (!self.window.isVisible) {
                [self.window orderFrontRegardless];
            }
            CGFloat aScale = 440.0 * (1.0 - self.popScale) - 24.0 * self.popVel;
            self.popVel += aScale * dt;
            self.popScale += self.popVel * dt;

            CGFloat aOff = 380.0 * (0.0 - self.popOffsetY) - 24.0 * self.popOffsetVel;
            self.popOffsetVel += aOff * dt;
            self.popOffsetY += self.popOffsetVel * dt;

            if (self.curAlpha < 1.0) {
                self.curAlpha = fmin(1.0, self.curAlpha + dt * 7.5);
                self.window.alphaValue = self.curAlpha;
                self.cursorView.labelAlpha = self.curAlpha;
                needsRedraw = YES;
            } else if (self.cursorView.labelAlpha < 1.0) {
                self.cursorView.labelAlpha = fmin(1.0, self.cursorView.labelAlpha + dt * 8.0);
                needsRedraw = YES;
            }

            if (fabs(1.0 - self.popScale) > 0.002 || fabs(self.popVel) > 0.01 || fabs(self.popOffsetY) > 0.05) {
                self.cursorView.popScale = self.popScale;
                self.cursorView.popOffsetY = self.popOffsetY;
                needsRedraw = YES;
            } else if (self.popScale != 1.0 || self.popOffsetY != 0.0) {
                self.popScale = 1.0;
                self.popVel = 0.0;
                self.popOffsetY = 0.0;
                self.popOffsetVel = 0.0;
                self.cursorView.popScale = 1.0;
                self.cursorView.popOffsetY = 0.0;
                needsRedraw = YES;
            }
        } else {
            // Smooth, calm in-place dissolve (zero downward drop, zero snap back to real mouse)
            NSTimeInterval elapsed = now - self.hideStartTime;
            CGFloat dur = 0.34;
            CGFloat t = (CGFloat)fmin(1.0, fmax(0.0, elapsed / dur));
            if (t < 1.0) {
                CGFloat ease = t * t * (3.0 - 2.0 * t);
                self.popScale = lerpF(1.0, 0.90, ease);
                self.popOffsetY = 0.0;
                self.curAlpha = 1.0 - ease;
                self.window.alphaValue = self.curAlpha;
                self.cursorView.popScale = self.popScale;
                self.cursorView.popOffsetY = 0.0;
                self.cursorView.labelAlpha = fmax(0.0, 1.0 - ease * 1.25);
                needsRedraw = YES;
            } else {
                [self finishHideAndReset];
            }
        }
    }

    // 3. Click tactile press-down & elastic rebound (or sustained drag press)
    if (self.isDragging) {
        CGFloat targetCs = 0.84;
        if (fabs(self.cursorView.clickScale - targetCs) > 0.003) {
            self.cursorView.clickScale += (targetCs - self.cursorView.clickScale) * fmin(1.0, dt * 22.0);
            needsRedraw = YES;
        }
    } else if (self.clickStartTime > 0.0) {
        NSTimeInterval elapsed = now - self.clickStartTime;
        if (elapsed < kClickPressDuration) {
            CGFloat t = (CGFloat)(elapsed / kClickPressDuration);
            CGFloat cs;
            if (t < 0.30) {
                CGFloat u = t / 0.30;
                cs = 1.0 - 0.24 * sin(u * M_PI * 0.5);
            } else {
                CGFloat u = (t - 0.30) / 0.70;
                cs = 0.76 + 0.24 * (1.0 - pow(1.0 - u, 2.0)) + 0.06 * sin(u * M_PI);
            }
            self.cursorView.clickScale = cs;
            needsRedraw = YES;
        } else {
            self.clickStartTime = 0.0;
            self.cursorView.clickScale = 1.0;
            needsRedraw = YES;
        }
    }

    if ([self.cursorView hasActiveRipplesAt:now]) {
        needsRedraw = YES;
    }
    if ([self.cursorView hasActiveScrollAt:now]) {
        needsRedraw = YES;
    }
    if (self.cursorView.typingPulseTime > 0.0 && (now - self.cursorView.typingPulseTime) < 0.18) {
        needsRedraw = YES;
    }

    if (self.mirrorSystemCursor && self.desiredVisible && !self.returningHome && (now - self.lastCursorMirrorTime >= 0.016)) {
        self.lastCursorMirrorTime = now;
        if ([self refreshMirroredSystemCursor]) {
            needsRedraw = YES;
        }
    }

    if (self.desiredVisible && !self.returningHome && self.curAlpha > 0.05) {
        if (self.cursorView.typingActive ||
            self.cursorView.hotkeyActive ||
            self.cursorView.visualMode == HaloVisualModeWaveform ||
            self.cursorView.visualMode == HaloVisualModeSpinner ||
            self.cursorView.visualMode == HaloVisualModeLive ||
            [self.cursorView.cursorShape isEqualToString:@"busy"] ||
            [self.cursorView.statusLabel hasSuffix:@"…"] ||
            [self.cursorView.statusLabel hasSuffix:@"..."]) {
            if (now - self.lastIdleRedrawTime >= 0.024) {
                self.lastIdleRedrawTime = now;
                needsRedraw = YES;
            }
        }
    }

    if (needsRedraw) {
        [self.cursorView setNeedsDisplay:YES];
    }
    if (needsCircleRedraw) {
        [self invalidateCircleOverlayDirtyRect];
        if (!self.circleWindow.isVisible) {
            [self.circleWindow orderFrontRegardless];
            if (self.window.isVisible) {
                [self.window orderFrontRegardless];
            }
        }
    } else if (self.circleWindow.isVisible && !overlayActive) {
        self.circleView.lastPaintedDirtyRect = NSZeroRect;
        [self.circleWindow orderOut:nil];
    }
}

- (void)applyVisualModeString:(NSString *)modeStr {
    if ([modeStr isEqualToString:@"waveform"]) {
        self.cursorView.visualMode = HaloVisualModeWaveform;
    } else if ([modeStr isEqualToString:@"spinner"]) {
        self.cursorView.visualMode = HaloVisualModeSpinner;
    } else if ([modeStr isEqualToString:@"live"]) {
        self.cursorView.visualMode = HaloVisualModeLive;
    } else if ([modeStr isEqualToString:@"pointer"]) {
        self.cursorView.visualMode = HaloVisualModePointer;
    }
}

- (void)launchBezierToPoint:(CGPoint)endPt duration:(NSTimeInterval)dur atTime:(NSTimeInterval)now {
    CGPoint startPt = CGPointMake(self.curX, self.curY);
    CGFloat dist = hypot(endPt.x - startPt.x, endPt.y - startPt.y);
    if (dist > 8.0) {
        CGFloat arcH = fmin(dist * 0.09, 36.0);
        // Gentle graceful arc slightly upward (or subtly curved)
        self.bezierStart = startPt;
        self.bezierControl = CGPointMake(
            (startPt.x + endPt.x) * 0.5,
            (startPt.y + endPt.y) * 0.5 - arcH
        );
        self.bezierEnd = endPt;
        self.bezierStartTime = now;
        NSTimeInterval naturalFallback = fmin(fmax(0.12 + sqrt(dist) * 0.0102 + dist * 0.000062, 0.15), 0.56);
        self.bezierDuration = dur > 0.0
            ? fmin(fmax(dur, 0.08), 0.85)
            : naturalFallback;
        self.bezierRocketMode = NO;
        self.bezierActive = YES;
        [self ensureOverlayVisibleAtCGPoint:endPt];
        [self.circleView appendTrailPointCG:startPt atTime:now];
    } else {
        self.bezierActive = NO;
    }
    self.targetX = endPt.x;
    self.targetY = endPt.y;
}

- (void)handlePayload:(NSDictionary *)dict {
    NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
    NSString *label = [dict[@"label"] isKindOfClass:[NSString class]] ? dict[@"label"] : nil;
    NSString *modeStr = [dict[@"mode"] isKindOfClass:[NSString class]] ? dict[@"mode"] : nil;
    NSNumber *nx = [dict[@"x"] isKindOfClass:[NSNumber class]] ? dict[@"x"] : nil;
    NSNumber *ny = [dict[@"y"] isKindOfClass:[NSNumber class]] ? dict[@"y"] : nil;
    NSNumber *nw = [dict[@"width"] isKindOfClass:[NSNumber class]] ? dict[@"width"] : nil;
    NSNumber *nh = [dict[@"height"] isKindOfClass:[NSNumber class]] ? dict[@"height"] : nil;
    NSNumber *ndx = [dict[@"dx"] isKindOfClass:[NSNumber class]] ? dict[@"dx"] : nil;
    NSNumber *ndy = [dict[@"dy"] isKindOfClass:[NSNumber class]] ? dict[@"dy"] : nil;
    NSNumber *durNum = [dict[@"duration"] isKindOfClass:[NSNumber class]] ? dict[@"duration"] : nil;
    NSNumber *lvl = [dict[@"level"] isKindOfClass:[NSNumber class]] ? dict[@"level"] : nil;
    NSNumber *followNum = [dict[@"follow"] isKindOfClass:[NSNumber class]] ? dict[@"follow"] : nil;
    NSNumber *forceFollowNum = [dict[@"forceFollow"] isKindOfClass:[NSNumber class]] ? dict[@"forceFollow"] : nil;
    NSNumber *resumeLastNum = [dict[@"resumeFromLast"] isKindOfClass:[NSNumber class]] ? dict[@"resumeFromLast"] : nil;
    NSNumber *holdNum = [dict[@"holdSeconds"] isKindOfClass:[NSNumber class]] ? dict[@"holdSeconds"] : nil;
    NSString *shapeStr = [dict[@"shape"] isKindOfClass:[NSString class]] ? dict[@"shape"] : nil;
    NSString *imeStr = [dict[@"ime"] isKindOfClass:[NSString class]] ? dict[@"ime"] : nil;
    NSString *badgeStr = [dict[@"badge"] isKindOfClass:[NSString class]] ? dict[@"badge"] : nil;
    NSNumber *mirrorNum = [dict[@"mirrorSystemCursor"] isKindOfClass:[NSNumber class]] ? dict[@"mirrorSystemCursor"] : nil;

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    if ([cmd isEqualToString:@"set_fps"]) {
        NSNumber *fpsNum = [dict[@"fps"] isKindOfClass:[NSNumber class]] ? dict[@"fps"] : nil;
        if (fpsNum) {
            [self updateTargetFps:fpsNum.integerValue];
        }
        return;
    }

    if ([cmd isEqualToString:@"clear_circle"]) {
        [self clearCircleOverlay];
        return;
    }

    if ([cmd isEqualToString:@"clear_all"]) {
        [self clearCircleOverlay];
        [self startDissolveHideAt:now saveResume:NO];
        if (self.window.isVisible) {
            [self ensureAnimTimerRunning];
        }
        return;
    }

    if ([cmd isEqualToString:@"hide"]) {
        // Smoothly fade out the virtual cursor in place while saving its last position for follow-ups;
        // let any active hand-drawn circle + hint finish its slow fade!
        if (self.circlePhase != HaloCirclePhaseSwoop && self.circlePhase != HaloCirclePhaseDraw) {
            [self startDissolveHideAt:now saveResume:YES];
            if (self.window.isVisible) {
                [self ensureAnimTimerRunning];
            }
        }
        return;
    }

    // Channel 4 (Telemetry): Dedicated audio-level updates NEVER alter cursor shape,
    // semantic status label, hotkey/typing state, or cursor visibility!
    BOOL isPassiveAudioTick = [cmd isEqualToString:@"audio_level"]
        || ([cmd isEqualToString:@"mode"] && label == nil && !nx && !ny && lvl != nil && !(forceFollowNum && forceFollowNum.boolValue));
    if (isPassiveAudioTick) {
        if (lvl) {
            self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
        }
        return;
    }

    // Do not let background status/mode pings interrupt an active spatial gesture
    // (circle-drawing stroke, active drag, or active 120Hz glide).
    BOOL hardGestureActive = (self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw)
        || self.isDragging
        || ((now - self.lastGlideStepTime) < 0.18);
    if (hardGestureActive && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"])) {
        if (lvl) {
            self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
        }
        if (badgeStr != nil) {
            self.cursorView.statusBadge = badgeStr;
            [self.cursorView setNeedsDisplay:YES];
        }
        return;
    }
    // During scroll visual fade-out, allow label transitions to update cleanly,
    // but suppress `forceFollow` so the cursor never jumps mid-scroll.
    if ([self.cursorView hasActiveScrollAt:now] && forceFollowNum && forceFollowNum.boolValue) {
        forceFollowNum = @(NO);
    }

    // Cancel any in-flight return-home seamlessly if a new command arrives
    BOOL wasReturningHome = self.returningHome;
    if (wasReturningHome) {
        self.returningHome = NO;
        self.popScale = 1.0;
        self.popOffsetY = 0.0;
        self.curAlpha = 1.0;
        self.window.alphaValue = 1.0;
        self.cursorView.popScale = 1.0;
        self.cursorView.popOffsetY = 0.0;
        self.cursorView.labelAlpha = 1.0;
    }

    BOOL wasHidden = !wasReturningHome && (!self.desiredVisible && self.curAlpha < 0.05);
    BOOL wasFollowingMouse = self.followMouse;

    BOOL isSpatialAction = [cmd isEqualToString:@"move"]
        || [cmd isEqualToString:@"glide_step"]
        || [cmd isEqualToString:@"click"]
        || [cmd isEqualToString:@"right_click"]
        || [cmd isEqualToString:@"drag_start"]
        || [cmd isEqualToString:@"drag_move"]
        || [cmd isEqualToString:@"drag_end"]
        || [cmd isEqualToString:@"scroll"]
        || [cmd isEqualToString:@"point"]
        || [cmd isEqualToString:@"circle"];

    if (isSpatialAction) {
        self.detachedForTask = YES;
    }
    if (![cmd isEqualToString:@"circle"] && ![cmd isEqualToString:@"point"]) {
        self.lastActiveCommandTime = now;
    }

    // Live system cursor mirroring control:
    // - mirrorSystemCursor: true  -> actively sample real `[NSCursor currentSystemCursor]` at 60-120Hz
    // - mirrorSystemCursor: false -> freeze the last captured real cursor snapshot before OS restores user mouse
    if (mirrorNum != nil) {
        BOOL nextMirror = mirrorNum.boolValue;
        if (nextMirror) {
            self.mirrorSystemCursor = YES;
            self.cursorView.mirrorSystemCursor = YES;
        } else {
            // Take one final snapshot while the OS pointer is STILL over the target (before Rust guard drops!)
            if (self.mirrorSystemCursor) {
                [self refreshMirroredSystemCursor];
            }
            self.mirrorSystemCursor = NO;
            self.cursorView.mirrorSystemCursor = NO;
        }
    }

    // Channel 3 (Semantic Status State) & Channel 2 (Cursor Shape):
    // Event-driven lifecycle — ZERO hardcoded expiration timers, and status/mode pings NEVER
    // clobber cursorShape, pendingArrivalShape, or pendingArrivalAction mid-flight!
    BOOL prevTypingActive = self.cursorView.typingActive;
    BOOL prevHotkeyActive = self.cursorView.hotkeyActive;
    NSString *prevStatusLabel = self.cursorView.statusLabel ?: @"";

    if ([cmd isEqualToString:@"typing"]) {
        self.cursorView.typingActive = YES;
        self.cursorView.hotkeyActive = NO;
        self.mirrorSystemCursor = NO;
        self.cursorView.mirrorSystemCursor = NO;
        self.cursorView.mirroredCursorImage = nil;
        NSString *resolvedIme = imeStr.length > 0 ? imeStr : (haloDetectActiveImeTag() ?: @"");
        self.cursorView.imeLabel = resolvedIme;
        if (self.bezierActive) {
            self.pendingArrivalShape = @"ibeam";
        } else {
            self.cursorView.cursorShape = @"ibeam";
        }
    } else if ([cmd isEqualToString:@"hotkey"]) {
        self.cursorView.typingActive = NO;
        self.cursorView.hotkeyActive = YES;
        self.cursorView.imeLabel = @"";
        // Preserve current cursor shape (e.g. ibeam when pressing ↵ after typing) unless caller explicitly specifies shape
        if (shapeStr.length > 0) {
            self.cursorView.cursorShape = shapeStr;
            self.cursorView.mirroredCursorImage = nil;
        }
    } else {
        // Explicit new semantic phase (spatial action, status change, or mode change with label/mode)
        BOOL hasSemanticTransition = isSpatialAction || label != nil || modeStr != nil;
        if (hasSemanticTransition) {
            self.cursorView.typingActive = NO;
            self.cursorView.hotkeyActive = NO;
            self.cursorView.imeLabel = @"";
        }
        if ([cmd isEqualToString:@"circle"] || [cmd isEqualToString:@"point"]) {
            self.mirrorSystemCursor = NO;
            self.cursorView.mirrorSystemCursor = NO;
            self.cursorView.mirroredCursorImage = nil;
            self.cursorView.cursorShape = @"arrow";
            self.pendingArrivalShape = nil;
            self.pendingArrivalAction = nil;
        } else if ([cmd isEqualToString:@"drag_end"]) {
            self.cursorView.cursorShape = shapeStr.length > 0 ? shapeStr : @"arrow";
            self.cursorView.mirroredCursorImage = nil;
            self.pendingArrivalShape = nil;
            self.pendingArrivalAction = nil;
        } else if ([cmd isEqualToString:@"drag_start"] || [cmd isEqualToString:@"drag_move"]) {
            self.cursorView.cursorShape = shapeStr.length > 0 ? shapeStr : @"closed_hand";
            self.pendingArrivalShape = nil;
        } else if ([cmd isEqualToString:@"glide_step"]) {
            if (shapeStr.length > 0) {
                self.cursorView.cursorShape = shapeStr;
            }
            self.pendingArrivalShape = nil;
        } else if (shapeStr.length > 0 && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"])) {
            // Only change shape on status/mode if explicitly requested; never clobber hover/flight shape!
            self.cursorView.cursorShape = shapeStr;
            self.cursorView.mirroredCursorImage = nil;
        }
    }

    if (lvl) {
        self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
    }
    if (modeStr) {
        [self applyVisualModeString:modeStr];
    } else if (isSpatialAction || [cmd isEqualToString:@"typing"] || [cmd isEqualToString:@"hotkey"]) {
        self.cursorView.visualMode = HaloVisualModePointer;
    }

    // Follow-mouse resolution:
    // - `forceFollow: true` (e.g., PTT listening): temporarily follows real mouse WITHOUT clearing `hasResumePos`
    // - `resumeFromLast: true` (same-session follow-up): reappears directly from `resumePosCG` as visible companion!
    // - Once `detachedForTask == YES`, NEVER jump back to the real mouse mid-task!
    BOOL resumeAtSaved = (resumeLastNum && resumeLastNum.boolValue && self.hasResumePos);
    if (resumeAtSaved && !(forceFollowNum && forceFollowNum.boolValue)) {
        self.detachedForTask = YES;
        self.followMouse = NO;
        if (wasHidden || wasFollowingMouse || !self.initializedPos) {
            self.curX = self.resumePosCG.x;
            self.curY = self.resumePosCG.y;
            self.targetX = self.curX;
            self.targetY = self.curY;
            self.velX = 0.0;
            self.velY = 0.0;
            self.initializedPos = YES;
            self.bezierActive = NO;
            [self updateWindowFrame];
            [self.cursorView triggerRippleAt:now style:HaloRippleStyleDetach];
        }
    } else if (forceFollowNum && forceFollowNum.boolValue) {
        self.detachedForTask = NO;
        self.followMouse = YES;
    } else if (isSpatialAction) {
        self.followMouse = NO;
    } else if (self.detachedForTask) {
        // Stay parked visibly in place at the virtual cursor's current coordinates!
        self.followMouse = NO;
    } else if (followNum != nil) {
        self.followMouse = followNum.boolValue;
    } else if ((!nx || !ny) && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"]
                                || [cmd isEqualToString:@"typing"] || [cmd isEqualToString:@"hotkey"])) {
        // Pre-detach status/listening/typing: follow real mouse until first spatial action detaches it
        self.followMouse = YES;
    }

    self.cursorView.followingRealCursor = self.followMouse;

    BOOL isCircleGuide = ([cmd isEqualToString:@"circle"] || [cmd isEqualToString:@"point"]) && nx && ny;

    if (isCircleGuide) {
        self.circleCommandTime = now;
        if (wasHidden || wasFollowingMouse || !self.initializedPos) {
            CGPoint originPt = self.hasResumePos ? self.resumePosCG : [self currentMouseInCGCoords];
            self.curX = originPt.x;
            self.curY = originPt.y;
            self.initializedPos = YES;
            [self updateWindowFrame];
            [self.cursorView triggerRippleAt:now style:HaloRippleStyleDetach];
        }

        CGPoint center = CGPointMake(nx.doubleValue, ny.doubleValue);
        CGFloat rx = nw ? fmax(26.0, fmin(260.0, nw.doubleValue * 0.5 + 14.0)) : 46.0;
        CGFloat ry = nh ? fmax(22.0, fmin(180.0, nh.doubleValue * 0.5 + 12.0)) : 28.0;

        [self positionCircleOverlayForCGPoint:center];
        self.circleCenter = center;
        self.circleRx = rx;
        self.circleRy = ry;
        self.circleHoldSec = holdNum ? fmax(1.2, holdNum.doubleValue) : 3.2;
        self.circlePhase = HaloCirclePhaseSwoop;
        self.circleView.drawProgress = 0.0;
        self.circleView.strokeAlpha = 0.0;
        self.circleView.hintAlpha = 0.0;
        self.circleView.hintOffsetY = 4.0;
        self.circleView.hintLabel = label ?: @"";

        CGPoint penStart = haloHandDrawnPoint(center, rx, ry, 0.0);
        CGFloat dist = hypot(penStart.x - self.curX, penStart.y - self.curY);
        NSTimeInterval dur = fmin(fmax(0.14 + sqrt(dist) * 0.009 + dist * 0.00005, 0.18), 0.46);
        [self launchBezierToPoint:penStart duration:dur atTime:now];
        self.followMouse = NO;
        self.cursorView.followingRealCursor = NO;
        self.cursorView.visualMode = HaloVisualModePointer;
        self.cursorView.statusLabel = @"";
        self.cursorView.statusBadge = @"";
    } else {
        if (self.followMouse) {
            if (!wasFollowingMouse || wasHidden || !self.initializedPos) {
                CGPoint mouseCg = [self currentMouseInCGCoords];
                self.curX = mouseCg.x + 18.0;
                self.curY = mouseCg.y + 9.0;
                self.targetX = self.curX;
                self.targetY = self.curY;
                self.velX = 0.0;
                self.velY = 0.0;
                self.initializedPos = YES;
                self.bezierActive = NO;
                [self updateWindowFrame];
            } else {
                self.bezierActive = NO;
            }
        } else if (nx && ny) {
            CGFloat x = nx.doubleValue;
            CGFloat y = ny.doubleValue;
            BOOL detachClone = (wasHidden || wasFollowingMouse || !self.initializedPos);
            if (detachClone) {
                // Reappear from previous simulated cursor position when continuing a session,
                // or spawn fresh from the user's real mouse on a brand-new session!
                CGPoint originPt = self.hasResumePos ? self.resumePosCG : [self currentMouseInCGCoords];
                self.curX = originPt.x;
                self.curY = originPt.y;
                self.velX = 0.0;
                self.velY = 0.0;
                self.initializedPos = YES;
                [self updateWindowFrame];
                [self.cursorView triggerRippleAt:now style:HaloRippleStyleDetach];
            }

            if ([cmd isEqualToString:@"glide_step"]) {
                // Direct 1:1 lockstep frame driven by Rust's native 120Hz CGEvent pointer stream
                self.bezierActive = NO;
                self.pendingArrivalAction = nil;
                CGFloat stepDx = x - self.curX;
                CGFloat stepDy = y - self.curY;
                CGFloat stepDist = hypot(stepDx, stepDy);
                self.curX = x;
                self.curY = y;
                self.targetX = x;
                self.targetY = y;
                self.velX = stepDx * 120.0;
                self.velY = stepDy * 120.0;
                self.lastGlideStepTime = (mirrorNum != nil && !mirrorNum.boolValue) ? 0.0 : now;
                [self updateWindowFrame];
                if (stepDist >= 1.2) {
                    [self ensureOverlayVisibleAtCGPoint:CGPointMake(x, y)];
                    [self.circleView appendTrailPointCG:CGPointMake(x, y) atTime:now];
                    [self invalidateCircleOverlayDirtyRect];
                }
                CGFloat targetTilt = (mirrorNum != nil && !mirrorNum.boolValue)
                    ? 0.0
                    : fmax(-6.5, fmin(6.5, stepDx * 0.42));
                self.tiltDeg += (targetTilt - self.tiltDeg) * 0.38;
                self.cursorView.useAbsoluteAngle = NO;
                self.cursorView.tiltAngleDeg = (fabs(self.tiltDeg) < 0.08) ? 0.0 : self.tiltDeg;
                self.cursorView.flightScale = 1.0;
                if (self.mirrorSystemCursor) {
                    self.lastCursorMirrorTime = now;
                    [self refreshMirroredSystemCursor];
                }
                [self.cursorView setNeedsDisplay:YES];
            } else if ([cmd isEqualToString:@"drag_move"]) {
                // Direct 1:1 lockstep tracking during active 120Hz drags so cursor never lags behind dragged item
                self.bezierActive = NO;
                CGFloat vx = (x - self.curX) * 120.0;
                self.curX = x;
                self.curY = y;
                self.targetX = x;
                self.targetY = y;
                self.velX = vx;
                self.velY = 0.0;
                [self updateWindowFrame];
                if (self.mirrorSystemCursor) {
                    self.lastCursorMirrorTime = now;
                    [self refreshMirroredSystemCursor];
                }
                if (self.isDragging) {
                    self.circleView.dragEndCG = CGPointMake(x, y);
                    [self invalidateCircleOverlayDirtyRect];
                }
                [self.cursorView setNeedsDisplay:YES];
            } else if ([cmd isEqualToString:@"move"] || [cmd isEqualToString:@"click"]
                       || [cmd isEqualToString:@"right_click"] || [cmd isEqualToString:@"scroll"]
                       || [cmd isEqualToString:@"drag_start"]) {
                // Channel 1 (Motion) + Channel 2 (Shape):
                // Smoothly redirect Bezier from current live coordinates without shape-flicker;
                // flush any nearly-arrived pending click/scroll feedback before starting the new glide.
                if (self.bezierActive && self.pendingArrivalAction.length > 0) {
                    CGFloat remDist = hypot(self.bezierEnd.x - self.curX, self.bezierEnd.y - self.curY);
                    if (remDist <= 24.0) {
                        NSString *prevAct = self.pendingArrivalAction;
                        if ([prevAct isEqualToString:@"click"]) {
                            [self.cursorView triggerRippleAt:now style:HaloRippleStyleLeft];
                        } else if ([prevAct isEqualToString:@"right_click"]) {
                            [self.cursorView triggerRippleAt:now style:HaloRippleStyleRight];
                        }
                    }
                }
                CGFloat dist = hypot(x - self.curX, y - self.curY);
                NSString *targetShape = shapeStr.length > 0
                    ? shapeStr
                    : ([cmd isEqualToString:@"drag_start"]
                        ? @"grab"
                        : (self.cursorView.cursorShape.length > 0 && dist <= 16.0
                            ? self.cursorView.cursorShape
                            : @"arrow"));
                if (dist > 6.0) {
                    NSTimeInterval reqDur = durNum ? durNum.doubleValue : 0.0;
                    // Only revert to arrow during longer cross-element glides; keep stable shape on micro-moves
                    if (dist > 18.0 && ![self.cursorView.cursorShape isEqualToString:targetShape]) {
                        self.cursorView.cursorShape = @"arrow";
                    }
                    self.pendingArrivalShape = targetShape;
                    if ([cmd isEqualToString:@"click"] || [cmd isEqualToString:@"right_click"] || [cmd isEqualToString:@"scroll"]) {
                        self.pendingArrivalAction = cmd;
                        self.pendingScrollDx = ndx ? ndx.doubleValue : 0.0;
                        self.pendingScrollDy = ndy ? ndy.doubleValue : -240.0;
                        self.pendingScrollDuration = durNum
                            ? fmax(0.42, durNum.doubleValue + 0.18)
                            : kScrollEffectDuration;
                    } else {
                        self.pendingArrivalAction = nil;
                    }
                    [self launchBezierToPoint:CGPointMake(x, y) duration:reqDur atTime:now];
                } else {
                    self.bezierActive = NO;
                    self.curX = x;
                    self.curY = y;
                    self.targetX = x;
                    self.targetY = y;
                    self.velX = 0.0;
                    self.velY = 0.0;
                    self.cursorView.tiltAngleDeg = 0.0;
                    self.cursorView.flightScale = 1.0;
                    self.cursorView.cursorShape = targetShape;
                    self.pendingArrivalShape = nil;
                    self.pendingArrivalAction = nil;
                    [self updateWindowFrame];
                }
            } else {
                // drag_end or other terminal spatial command at exact target
                self.bezierActive = NO;
                self.curX = x;
                self.curY = y;
                self.targetX = x;
                self.targetY = y;
                self.velX = 0.0;
                self.velY = 0.0;
                self.cursorView.tiltAngleDeg = 0.0;
                self.cursorView.flightScale = 1.0;
                self.pendingArrivalShape = nil;
                self.pendingArrivalAction = nil;
                [self updateWindowFrame];
            }
        }
    }

    if (wasHidden) {
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        self.popScale = self.followMouse ? 0.90 : 0.80;
        self.popVel = 3.2;
        self.popOffsetY = self.followMouse ? 0.0 : 3.0;
        self.popOffsetVel = self.followMouse ? 0.0 : -10.0;
        self.curAlpha = 0.0;
        self.cursorView.popScale = self.popScale;
        self.cursorView.popOffsetY = self.popOffsetY;
        self.cursorView.labelAlpha = 0.0;
    }

    if ((label != nil || badgeStr != nil || [cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"]) && !isCircleGuide) {
        NSString *prevBadge = self.cursorView.statusBadge ?: @"";
        NSString *nextBadge = badgeStr != nil
            ? badgeStr
            : (([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"]) ? @"" : prevBadge);
        BOOL badgeChanged = ![prevBadge isEqualToString:nextBadge];
        BOOL labelChanged = (label != nil && ![prevStatusLabel isEqualToString:label])
            || (prevTypingActive != self.cursorView.typingActive)
            || (prevHotkeyActive != self.cursorView.hotkeyActive);
        if (badgeChanged) {
            self.cursorView.statusBadge = nextBadge;
        }
        if (label != nil && labelChanged) {
            self.cursorView.statusLabel = label;
            if (!wasHidden && self.curAlpha > 0.85) {
                // Gentle micro cross-fade (~55ms) on genuine semantic status transitions (no harsh snap)
                self.cursorView.labelAlpha = fmin(self.cursorView.labelAlpha, 0.55);
            }
        }
        if (labelChanged || badgeChanged) {
            [self.cursorView setNeedsDisplay:YES];
        }
    }

    if (self.mirrorSystemCursor) {
        self.lastCursorMirrorTime = now;
        [self refreshMirroredSystemCursor];
    }

    // Action-specific tactile visuals (deferred to touchdown automatically when gliding)
    BOOL deferredToArrival = (self.bezierActive && self.pendingArrivalAction.length > 0);
    if ([cmd isEqualToString:@"click"] && !deferredToArrival) {
        self.clickStartTime = now;
        [self.cursorView triggerRippleAt:now style:HaloRippleStyleLeft];
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"right_click"] && !deferredToArrival) {
        self.clickStartTime = now;
        [self.cursorView triggerRippleAt:now style:HaloRippleStyleRight];
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"drag_start"]) {
        self.isDragging = YES;
        self.dragFadeStartTime = 0.0;
        self.cursorView.isDragging = YES;
        [self.cursorView triggerRippleAt:now style:HaloRippleStyleLeft];
        CGPoint pt = CGPointMake(self.targetX, self.targetY);
        [self ensureOverlayVisibleAtCGPoint:pt];
        self.circleView.dragStartCG = pt;
        self.circleView.dragEndCG = pt;
        self.circleView.dragAlpha = 1.0;
        [self invalidateCircleOverlayDirtyRect];
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"drag_end"]) {
        self.isDragging = NO;
        self.cursorView.isDragging = NO;
        self.clickStartTime = now; // Elastic rebound pop-back on release
        self.dragFadeStartTime = now;
        self.circleView.dragEndCG = CGPointMake(self.targetX, self.targetY);
        [self.cursorView triggerRippleAt:now style:HaloRippleStyleDrop];
        [self invalidateCircleOverlayDirtyRect];
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"scroll"] && !deferredToArrival) {
        self.cursorView.scrollStartTime = now;
        self.cursorView.scrollDuration = durNum
            ? fmax(0.42, durNum.doubleValue + 0.18)
            : kScrollEffectDuration;
        self.cursorView.scrollDx = ndx ? ndx.doubleValue : 0.0;
        self.cursorView.scrollDy = ndy ? ndy.doubleValue : -240.0;
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"typing"]) {
        self.cursorView.typingActive = YES;
        self.cursorView.typingPulseTime = now;
        [self.cursorView setNeedsDisplay:YES];
    } else if ([cmd isEqualToString:@"hotkey"]) {
        self.cursorView.hotkeyActive = YES;
        self.clickStartTime = now;
        [self.cursorView setNeedsDisplay:YES];
    }

    self.desiredVisible = YES;
    [self ensureAnimTimerRunning];
    if (!self.window.isVisible) {
        [self.window orderFrontRegardless];
    }
}

@end

int main(int argc, const char *argv[]) {
    (void)argc;
    (void)argv;
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];

        HaloCursorController *controller = [[HaloCursorController alloc] init];
        NSMutableArray<NSDictionary *> *pendingBatch = [NSMutableArray arrayWithCapacity:16];
        __block BOOL flushScheduled = NO;
        NSLock *batchLock = [[NSLock alloc] init];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char buf[4096];
            while (fgets(buf, sizeof(buf), stdin) != NULL) {
                NSData *data = [NSData dataWithBytes:buf length:strlen(buf)];
                NSError *err = nil;
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
                if ([obj isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)obj;
                    NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
                    BOOL needSchedule = NO;
                    [batchLock lock];
                    // Same-frame coalescing: collapse back-to-back telemetry/status/move duplicates
                    // before the main runloop drains the batch so rapid bursts never flicker!
                    // Never coalesce across a `mirrorSystemCursor` state transition (e.g. true -> false lock).
                    NSDictionary *last = pendingBatch.lastObject;
                    NSString *lastCmd = [last[@"cmd"] isKindOfClass:[NSString class]] ? last[@"cmd"] : @"";
                    id curMirror = dict[@"mirrorSystemCursor"];
                    id lastMirror = last[@"mirrorSystemCursor"];
                    BOOL sameMirror = (curMirror == lastMirror) || (curMirror != nil && [curMirror isEqual:lastMirror]);
                    if (last && (([cmd isEqualToString:@"audio_level"] && [lastCmd isEqualToString:@"audio_level"])
                                 || ([cmd isEqualToString:@"status"] && [lastCmd isEqualToString:@"status"])
                                 || ([cmd isEqualToString:@"drag_move"] && [lastCmd isEqualToString:@"drag_move"] && sameMirror)
                                 || ([cmd isEqualToString:@"glide_step"] && [lastCmd isEqualToString:@"glide_step"] && sameMirror))) {
                        pendingBatch[pendingBatch.count - 1] = dict;
                    } else {
                        [pendingBatch addObject:dict];
                    }
                    if (!flushScheduled) {
                        flushScheduled = YES;
                        needSchedule = YES;
                    }
                    [batchLock unlock];
                    if (needSchedule) {
                        dispatch_async(dispatch_get_main_queue(), ^{
                            NSArray<NSDictionary *> *batch = nil;
                            [batchLock lock];
                            batch = [pendingBatch copy];
                            [pendingBatch removeAllObjects];
                            flushScheduled = NO;
                            [batchLock unlock];
                            for (NSDictionary *item in batch) {
                                [controller handlePayload:item];
                            }
                        });
                    }
                }
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                [NSApp terminate:nil];
            });
        });

        [app run];
    }
    return 0;
}
