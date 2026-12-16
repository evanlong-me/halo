// Independent lightweight macOS virtual cursor daemon for Halo.
// Runs with NSApplicationActivationPolicyProhibited (invisible to Dock/Cmd+Tab/other apps),
// listens on stdin for newline-delimited JSON commands, and renders at 120fps with:
//   - Spring pop-in ("蹦出") and smooth shrink-pop disappear ("消失") animations
//   - Critically-damped 2D spring glide + subtle velocity banking for silky motion
//   - Tactile click press-rebound + expanding concentric ripple ring at the exact hotspot
//   - Live reactive 5-bar audio waveform mode ("waveform") for Push-to-Talk & Realtime listening
//   - Sleek rotating monochrome spinner mode ("spinner") for thinking/processing states
//   - Live pulse indicator mode ("live") for active Full-Duplex Realtime voice calls
//   - Multi-monitor cursor-following mode (follow: true) tracking NSEvent.mouseLocation
//   - Quadratic Bezier parabolic arc flight pointing (cmd: "point") with tangent rotation,
//     mid-flight swoop scale pulse (1.28x), non-obscuring landing offset, and auto-fade
//   - Zero drop-shadow flat aesthetic with automatic Light/Dark macOS appearance polarity
//     and smooth 120Hz crossfade transitions

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <stdio.h>

static const CGFloat kWindowWidth = 420.0;
static const CGFloat kWindowHeight = 96.0;
// Generous margin around the pointer apex so pop-in overshoot, swoop scale, & ripples never clip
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

@interface HaloCursorView : NSView {
    RippleEvent _ripples[MAX_RIPPLES];
}
@property(nonatomic, copy) NSString *statusLabel;
@property(nonatomic, assign) HaloVisualMode visualMode;
@property(nonatomic, assign) CGFloat audioLevel;     // 0.0 .. 1.0 smoothed RMS level
@property(nonatomic, assign) CGFloat popScale;       // spring pop-in/out scale
@property(nonatomic, assign) CGFloat popOffsetY;     // subtle vertical spring offset
@property(nonatomic, assign) CGFloat clickScale;     // tactile press compress/rebound
@property(nonatomic, assign) CGFloat flightScale;    // Bezier swoop scale pulse (1.0 -> 1.28 -> 1.0)
@property(nonatomic, assign) CGFloat tiltAngleDeg;   // velocity banking or Bezier tangent angle
@property(nonatomic, assign) BOOL useAbsoluteAngle;  // YES during Bezier flight
@property(nonatomic, assign) CGFloat labelAlpha;     // smooth containerless text fade
@property(nonatomic, assign) CGFloat darkMix;        // 0.0 = Day (Light), 1.0 = Night (Dark)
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
        {  0.00, -0.96 }, // apex (up)
        {  0.84,  0.74 }, // right wing
        {  0.00,  0.32 }, // inner notch
        { -0.84,  0.74 }, // left wing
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
    // 5-bar reactive monochrome waveform (inspired by Clicky, matched to Halo's flat monochrome polarity)
    const CGFloat profile[5] = { 0.42, 0.74, 1.00, 0.74, 0.42 };
    const CGFloat barW = 2.6 * sc;
    const CGFloat gap = 2.6 * sc;
    const CGFloat totalW = 5 * barW + 4 * gap;
    CGFloat startX = center.x - totalW * 0.5 + 8.0 * sc;
    CGFloat lvl = fmax(0.0, fmin(1.0, self.audioLevel));
    CGFloat eased = pow(lvl, 0.72);

    // Subtle crisp backing pill so bars remain readable on any desktop wallpaper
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

- (void)drawSpinnerInContext:(CGContextRef)ctx center:(CGPoint)center now:(NSTimeInterval)now inkR:(CGFloat)inkR inkG:(CGFloat)inkG inkB:(CGFloat)inkB scale:(CGFloat)sc {
    CGFloat cx = center.x + 8.0 * sc;
    CGFloat cy = center.y;
    CGFloat radius = 7.5 * sc;
    CGFloat startAngle = (CGFloat)fmod(now * 5.4, M_PI * 2.0);
    CGFloat endAngle = startAngle + M_PI * 1.35;

    CGContextSaveGState(ctx);
    CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.16);
    CGContextSetLineWidth(ctx, 2.2 * sc);
    CGContextAddArc(ctx, cx, cy, radius, 0, M_PI * 2.0, 0);
    CGContextStrokePath(ctx);

    CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.92);
    CGContextSetLineWidth(ctx, 2.2 * sc);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextAddArc(ctx, cx, cy, radius, startAngle, endAngle, 0);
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

    // 1. Expanding concentric monochrome click/point ripples centered on hotspot tip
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
    CGFloat textOffsetX = 24.0;

    // 2. Render primary cursor visual by mode
    if (self.visualMode == HaloVisualModeWaveform) {
        [self drawWaveformInContext:ctx center:CGPointMake(hotspot.x + 8.0, hotspot.y + 8.0) now:now inkR:inkR inkG:inkG inkB:inkB scale:combinedScale];
        textOffsetX = 46.0;
    } else if (self.visualMode == HaloVisualModeSpinner) {
        [self drawSpinnerInContext:ctx center:CGPointMake(hotspot.x + 4.0, hotspot.y + 8.0) now:now inkR:inkR inkG:inkG inkB:inkB scale:combinedScale];
        textOffsetX = 32.0;
    } else {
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

        // Live full-duplex indicator dot beside pointer
        if (self.visualMode == HaloVisualModeLive) {
            CGFloat pulse = 0.55 + 0.45 * (CGFloat)((sin(now * 4.2) + 1.0) * 0.5);
            CGFloat dotR = 3.2 + self.audioLevel * 2.0;
            CGRect dotRect = CGRectMake(hotspot.x + 17.0 - dotR, hotspot.y + 2.0 - dotR, dotR * 2.0, dotR * 2.0);
            CGContextSaveGState(ctx);
            CGContextSetRGBFillColor(ctx, 0.16, 0.78, 0.52, pulse);
            CGContextFillEllipseInRect(ctx, dotRect);
            CGContextRestoreGState(ctx);
            textOffsetX = 28.0;
        }
    }

    // 3. Floating status text + animated ellipsis right beside pointer
    if (self.statusLabel.length > 0 && self.labelAlpha > 0.01) {
        NSFont *font = [NSFont fontWithName:@"Maple Mono NF CN" size:12.0];
        if (!font) {
            font = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
        }

        BOOL hasEllipsis = NO;
        NSString *baseText = self.statusLabel;
        if ([baseText hasSuffix:@"…"]) {
            hasEllipsis = YES;
            baseText = [baseText substringToIndex:baseText.length - 1];
        } else if ([baseText hasSuffix:@"..."]) {
            hasEllipsis = YES;
            baseText = [baseText substringToIndex:baseText.length - 3];
        }

        CGFloat la = self.labelAlpha;
        NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: inkColor,
        };

        CGFloat textSlideX = (1.0 - fmin(1.0, self.popScale)) * -6.0;
        CGFloat textX = kHotspotX + textOffsetX + textSlideX;
        CGFloat textY = kHotspotY + 4.0 + self.popOffsetY * 0.5;
        NSRect textRect = NSMakeRect(textX, textY, kWindowWidth - kHotspotX - textOffsetX - 24.0, 24.0);
        [baseText drawInRect:textRect withAttributes:attrs];

        if (hasEllipsis) {
            NSSize baseSz = [baseText sizeWithAttributes:attrs];
            CGFloat dotStartX = textX + baseSz.width + 2.0;
            CGFloat phase = (CGFloat)fmod(now * 2.8, 3.6);
            for (int d = 0; d < 3; d++) {
                CGFloat dist = phase - (CGFloat)d;
                CGFloat dotOp;
                if (dist < 0.0) {
                    dotOp = 0.14;
                } else if (dist < 0.45) {
                    CGFloat u = dist / 0.45;
                    dotOp = 0.14 + 0.84 * (u * u * (3.0 - 2.0 * u));
                } else if (dist < 2.2) {
                    dotOp = 0.98;
                } else if (dist < 2.9) {
                    CGFloat u = (dist - 2.2) / 0.7;
                    dotOp = 0.98 - 0.84 * u;
                } else {
                    dotOp = 0.14;
                }
                NSColor *dotColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:dotOp * la];
                NSDictionary *dAttrs = @{
                    NSFontAttributeName: font,
                    NSForegroundColorAttributeName: dotColor,
                };
                NSRect dRect = NSMakeRect(dotStartX + d * 5.2, textY, 10.0, 24.0);
                [@"." drawInRect:dRect withAttributes:dAttrs];
            }
        }
    }
}

@end

@interface HaloCursorController : NSObject
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) HaloCursorView *cursorView;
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

// Quadratic Bezier arc pointing flight state
@property(nonatomic, assign) BOOL bezierActive;
@property(nonatomic, assign) NSTimeInterval bezierStartTime;
@property(nonatomic, assign) NSTimeInterval bezierDuration;
@property(nonatomic, assign) CGPoint bezierStart;
@property(nonatomic, assign) CGPoint bezierControl;
@property(nonatomic, assign) CGPoint bezierEnd;
@property(nonatomic, assign) NSTimeInterval autoHideDeadline;
@end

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
        _curDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        _targetDarkMix = _curDarkMix;
        _lastTickTime = [NSDate timeIntervalSinceReferenceDate];
        _lastThemeCheckTime = _lastTickTime;

        NSRect rect = NSMakeRect(0, 0, kWindowWidth, kWindowHeight);
        _window = [[NSWindow alloc] initWithContentRect:rect
                                              styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
        _window.opaque = NO;
        _window.backgroundColor = [NSColor clearColor];
        _window.hasShadow = NO;
        _window.ignoresMouseEvents = YES;
        _window.level = NSScreenSaverWindowLevel;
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

        _animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 120.0)
                                                      target:self
                                                    selector:@selector(tick:)
                                                    userInfo:nil
                                                     repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_animTimer forMode:NSRunLoopCommonModes];
    }
    return self;
}

- (void)dealloc {
    [[NSDistributedNotificationCenter defaultCenter] removeObserver:self];
}

- (void)handleSystemThemeChanged:(NSNotification *)note {
    (void)note;
    dispatch_async(dispatch_get_main_queue(), ^{
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
    });
}

- (CGPoint)currentMouseInCGCoords {
    CGFloat primaryH = 900.0;
    NSArray<NSScreen *> *screens = [NSScreen screens];
    if (screens.count > 0) {
        primaryH = screens[0].frame.size.height;
    }
    NSPoint p = [NSEvent mouseLocation];
    return CGPointMake(p.x, primaryH - p.y);
}

- (void)updateWindowFrame {
    CGFloat primaryH = 900.0;
    NSArray<NSScreen *> *screens = [NSScreen screens];
    if (screens.count > 0) {
        primaryH = screens[0].frame.size.height;
    }
    CGFloat winX = self.curX - kHotspotX;
    CGFloat winY = primaryH - self.curY - (kWindowHeight - kHotspotY);
    [self.window setFrameOrigin:NSMakePoint(winX, winY)];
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
    }

    if (self.autoHideDeadline > 0.0 && now >= self.autoHideDeadline) {
        self.autoHideDeadline = 0.0;
        if (self.desiredVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
    }

    if (!self.window.isVisible && !self.desiredVisible) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        return;
    }

    BOOL needsRedraw = NO;

    // 0. Smooth Day/Night crossfade
    CGFloat dTheme = self.targetDarkMix - self.curDarkMix;
    if (fabs(dTheme) > 0.003) {
        CGFloat k = 1.0 - exp(-dt * 8.5);
        self.curDarkMix += dTheme * k;
        self.cursorView.darkMix = self.curDarkMix;
        needsRedraw = YES;
    } else if (self.curDarkMix != self.targetDarkMix) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        needsRedraw = YES;
    }

    // Smooth audio level interpolation for waveform/live dot
    CGFloat dLvl = self.targetAudioLevel - self.curAudioLevel;
    if (fabs(dLvl) > 0.004) {
        self.curAudioLevel += dLvl * fmin(1.0, dt * 18.0);
        self.cursorView.audioLevel = self.curAudioLevel;
        needsRedraw = YES;
    }

    // Follow user's live mouse cursor across all monitors when followMouse is enabled
    if (self.followMouse && !self.bezierActive) {
        CGPoint mouseCg = [self currentMouseInCGCoords];
        self.targetX = mouseCg.x + 28.0;
        self.targetY = mouseCg.y + 18.0;
    }

    // 1. Movement: Quadratic Bezier arc flight OR critically-damped 2D spring glide
    if (self.bezierActive) {
        NSTimeInterval elapsed = now - self.bezierStartTime;
        CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / fmax(0.1, self.bezierDuration)));
        CGFloat t = lin * lin * (3.0 - 2.0 * lin); // Hermite smoothstep
        CGFloat omt = 1.0 - t;

        self.curX = omt * omt * self.bezierStart.x + 2.0 * omt * t * self.bezierControl.x + t * t * self.bezierEnd.x;
        self.curY = omt * omt * self.bezierStart.y + 2.0 * omt * t * self.bezierControl.y + t * t * self.bezierEnd.y;
        [self updateWindowFrame];

        CGFloat tanX = 2.0 * omt * (self.bezierControl.x - self.bezierStart.x) + 2.0 * t * (self.bezierEnd.x - self.bezierControl.x);
        CGFloat tanY = 2.0 * omt * (self.bezierControl.y - self.bezierStart.y) + 2.0 * t * (self.bezierEnd.y - self.bezierControl.y);
        self.cursorView.useAbsoluteAngle = YES;
        self.cursorView.tiltAngleDeg = atan2(tanY, tanX) * (180.0 / M_PI) + 90.0;
        self.cursorView.flightScale = 1.0 + sin(lin * M_PI) * 0.28;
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
            [self.cursorView triggerRippleAt:now];
            [self updateWindowFrame];
        }
    } else {
        CGFloat dx = self.targetX - self.curX;
        CGFloat dy = self.targetY - self.curY;
        if (fabs(dx) > 0.12 || fabs(dy) > 0.12 || fabs(self.velX) > 1.0 || fabs(self.velY) > 1.0) {
            CGFloat omega = self.followMouse ? 22.0 : 16.5;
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

    // Continuous redraw for animated visual modes or dynamic ellipsis
    if (self.desiredVisible && self.curAlpha > 0.05) {
        if (self.cursorView.visualMode == HaloVisualModeWaveform ||
            self.cursorView.visualMode == HaloVisualModeSpinner ||
            self.cursorView.visualMode == HaloVisualModeLive ||
            [self.cursorView.statusLabel hasSuffix:@"…"] ||
            [self.cursorView.statusLabel hasSuffix:@"..."]) {
            needsRedraw = YES;
        }
    }

    if (needsRedraw) {
        [self.cursorView setNeedsDisplay:YES];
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
    NSNumber *lvl = [dict[@"level"] isKindOfClass:[NSNumber class]] ? dict[@"level"] : nil;
    NSNumber *followNum = [dict[@"follow"] isKindOfClass:[NSNumber class]] ? dict[@"follow"] : nil;
    NSNumber *holdNum = [dict[@"holdSeconds"] isKindOfClass:[NSNumber class]] ? dict[@"holdSeconds"] : nil;

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    if ([cmd isEqualToString:@"hide"]) {
        self.autoHideDeadline = 0.0;
        self.bezierActive = NO;
        if (self.desiredVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
        return;
    }

    self.autoHideDeadline = 0.0;
    BOOL wasHidden = !self.desiredVisible && self.curAlpha < 0.05;

    if (lvl) {
        self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
    }
    if (modeStr) {
        [self applyVisualModeString:modeStr];
    } else if ([cmd isEqualToString:@"move"] || [cmd isEqualToString:@"click"] || [cmd isEqualToString:@"point"]) {
        self.cursorView.visualMode = HaloVisualModePointer;
    }

    if (followNum != nil) {
        self.followMouse = followNum.boolValue;
    } else if ([cmd isEqualToString:@"move"] || [cmd isEqualToString:@"click"] || [cmd isEqualToString:@"point"]) {
        self.followMouse = NO;
    }

    if ([cmd isEqualToString:@"point"] && nx && ny) {
        // Start from current mouse if cursor was hidden, then fly along quadratic Bezier arc
        if (wasHidden || !self.initializedPos) {
            CGPoint mouseCg = [self currentMouseInCGCoords];
            self.curX = mouseCg.x + 28.0;
            self.curY = mouseCg.y + 18.0;
            self.initializedPos = YES;
            [self updateWindowFrame];
        }
        // Slight offset (+8, +10) so pointer lands cleanly beside element without covering it
        CGPoint startPt = CGPointMake(self.curX, self.curY);
        CGPoint endPt = CGPointMake(nx.doubleValue + 8.0, ny.doubleValue + 10.0);
        CGFloat dist = hypot(endPt.x - startPt.x, endPt.y - startPt.y);
        CGFloat arcH = fmin(dist * 0.22, 85.0);
        CGPoint ctrlPt = CGPointMake((startPt.x + endPt.x) * 0.5, (startPt.y + endPt.y) * 0.5 - arcH);

        self.bezierStart = startPt;
        self.bezierControl = ctrlPt;
        self.bezierEnd = endPt;
        self.bezierStartTime = now;
        self.bezierDuration = fmin(fmax(dist / 850.0, 0.52), 1.25);
        self.bezierActive = YES;
        self.followMouse = NO;
        self.cursorView.visualMode = HaloVisualModePointer;

        double holdSec = holdNum ? holdNum.doubleValue : 3.2;
        if (holdSec > 0.0) {
            self.autoHideDeadline = now + self.bezierDuration + holdSec;
        }
    } else if (self.followMouse) {
        CGPoint mouseCg = [self currentMouseInCGCoords];
        if (!self.initializedPos || wasHidden) {
            self.curX = mouseCg.x + 28.0;
            self.curY = mouseCg.y + 18.0;
            self.velX = 0.0;
            self.velY = 0.0;
            self.initializedPos = YES;
            [self updateWindowFrame];
        }
        self.targetX = mouseCg.x + 28.0;
        self.targetY = mouseCg.y + 18.0;
        self.bezierActive = NO;
    } else if (nx && ny) {
        CGFloat x = nx.doubleValue;
        CGFloat y = ny.doubleValue;
        if (!self.initializedPos || wasHidden) {
            self.curX = x;
            self.curY = y;
            self.velX = 0.0;
            self.velY = 0.0;
            self.initializedPos = YES;
            [self updateWindowFrame];
        }
        self.targetX = x;
        self.targetY = y;
        self.bezierActive = NO;
    }

    if (wasHidden) {
        self.targetDarkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.popScale = 0.25;
        self.popVel = 4.2;
        self.popOffsetY = 10.0;
        self.popOffsetVel = -18.0;
        self.curAlpha = 0.0;
        self.cursorView.popScale = self.popScale;
        self.cursorView.popOffsetY = self.popOffsetY;
        self.cursorView.labelAlpha = 0.0;
    }

    if (label != nil) {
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
