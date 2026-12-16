// Independent lightweight macOS virtual cursor & hand-drawn circle guide daemon for Halo.
// Runs with NSApplicationActivationPolicyProhibited (invisible to Dock/Cmd+Tab/other apps),
// listens on stdin for newline-delimited JSON commands, and renders at 120fps with:
//   - Spring pop-in ("蹦出") and smooth shrink-pop disappear ("消失") animations
//   - Critically-damped 2D spring glide + subtle velocity banking
//   - Tactile click press-rebound + expanding concentric ripple ring at the exact hotspot
//   - Live reactive 5-bar audio waveform ("waveform"), rotating spinner ("spinner"), live call dot ("live")
//   - Multi-monitor cursor-following mode (follow: true)
//   - Quadratic Bezier arc swoop + LIVE 120Hz HAND-DRAWN CIRCLE TRACING (cmd: "circle" / "point")
//     where Halo's pointer flies to the element, physically traces an organic hand-drawn loop
//     around it across any connected monitor, displays a crisp floating label, and fades cleanly
//   - Zero drop-shadow flat aesthetic with automatic Light/Dark macOS appearance polarity

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <stdio.h>

static const CGFloat kWindowWidth = 420.0;
static const CGFloat kWindowHeight = 96.0;
static const CGFloat kHotspotX = 40.0;
static const CGFloat kHotspotY = 42.0;

#define MAX_RIPPLES 4
static const NSTimeInterval kRippleDuration = 0.44;
static const NSTimeInterval kClickPressDuration = 0.24;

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

typedef struct {
    BOOL active;
    NSTimeInterval startTime;
} RippleEvent;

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

// MARK: - Full-Screen Hand-Drawn Circle Overlay View

@interface HaloCircleOverlayView : NSView
@property(nonatomic, assign) CGPoint screenOriginCG; // Top-left of this screen in global CG coords
@property(nonatomic, assign) CGPoint centerCG;
@property(nonatomic, assign) CGFloat rx;
@property(nonatomic, assign) CGFloat ry;
@property(nonatomic, assign) CGFloat drawProgress;   // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat strokeAlpha;    // 0.0 .. 1.0
@property(nonatomic, assign) CGFloat darkMix;        // 0.0 = Light, 1.0 = Dark
@property(nonatomic, assign) CGFloat breathPhase;
@property(nonatomic, copy) NSString *hintLabel;      // Independent hint pill anchored beside the circle
@property(nonatomic, assign) CGFloat hintAlpha;      // 0.0 .. 1.0 (fades in on close, slowly fades out with circle)
@property(nonatomic, assign) CGFloat hintOffsetY;    // Gentle upward float during slow fade-out
@end

@implementation HaloCircleOverlayView

- (BOOL)isFlipped {
    return YES;
}

- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] set];
    NSRectFill(dirtyRect);

    if (self.drawProgress <= 0.005 || self.strokeAlpha <= 0.005) return;

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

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

    CGFloat dm = fmax(0.0, fmin(1.0, self.darkMix));
    CGFloat alpha = self.strokeAlpha;
    CGFloat breath = 0.90 + 0.10 * sin(self.breathPhase);

    // Soft outer glow halo around the hand-drawn stroke (no interior blob obscuring UI)
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 6.2);
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.40, 0.22, 0.20 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    // Crisp outer contrast rim (legible on both bright and dark macOS surfaces)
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

    // Primary crisp hand-drawn ink stroke (vibrant warm vermilion-coral, Apple Pencil feel)
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, 2.75);
    CGContextSetRGBStrokeColor(ctx, 1.0, 0.38, 0.20, 0.96 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    CGPathRelease(path);

    // Independent floating hint pill anchored cleanly beside the circle (fades in, then slowly fades out)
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

        // Prefer right side of the circle; flip to left if near right screen edge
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

// MARK: - Pointer / Waveform / Spinner View

@interface HaloCursorView : NSView {
    RippleEvent _ripples[MAX_RIPPLES];
}
@property(nonatomic, copy) NSString *statusLabel;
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
@property(nonatomic, assign) BOOL pillLabelStyle; // Crisp pill badge when circling/pointing an element
@property(nonatomic, assign) BOOL followingRealCursor; // Hide duplicate arrow when following user's real cursor
- (void)triggerRippleAt:(NSTimeInterval)now;
- (BOOL)hasActiveRipplesAt:(NSTimeInterval)now;
@end

@implementation HaloCursorView

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (self) {
        for (int i = 0; i < MAX_RIPPLES; i++) {
            _ripples[i].active = NO;
            _ripples[i].startTime = 0.0;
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
        _pillLabelStyle = NO;
        _followingRealCursor = NO;
    }
    return self;
}

- (BOOL)isFlipped {
    return YES;
}

- (void)triggerRippleAt:(NSTimeInterval)now {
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

- (void)drawWaveformInContext:(CGContextRef)ctx center:(CGPoint)center now:(NSTimeInterval)now inkR:(CGFloat)inkR inkG:(CGFloat)inkG inkB:(CGFloat)inkB scale:(CGFloat)sc {
    const CGFloat profile[5] = { 0.42, 0.74, 1.00, 0.74, 0.42 };
    const CGFloat barW = 2.6 * sc;
    const CGFloat gap = 2.6 * sc;
    const CGFloat totalW = 5 * barW + 4 * gap;
    CGFloat startX = center.x - totalW * 0.5 + 8.0 * sc;
    CGFloat lvl = fmax(0.0, fmin(1.0, self.audioLevel));
    CGFloat eased = pow(lvl, 0.72);

    CGFloat pillW = totalW + 12.0 * sc;
    CGFloat pillH = 22.0 * sc;
    CGRect pillRect = CGRectMake(startX - 6.0 * sc, center.y - pillH * 0.5, pillW, pillH);
    CGPathRef pill = CGPathCreateWithRoundedRect(pillRect, pillH * 0.5, pillH * 0.5, NULL);
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, pill);
    CGContextSetRGBFillColor(ctx, 1.0 - inkR * 0.9, 1.0 - inkG * 0.9, 1.0 - inkB * 0.9, 0.86);
    CGContextFillPath(ctx);
    CGContextAddPath(ctx, pill);
    CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.22);
    CGContextSetLineWidth(ctx, 0.75);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(pill);

    for (int i = 0; i < 5; i++) {
        CGFloat phase = (CGFloat)(now * 5.2 + i * 0.58);
        CGFloat idle = (sin(phase) + 1.0) * 0.5 * 2.2;
        CGFloat h = (3.4 + eased * 11.5 * profile[i] + idle) * sc;
        CGFloat x = startX + i * (barW + gap);
        CGFloat y = center.y - h * 0.5;
        CGRect r = CGRectMake(x, y, barW, h);
        CGPathRef bp = CGPathCreateWithRoundedRect(r, barW * 0.5, barW * 0.5, NULL);
        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, bp);
        CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, 0.94);
        CGContextFillPath(ctx);
        CGContextRestoreGState(ctx);
        CGPathRelease(bp);
    }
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

    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) continue;
        NSTimeInterval elapsed = now - _ripples[i].startTime;
        if (elapsed < 0.0 || elapsed >= kRippleDuration) continue;

        CGFloat t = (CGFloat)(elapsed / kRippleDuration);
        CGFloat ease = 1.0 - pow(1.0 - t, 3.0);
        CGFloat fade = pow(1.0 - t, 1.45);

        CGFloat fillRadius = 3.0 + 13.0 * ease;
        CGRect fillRect = CGRectMake(kHotspotX - fillRadius, kHotspotY - fillRadius, fillRadius * 2.0, fillRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, 0.20 * fade);
        CGContextFillEllipseInRect(ctx, fillRect);
        CGContextRestoreGState(ctx);

        CGFloat ringRadius = 4.0 + 24.0 * ease;
        CGRect ringRect = CGRectMake(kHotspotX - ringRadius, kHotspotY - ringRadius, ringRadius * 2.0, ringRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.85 * fade);
        CGContextSetLineWidth(ctx, 1.85 - 1.15 * ease);
        CGContextStrokeEllipseInRect(ctx, ringRect);
        CGContextRestoreGState(ctx);
    }

    CGFloat combinedScale = fmax(0.01, self.popScale * self.clickScale * self.flightScale);
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY + self.popOffsetY);
    // Exact visual vertical center:
    // - Following real mouse: curY is placed at mouseCg.y + 9.0 (center of 18pt macOS arrow),
    //   so hotspot.y IS the exact centerline for waveform, live dot, and text.
    // - Autonomous simulated clone cursor: arrow tip is at hotspot.y and body spans ~20.5pt downward,
    //   so its exact visual center is hotspot.y + 9.5 * combinedScale.
    CGFloat anchorY = self.followingRealCursor ? hotspot.y : (hotspot.y + 9.5 * combinedScale);
    CGFloat textOffsetX = 22.0;
    BOOL forceAnimatedEllipsis = (self.visualMode == HaloVisualModeSpinner);

    if (self.visualMode == HaloVisualModeWaveform) {
        [self drawWaveformInContext:ctx center:CGPointMake(hotspot.x + 12.0, anchorY) now:now inkR:inkR inkG:inkG inkB:inkB scale:combinedScale];
        textOffsetX = 48.0;
    } else if (self.followingRealCursor) {
        // Following user's real macOS pointer: no duplicate arrow and no spinner circle —
        // keep the indicator ultra-clean directly to the right of the real mouse.
        if (self.visualMode == HaloVisualModeLive) {
            CGFloat pulse = 0.55 + 0.45 * (CGFloat)((sin(now * 4.2) + 1.0) * 0.5);
            CGFloat dotR = 3.2 + self.audioLevel * 1.8;
            CGRect dotRect = CGRectMake(hotspot.x + 5.0 - dotR, anchorY - dotR, dotR * 2.0, dotR * 2.0);
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 0.16, 0.78, 0.52, pulse);
            CGContextFillEllipseInRect(ctx, dotRect);
            CGContextRestoreGState(ctx);
            textOffsetX = 14.0;
        } else {
            textOffsetX = 2.0;
        }
    } else {
        // Autonomous simulated clone cursor (detached from real mouse; label moves with the clone)
        CGFloat s = 11.5 * combinedScale;
        CGFloat pointerDeg = self.useAbsoluteAngle ? self.tiltAngleDeg : (-42.0 + self.tiltAngleDeg);
        CGPathRef ptrPath = [self createPointerPathWithOrigin:hotspot scale:s angleDeg:pointerDeg];

        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, ptrPath);
        CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
        CGContextFillPath(ctx);
        CGContextRestoreGState(ctx);

        CGFloat borderAlpha = lerpF(0.90, 0.0, dm);
        if (borderAlpha > 0.01) {
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, ptrPath);
            CGContextSetRGBStrokeColor(ctx, 0.07, 0.07, 0.09, borderAlpha);
            CGContextSetLineWidth(ctx, 1.35);
            CGContextSetLineJoin(ctx, kCGLineJoinRound);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
        }
        CGPathRelease(ptrPath);

        if (self.visualMode == HaloVisualModeLive) {
            CGFloat pulse = 0.55 + 0.45 * (CGFloat)((sin(now * 4.2) + 1.0) * 0.5);
            CGFloat dotR = 3.2 + self.audioLevel * 2.0;
            CGRect dotRect = CGRectMake(hotspot.x + 19.0 - dotR, anchorY - dotR, dotR * 2.0, dotR * 2.0);
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 0.16, 0.78, 0.52, pulse);
            CGContextFillEllipseInRect(ctx, dotRect);
            CGContextRestoreGState(ctx);
            textOffsetX = 28.0;
        }
    }

    if (self.statusLabel.length > 0 && self.labelAlpha > 0.01) {
        static NSFont *sCachedFont = nil;
        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{
            sCachedFont = [NSFont fontWithName:@"Maple Mono NF CN" size:12.0];
            if (!sCachedFont) {
                sCachedFont = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
            }
        });
        NSFont *font = sCachedFont;

        BOOL hasEllipsis = forceAnimatedEllipsis;
        NSString *baseText = self.statusLabel;
        if ([baseText hasSuffix:@"…"]) {
            hasEllipsis = YES;
            baseText = [baseText substringToIndex:baseText.length - 1];
        } else if ([baseText hasSuffix:@"..."]) {
            hasEllipsis = YES;
            baseText = [baseText substringToIndex:baseText.length - 3];
        }

        CGFloat la = self.labelAlpha;
        CGFloat textSlideX = self.followingRealCursor ? 0.0 : (1.0 - fmin(1.0, self.popScale)) * -6.0;
        CGFloat textX = kHotspotX + textOffsetX + textSlideX;

        if (self.pillLabelStyle) {
            // Crisp warm-accent pill badge
            NSDictionary *pillAttrs = @{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:1.0 green:1.0 blue:1.0 alpha:0.98 * la],
            };
            NSSize sz = [baseText sizeWithAttributes:pillAttrs];
            CGFloat textY = anchorY - sz.height * 0.5;
            CGFloat maxW = kWindowWidth - kHotspotX - textOffsetX - 30.0;
            CGFloat bw = fmin(sz.width, maxW);
            CGFloat pillH = fmax(22.0, sz.height + 6.0);
            CGRect pillRect = CGRectMake(textX - 7.0, anchorY - pillH * 0.5, bw + 14.0, pillH);
            CGPathRef pill = CGPathCreateWithRoundedRect(pillRect, 7.0, 7.0, NULL);
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, pill);
            CGContextSetRGBFillColor(ctx, 1.0, 0.38, 0.20, 0.94 * la);
            CGContextFillPath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(pill);

            NSRect drawRect = NSMakeRect(textX, textY, bw + 2.0, sz.height + 2.0);
            [baseText drawInRect:drawRect withAttributes:pillAttrs];
        } else {
            NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
            NSDictionary *attrs = @{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: inkColor,
            };
            NSSize baseSz = [baseText sizeWithAttributes:attrs];
            // Exact sub-pixel vertical centering against anchorY (real mouse center or simulated cursor center)
            CGFloat textY = anchorY - baseSz.height * 0.5;
            NSRect textRect = NSMakeRect(textX, textY, kWindowWidth - kHotspotX - textOffsetX - 24.0, baseSz.height + 4.0);
            [baseText drawInRect:textRect withAttributes:attrs];

            if (hasEllipsis) {
                CGFloat dotStartX = textX + baseSz.width + 2.5;
                // Fluid 3-dot wave: staggered bounce + opacity pulse serves as the sole loading indicator
                CGFloat cycle = (CGFloat)fmod(now * 3.2, 3.6);
                for (int d = 0; d < 3; d++) {
                    CGFloat dist = cycle - (CGFloat)d * 0.42;
                    CGFloat wave = 0.0;
                    if (dist >= 0.0 && dist < 1.15) {
                        wave = sin((dist / 1.15) * M_PI);
                    }
                    CGFloat dotOp = 0.22 + 0.78 * wave;
                    CGFloat liftY = -2.2 * wave;
                    NSColor *dotColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:dotOp * la];
                    NSDictionary *dAttrs = @{
                        NSFontAttributeName: font,
                        NSForegroundColorAttributeName: dotColor,
                    };
                    NSRect dRect = NSMakeRect(dotStartX + d * 5.2, textY + liftY, 10.0, baseSz.height + 4.0);
                    [@"." drawInRect:dRect withAttributes:dAttrs];
                }
            }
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

// Bezier flight state
@property(nonatomic, assign) BOOL bezierActive;
@property(nonatomic, assign) NSTimeInterval bezierStartTime;
@property(nonatomic, assign) NSTimeInterval bezierDuration;
@property(nonatomic, assign) CGPoint bezierStart;
@property(nonatomic, assign) CGPoint bezierControl;
@property(nonatomic, assign) CGPoint bezierEnd;
@property(nonatomic, assign) BOOL bezierRocketMode;
@property(nonatomic, assign) NSTimeInterval autoHideDeadline;

// Live 120Hz hand-drawn circle state
@property(nonatomic, assign) HaloCirclePhase circlePhase;
@property(nonatomic, assign) CGPoint circleCenter;
@property(nonatomic, assign) CGFloat circleRx;
@property(nonatomic, assign) CGFloat circleRy;
@property(nonatomic, assign) NSTimeInterval circlePhaseStart;
@property(nonatomic, assign) NSTimeInterval circleHoldSec;
@property(nonatomic, strong) id mouseMoveMonitor;
@property(nonatomic, assign) CFMachPortRef mouseEventTap;
@property(nonatomic, assign) CFRunLoopSourceRef mouseEventTapSource;
@property(nonatomic, assign) CGFloat cachedPrimaryH;
@property(nonatomic, assign) CGFloat lastWinX;
@property(nonatomic, assign) CGFloat lastWinY;
@property(nonatomic, assign) NSTimeInterval lastIdleRedrawTime;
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
        _curAlpha = 0.0;
        _popScale = 0.25;
        _popVel = 0.0;
        _popOffsetY = 10.0;
        _popOffsetVel = 0.0;
        _tiltDeg = 0.0;
        _curAudioLevel = 0.0;
        _targetAudioLevel = 0.0;
        _hideStartTime = 0.0;
        _clickStartTime = 0.0;
        _initializedPos = NO;
        _bezierActive = NO;
        _autoHideDeadline = 0.0;
        _circlePhase = HaloCirclePhaseNone;
        _curDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        _targetDarkMix = _curDarkMix;
        _lastTickTime = [NSDate timeIntervalSinceReferenceDate];
        _lastThemeCheckTime = _lastTickTime;

        // 1. Hand-drawn circle overlay window (defer:YES prevents any transient surface flash on spawn)
        _circleWindow = [[NSWindow alloc] initWithContentRect:screenFrame
                                                    styleMask:NSWindowStyleMaskBorderless
                                                      backing:NSBackingStoreBuffered
                                                        defer:YES];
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
        _circleWindow.contentView = _circleView;

        // 2. Virtual cursor window (stays above the circle layer; defer:YES avoids spawn flash)
        NSRect rect = NSMakeRect(0, 0, kWindowWidth, kWindowHeight);
        _window = [[NSWindow alloc] initWithContentRect:rect
                                              styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered
                                                  defer:YES];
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

        _animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 120.0)
                                                      target:self
                                                    selector:@selector(tick:)
                                                    userInfo:nil
                                                     repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_animTimer forMode:NSRunLoopCommonModes];

        // 0-lag HID-level CGEventTap on main CFRunLoop (receives mouse coordinates before AppKit queue!)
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
            // Fallback if Accessibility tap unavailable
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

- (void)dealloc {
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
    if (!self.desiredVisible || !self.followMouse || self.bezierActive
        || self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw) {
        return;
    }
    // Directly to the right of the real mouse cursor, vertically aligned with its 18pt body center (+9pt)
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
    if (!self.desiredVisible || !self.followMouse || self.bezierActive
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
    [self.circleWindow setFrame:f display:NO];
    self.circleView.frame = NSMakeRect(0, 0, f.size.width, f.size.height);
    self.circleView.screenOriginCG = CGPointMake(f.origin.x, primaryH - (f.origin.y + f.size.height));
}

- (void)clearCircleOverlay {
    self.circlePhase = HaloCirclePhaseNone;
    self.circleView.drawProgress = 0.0;
    self.circleView.strokeAlpha = 0.0;
    self.circleView.hintAlpha = 0.0;
    self.circleView.hintOffsetY = 0.0;
    self.circleView.hintLabel = @"";
    [self.circleView setNeedsDisplay:YES];
    [self.circleWindow orderOut:nil];
}

- (void)updateWindowFrame {
    CGFloat primaryH = self.cachedPrimaryH > 0.0 ? self.cachedPrimaryH : [self primaryScreenHeight];
    CGFloat winX = self.curX - kHotspotX;
    CGFloat winY = primaryH - self.curY - (kWindowHeight - kHotspotY);
    if (fabs(winX - self.lastWinX) > 0.05 || fabs(winY - self.lastWinY) > 0.05) {
        self.lastWinX = winX;
        self.lastWinY = winY;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        [self.window setFrameOrigin:NSMakePoint(winX, winY)];
        [CATransaction commit];
    }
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

    if (self.autoHideDeadline > 0.0 && now >= self.autoHideDeadline
        && self.circlePhase != HaloCirclePhaseSwoop && self.circlePhase != HaloCirclePhaseDraw) {
        self.autoHideDeadline = 0.0;
        if (self.desiredVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
    }

    if (!self.window.isVisible && !self.desiredVisible && self.circlePhase == HaloCirclePhaseNone) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        return;
    }

    BOOL needsRedraw = NO;
    BOOL needsCircleRedraw = NO;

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
        needsRedraw = YES;
    }

    if (self.followMouse && !self.bezierActive
        && self.circlePhase != HaloCirclePhaseSwoop && self.circlePhase != HaloCirclePhaseDraw) {
        [self syncFollowMouseImmediately];
    }

    // 1A. Independent Hand-Drawn Circle & Slow-Fade Prompt State Machine
    if (self.circlePhase == HaloCirclePhaseDraw) {
        NSTimeInterval elapsed = now - self.circlePhaseStart;
        CGFloat drawDur = 0.56;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / drawDur));
        // Smooth pen velocity (gentle start, fluid sweep, soft deceleration)
        CGFloat eased = lin < 0.5
            ? 2.0 * lin * lin
            : 1.0 - pow(-2.0 * lin + 2.0, 2.0) * 0.5;

        CGPoint tip = haloHandDrawnPoint(self.circleCenter, self.circleRx, self.circleRy, eased);
        self.curX = tip.x;
        self.curY = tip.y;
        self.targetX = tip.x;
        self.targetY = tip.y;
        [self updateWindowFrame];

        self.circleView.drawProgress = eased;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.breathPhase = (CGFloat)(now * 3.0);
        // Smoothly fade the anchored hint prompt in as the hand-drawn circle closes
        CGFloat hintFadeIn = (eased > 0.65) ? fmin(1.0, (eased - 0.65) / 0.35) : 0.0;
        self.circleView.hintAlpha = hintFadeIn * hintFadeIn * (3.0 - 2.0 * hintFadeIn);
        self.circleView.hintOffsetY = (1.0 - self.circleView.hintAlpha) * 4.0;
        needsCircleRedraw = YES;

        // Subtle natural pen tilt while tracing the circle
        self.cursorView.useAbsoluteAngle = NO;
        self.cursorView.tiltAngleDeg = sin(lin * M_PI * 2.0) * 5.0;
        needsRedraw = YES;

        if (lin >= 1.0) {
            self.circlePhase = HaloCirclePhaseHold;
            self.circlePhaseStart = now;
            self.circleView.drawProgress = 1.0;
            self.circleView.hintAlpha = 1.0;
            self.circleView.hintOffsetY = 0.0;
            // Park pointer briefly beside rim then let it retire cleanly while circle & hint remain
            self.targetX = self.circleCenter.x + self.circleRx * 0.78 + 8.0;
            self.targetY = self.circleCenter.y + self.circleRy * 0.78 + 8.0;
            self.cursorView.tiltAngleDeg = 0.0;
            self.autoHideDeadline = now + 0.75;
        }
    } else if (self.circlePhase == HaloCirclePhaseHold) {
        self.circleView.breathPhase = (CGFloat)(now * 2.8);
        self.circleView.hintAlpha = 1.0;
        self.circleView.hintOffsetY = 0.0;
        needsCircleRedraw = YES;

        if (now - self.circlePhaseStart >= self.circleHoldSec) {
            self.circlePhase = HaloCirclePhaseFade;
            self.circlePhaseStart = now;
        }
    } else if (self.circlePhase == HaloCirclePhaseFade) {
        // Silky 1.6s slow fade-out for BOTH the hand-drawn circle and its floating hint
        CGFloat t = (CGFloat)fmin(1.0, (now - self.circlePhaseStart) / 1.60);
        CGFloat fade = pow(1.0 - t, 1.35);
        self.circleView.strokeAlpha = fade;
        self.circleView.hintAlpha = fade;
        self.circleView.hintOffsetY = -5.0 * t;
        self.circleView.breathPhase = (CGFloat)(now * 2.8);
        needsCircleRedraw = YES;
        if (t >= 1.0) {
            [self clearCircleOverlay];
        }
    }

    // 1B. Simulated Pointer Movement (runs freely once circle finishes drawing!)
    if (self.circlePhase == HaloCirclePhaseDraw) {
        // Pointer tip is locked to the active circle stroke above
    } else if (self.bezierActive) {
        NSTimeInterval elapsed = now - self.bezierStartTime;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / fmax(0.1, self.bezierDuration)));
        CGFloat t = lin * lin * (3.0 - 2.0 * lin);
        CGFloat omt = 1.0 - t;

        self.curX = omt * omt * self.bezierStart.x + 2.0 * omt * t * self.bezierControl.x + t * t * self.bezierEnd.x;
        self.curY = omt * omt * self.bezierStart.y + 2.0 * omt * t * self.bezierControl.y + t * t * self.bezierEnd.y;
        [self updateWindowFrame];

        CGFloat tanX = 2.0 * omt * (self.bezierControl.x - self.bezierStart.x) + 2.0 * t * (self.bezierEnd.x - self.bezierControl.x);
        CGFloat tanY = 2.0 * omt * (self.bezierControl.y - self.bezierStart.y) + 2.0 * t * (self.bezierEnd.y - self.bezierControl.y);
        if (self.bezierRocketMode) {
            self.cursorView.useAbsoluteAngle = YES;
            self.cursorView.tiltAngleDeg = atan2(tanY, tanX) * (180.0 / M_PI) + 90.0;
            self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.22;
        } else {
            // Clone-detach flight: keep natural pointer orientation with subtle banking & bloom
            self.cursorView.useAbsoluteAngle = NO;
            self.cursorView.tiltAngleDeg = fmax(-8.0, fmin(8.0, tanX * 0.014));
            self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.09;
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
            CGFloat omega = 18.5;
            CGFloat ax = omega * omega * dx - 2.0 * omega * self.velX;
            CGFloat ay = omega * omega * dy - 2.0 * omega * self.velY;
            self.velX += ax * dt;
            self.velY += ay * dt;
            self.curX += self.velX * dt;
            self.curY += self.velY * dt;
            [self updateWindowFrame];
        } else if (dx != 0.0 || dy != 0.0) {
            self.curX = self.targetX;
            self.curY = self.targetY;
            self.velX = 0.0;
            self.velY = 0.0;
            [self updateWindowFrame];
        }

        CGFloat targetTilt = fmax(-6.5, fmin(6.5, self.velX * 0.0045));
        if (fabs(targetTilt - self.tiltDeg) > 0.04) {
            self.tiltDeg += (targetTilt - self.tiltDeg) * fmin(1.0, dt * 16.0);
            self.cursorView.useAbsoluteAngle = NO;
            self.cursorView.tiltAngleDeg = self.tiltDeg;
            needsRedraw = YES;
        }
    }

    // 2. Pop-in vs Pop-out
    if (self.desiredVisible) {
        if (!self.window.isVisible) {
            [self.window orderFrontRegardless];
        }
        CGFloat aScale = 440.0 * (1.0 - self.popScale) - 23.0 * self.popVel;
        self.popVel += aScale * dt;
        self.popScale += self.popVel * dt;

        CGFloat aOff = 380.0 * (0.0 - self.popOffsetY) - 24.0 * self.popOffsetVel;
        self.popOffsetVel += aOff * dt;
        self.popOffsetY += self.popOffsetVel * dt;

        if (self.curAlpha < 1.0) {
            self.curAlpha = fmin(1.0, self.curAlpha + dt * 7.2);
            self.window.alphaValue = self.curAlpha;
            self.cursorView.labelAlpha = self.curAlpha;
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
        NSTimeInterval elapsed = now - self.hideStartTime;
        CGFloat dur = 0.21;
        CGFloat t = (CGFloat)fmin(1.0, fmax(0.0, elapsed / dur));
        if (t < 1.0) {
            CGFloat s;
            if (t < 0.22) {
                CGFloat u = t / 0.22;
                s = 1.0 + 0.055 * sin(u * M_PI * 0.5);
            } else {
                CGFloat u = (t - 0.22) / 0.78;
                s = 1.055 - 0.82 * (u * u);
            }
            self.popScale = fmax(0.18, s);
            self.popOffsetY = 6.0 * (t * t);
            self.curAlpha = pow(1.0 - t, 1.35);
            self.window.alphaValue = self.curAlpha;
            self.cursorView.popScale = self.popScale;
            self.cursorView.popOffsetY = self.popOffsetY;
            self.cursorView.labelAlpha = fmax(0.0, 1.0 - t * 1.4);
            needsRedraw = YES;
        } else {
            self.curAlpha = 0.0;
            self.popScale = 0.25;
            self.popVel = 0.0;
            self.popOffsetY = 10.0;
            self.popOffsetVel = 0.0;
            self.followMouse = NO;
            self.bezierActive = NO;
            self.initializedPos = NO;
            self.lastWinX = -1e9;
            self.lastWinY = -1e9;
            self.cursorView.followingRealCursor = NO;
            self.cursorView.pillLabelStyle = NO;
            self.cursorView.statusLabel = @"";
            self.window.alphaValue = 0.0;
            [self.window orderOut:nil];
        }
    }

    // 3. Click tactile press-down & elastic rebound + ripples
    if (self.clickStartTime > 0.0) {
        NSTimeInterval elapsed = now - self.clickStartTime;
        if (elapsed < kClickPressDuration) {
            CGFloat t = (CGFloat)(elapsed / kClickPressDuration);
            CGFloat cs;
            if (t < 0.32) {
                CGFloat u = t / 0.32;
                cs = 1.0 - 0.22 * sin(u * M_PI * 0.5);
            } else {
                CGFloat u = (t - 0.32) / 0.68;
                cs = 0.78 + 0.22 * (1.0 - pow(1.0 - u, 2.0)) + 0.06 * sin(u * M_PI);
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

    if (self.desiredVisible && self.curAlpha > 0.05) {
        if (self.cursorView.visualMode == HaloVisualModeWaveform ||
            self.cursorView.visualMode == HaloVisualModeSpinner ||
            self.cursorView.visualMode == HaloVisualModeLive ||
            [self.cursorView.statusLabel hasSuffix:@"…"] ||
            [self.cursorView.statusLabel hasSuffix:@"..."]) {
            // Throttle pure idle pulsing/ellipsis CPU redraws to ~30fps so WindowServer
            // translates the window position on GPU at full 120Hz with zero stutter!
            if (now - self.lastIdleRedrawTime >= 0.032) {
                self.lastIdleRedrawTime = now;
                needsRedraw = YES;
            }
        }
    }

    if (needsRedraw) {
        [self.cursorView setNeedsDisplay:YES];
    }
    if (needsCircleRedraw) {
        [self.circleView setNeedsDisplay:YES];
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

- (void)handlePayload:(NSDictionary *)dict {
    NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
    NSString *label = [dict[@"label"] isKindOfClass:[NSString class]] ? dict[@"label"] : nil;
    NSString *modeStr = [dict[@"mode"] isKindOfClass:[NSString class]] ? dict[@"mode"] : nil;
    NSNumber *nx = [dict[@"x"] isKindOfClass:[NSNumber class]] ? dict[@"x"] : nil;
    NSNumber *ny = [dict[@"y"] isKindOfClass:[NSNumber class]] ? dict[@"y"] : nil;
    NSNumber *nw = [dict[@"width"] isKindOfClass:[NSNumber class]] ? dict[@"width"] : nil;
    NSNumber *nh = [dict[@"height"] isKindOfClass:[NSNumber class]] ? dict[@"height"] : nil;
    NSNumber *lvl = [dict[@"level"] isKindOfClass:[NSNumber class]] ? dict[@"level"] : nil;
    NSNumber *followNum = [dict[@"follow"] isKindOfClass:[NSNumber class]] ? dict[@"follow"] : nil;
    NSNumber *holdNum = [dict[@"holdSeconds"] isKindOfClass:[NSNumber class]] ? dict[@"holdSeconds"] : nil;

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    if ([cmd isEqualToString:@"clear_circle"] || [cmd isEqualToString:@"clear_all"]) {
        [self clearCircleOverlay];
        self.autoHideDeadline = 0.0;
        self.bezierActive = NO;
        self.initializedPos = NO;
        self.followMouse = NO;
        self.cursorView.followingRealCursor = NO;
        self.cursorView.statusLabel = @"";
        if (self.desiredVisible || self.window.isVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
        return;
    }

    if ([cmd isEqualToString:@"hide"]) {
        // Hide ONLY the virtual cursor window; let any active hand-drawn circle + hint finish its slow fade!
        self.autoHideDeadline = 0.0;
        if (self.circlePhase != HaloCirclePhaseSwoop && self.circlePhase != HaloCirclePhaseDraw) {
            self.bezierActive = NO;
            if (self.desiredVisible) {
                self.desiredVisible = NO;
                self.hideStartTime = now;
            }
        }
        return;
    }

    // Do not let background TTS/status pings interrupt an active pointer circle-drawing stroke
    if ((self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw)
        && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"])) {
        return;
    }

    self.autoHideDeadline = 0.0;
    BOOL wasHidden = !self.desiredVisible && self.curAlpha < 0.05;
    BOOL wasFollowingMouse = self.followMouse;

    if (lvl) {
        self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
    }
    if (modeStr) {
        [self applyVisualModeString:modeStr];
    } else if ([cmd isEqualToString:@"move"] || [cmd isEqualToString:@"click"] || [cmd isEqualToString:@"point"] || [cmd isEqualToString:@"circle"]) {
        self.cursorView.visualMode = HaloVisualModePointer;
    }

    if (followNum != nil) {
        self.followMouse = followNum.boolValue;
    } else if ([cmd isEqualToString:@"move"] || [cmd isEqualToString:@"click"] || [cmd isEqualToString:@"point"] || [cmd isEqualToString:@"circle"]) {
        self.followMouse = NO;
    } else if ((!nx || !ny) && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"])) {
        // Status/voice pings without explicit target coordinates ALWAYS follow the real mouse
        // so the cursor NEVER respawns at stale coordinates from an earlier conversation!
        self.followMouse = YES;
    }

    self.cursorView.followingRealCursor = self.followMouse;

    BOOL isCircleGuide = ([cmd isEqualToString:@"circle"] || [cmd isEqualToString:@"point"]) && nx && ny;

    if (isCircleGuide) {
        // Clone detaches directly from the user's real mouse position when emerging
        if (wasHidden || wasFollowingMouse || !self.initializedPos) {
            CGPoint mouseCg = [self currentMouseInCGCoords];
            self.curX = mouseCg.x;
            self.curY = mouseCg.y;
            self.initializedPos = YES;
            [self updateWindowFrame];
            [self.cursorView triggerRippleAt:now];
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

        // Glide cleanly from real cursor clone to the hand-drawn circle start (natural pointer angle, no spin)
        CGPoint startPt = CGPointMake(self.curX, self.curY);
        CGPoint penStart = haloHandDrawnPoint(center, rx, ry, 0.0);
        CGFloat dist = hypot(penStart.x - startPt.x, penStart.y - startPt.y);
        CGFloat arcH = fmin(dist * 0.16, 56.0);
        CGPoint ctrlPt = CGPointMake((startPt.x + penStart.x) * 0.5, (startPt.y + penStart.y) * 0.5 - arcH);

        self.bezierStart = startPt;
        self.bezierControl = ctrlPt;
        self.bezierEnd = penStart;
        self.bezierStartTime = now;
        self.bezierDuration = fmin(fmax(dist / 1200.0, 0.26), 0.62);
        self.bezierRocketMode = NO;
        self.bezierActive = YES;
        self.followMouse = NO;
        self.cursorView.followingRealCursor = NO;
        self.cursorView.visualMode = HaloVisualModePointer;
        self.cursorView.pillLabelStyle = NO;
        // Keep the drawing pointer crisp with NO whirling label box attached while tracing
        self.cursorView.statusLabel = @"";
    } else {
        // NEVER clear an active circle/slow-fade overlay here — it has its own dedicated lifecycle!
        self.cursorView.pillLabelStyle = NO;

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
                // Spawn simulated cursor clone directly from the user's real mouse,
                // then detach along a crisp curved trajectory with the status label riding along.
                CGPoint mouseCg = [self currentMouseInCGCoords];
                self.curX = mouseCg.x;
                self.curY = mouseCg.y;
                self.velX = 0.0;
                self.velY = 0.0;
                self.initializedPos = YES;
                [self updateWindowFrame];
                [self.cursorView triggerRippleAt:now];

                CGFloat dist = hypot(x - mouseCg.x, y - mouseCg.y);
                if (dist > 14.0) {
                    CGFloat arcH = fmin(dist * 0.14, 48.0);
                    self.bezierStart = mouseCg;
                    self.bezierControl = CGPointMake((mouseCg.x + x) * 0.5, (mouseCg.y + y) * 0.5 - arcH);
                    self.bezierEnd = CGPointMake(x, y);
                    self.bezierStartTime = now;
                    self.bezierDuration = fmin(fmax(dist / 1700.0, 0.16), 0.23);
                    self.bezierRocketMode = NO;
                    self.bezierActive = YES;
                } else {
                    self.bezierActive = NO;
                }
            } else {
                self.bezierActive = NO;
            }
            self.targetX = x;
            self.targetY = y;
        }
    }

    if (wasHidden) {
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        self.popScale = self.followMouse ? 0.88 : 0.72;
        self.popVel = 3.8;
        self.popOffsetY = self.followMouse ? 0.0 : 4.0;
        self.popOffsetVel = self.followMouse ? 0.0 : -12.0;
        self.curAlpha = 0.0;
        self.cursorView.popScale = self.popScale;
        self.cursorView.popOffsetY = self.popOffsetY;
        self.cursorView.labelAlpha = 0.0;
    }

    if (label != nil && !isCircleGuide) {
        self.cursorView.statusLabel = label;
        [self.cursorView setNeedsDisplay:YES];
    }

    if ([cmd isEqualToString:@"click"]) {
        self.clickStartTime = now;
        [self.cursorView triggerRippleAt:now];
        [self.cursorView setNeedsDisplay:YES];
    }

    self.desiredVisible = YES;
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

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char buf[4096];
            while (fgets(buf, sizeof(buf), stdin) != NULL) {
                NSData *data = [NSData dataWithBytes:buf length:strlen(buf)];
                NSError *err = nil;
                id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
                if ([obj isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)obj;
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [controller handlePayload:dict];
                    });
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
