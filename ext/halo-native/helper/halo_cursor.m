// Independent lightweight macOS virtual cursor daemon for Halo.
// Runs with NSApplicationActivationPolicyProhibited (invisible to Dock/Cmd+Tab/other apps),
// listens on stdin for newline-delimited JSON commands, and renders Halo's smooth-rounded
// white pointer + containerless floating status text at up to 120fps with:
//   - Spring pop-in ("蹦出") and smooth shrink-pop disappear ("消失") animations
//   - Critically-damped 2D spring glide + subtle velocity banking for silky motion
//   - Tactile click press-rebound + expanding concentric ripple ring at the exact hotspot

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <stdio.h>

static const CGFloat kWindowWidth = 400.0;
static const CGFloat kWindowHeight = 84.0;
// Generous margin around the pointer apex so pop-in overshoot & click ripples never clip
static const CGFloat kHotspotX = 36.0;
static const CGFloat kHotspotY = 36.0;

#define MAX_RIPPLES 4
static const NSTimeInterval kRippleDuration = 0.44;
static const NSTimeInterval kClickPressDuration = 0.24;

typedef struct {
    BOOL active;
    NSTimeInterval startTime;
} RippleEvent;

@interface HaloCursorView : NSView {
    RippleEvent _ripples[MAX_RIPPLES];
}
@property(nonatomic, copy) NSString *statusLabel;
@property(nonatomic, assign) CGFloat popScale;       // spring pop-in/out scale
@property(nonatomic, assign) CGFloat popOffsetY;     // subtle vertical spring offset
@property(nonatomic, assign) CGFloat clickScale;     // tactile press compress/rebound
@property(nonatomic, assign) CGFloat tiltAngleDeg;   // subtle velocity-driven banking
@property(nonatomic, assign) CGFloat labelAlpha;     // smooth containerless text fade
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
        _popScale = 0.25;
        _popOffsetY = 8.0;
        _clickScale = 1.0;
        _tiltAngleDeg = 0.0;
        _labelAlpha = 0.0;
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

- (CGPathRef)createPointerPathWithOrigin:(CGPoint)origin scale:(CGFloat)s extraAngleDeg:(CGFloat)extraDeg {
    // Matches Halo's symmetric, full-bodied, subtly rounded macOS pointer icon
    CGPoint raw[4] = {
        {  0.00, -0.96 }, // apex (up)
        {  0.84,  0.74 }, // right wing
        {  0.00,  0.32 }, // inner notch
        { -0.84,  0.74 }, // left wing
    };
    CGFloat angle = (-42.0 + extraDeg) * M_PI / 180.0;
    CGFloat ca = cos(angle);
    CGFloat sa = sin(angle);

    CGPoint rotated[4];
    for (int i = 0; i < 4; i++) {
        rotated[i] = CGPointMake(
            raw[i].x * ca - raw[i].y * sa,
            raw[i].x * sa + raw[i].y * ca
        );
    }

    // Anchor apex (index 0) cleanly at the hotspot origin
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

- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] set];
    NSRectFill(dirtyRect);

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    // 1. Expanding concentric monochrome click ripples centered on the exact hotspot tip
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) continue;
        NSTimeInterval elapsed = now - _ripples[i].startTime;
        if (elapsed < 0.0 || elapsed >= kRippleDuration) continue;

        CGFloat t = (CGFloat)(elapsed / kRippleDuration);
        // Ease-out cubic expansion
        CGFloat ease = 1.0 - pow(1.0 - t, 3.0);
        CGFloat fade = pow(1.0 - t, 1.45);

        // Soft inner pulse glow
        CGFloat fillRadius = 3.0 + 13.0 * ease;
        CGRect fillRect = CGRectMake(
            kHotspotX - fillRadius,
            kHotspotY - fillRadius,
            fillRadius * 2.0,
            fillRadius * 2.0
        );
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.26 * fade);
        CGContextFillEllipseInRect(ctx, fillRect);
        CGContextRestoreGState(ctx);

        // Crisp expanding outer white ring with subtle dark shadow for legibility on white backgrounds
        CGFloat ringRadius = 4.0 + 24.0 * ease;
        CGRect ringRect = CGRectMake(
            kHotspotX - ringRadius,
            kHotspotY - ringRadius,
            ringRadius * 2.0,
            ringRadius * 2.0
        );
        CGContextSaveGState(ctx);
        CGColorRef ringShadow = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.42 * fade);
        CGContextSetShadowWithColor(ctx, CGSizeMake(0.0, 0.0), 3.0, ringShadow);
        CGColorRelease(ringShadow);
        CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.90 * fade);
        CGContextSetLineWidth(ctx, 2.0 - 1.25 * ease);
        CGContextStrokeEllipseInRect(ctx, ringRect);
        CGContextRestoreGState(ctx);
    }

    // 2. Pure white smooth-rounded pointer with spring pop + click press scale
    CGFloat combinedScale = fmax(0.01, self.popScale * self.clickScale);
    CGFloat s = 11.5 * combinedScale;
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY + self.popOffsetY);
    CGPathRef ptrPath = [self createPointerPathWithOrigin:hotspot scale:s extraAngleDeg:self.tiltAngleDeg];

    CGContextSaveGState(ctx);
    CGColorRef shadowColor = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.52);
    CGContextSetShadowWithColor(ctx, CGSizeMake(0.0, 2.0), 5.5, shadowColor);
    CGColorRelease(shadowColor);
    CGContextAddPath(ctx, ptrPath);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillPath(ctx);
    CGContextRestoreGState(ctx);

    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, ptrPath);
    CGContextSetRGBStrokeColor(ctx, 0.05, 0.05, 0.07, 0.36);
    CGContextSetLineWidth(ctx, 0.75);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(ptrPath);

    // 3. Containerless floating status text right beside the virtual pointer (ZERO box/background!)
    // If label ends with "…" or "...", animate the ellipsis smoothly as a minimalist loading indicator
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

        NSShadow *textShadow = [[NSShadow alloc] init];
        textShadow.shadowOffset = NSMakeSize(0.0, -1.0);
        textShadow.shadowBlurRadius = 4.0;
        textShadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.88 * la];

        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.97 alpha:0.98 * la],
            NSShadowAttributeName: textShadow,
        };

        NSShadow *outerShadow = [[NSShadow alloc] init];
        outerShadow.shadowOffset = NSMakeSize(0.0, 0.0);
        outerShadow.shadowBlurRadius = 8.0;
        outerShadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.75 * la];
        NSDictionary *shadowAttrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.0 alpha:0.35 * la],
            NSShadowAttributeName: outerShadow,
        };

        // Subtle horizontal glide-in with popScale
        CGFloat textSlideX = (1.0 - fmin(1.0, self.popScale)) * -6.0;
        CGFloat textX = kHotspotX + 24.0 + textSlideX;
        CGFloat textY = kHotspotY + 4.0 + self.popOffsetY * 0.5;
        NSRect textRect = NSMakeRect(textX, textY, kWindowWidth - kHotspotX - 54.0, 24.0);
        [baseText drawInRect:textRect withAttributes:shadowAttrs];
        [baseText drawInRect:textRect withAttributes:attrs];

        if (hasEllipsis) {
            NSSize baseSz = [baseText sizeWithAttributes:attrs];
            CGFloat dotStartX = textX + baseSz.width + 2.0;
            // Minimalist sequential 3-dot wave (smooth fade-in, calm ~1.15s rhythm)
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
                CGFloat finalAlpha = dotOp * la;
                NSShadow *dShadow = [[NSShadow alloc] init];
                dShadow.shadowOffset = NSMakeSize(0.0, -1.0);
                dShadow.shadowBlurRadius = 4.0;
                dShadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.85 * finalAlpha];
                NSDictionary *dAttrs = @{
                    NSFontAttributeName: font,
                    NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.97 alpha:finalAlpha],
                    NSShadowAttributeName: dShadow,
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

// Position & critically-damped spring velocity
@property(nonatomic, assign) CGFloat curX;
@property(nonatomic, assign) CGFloat curY;
@property(nonatomic, assign) CGFloat velX;
@property(nonatomic, assign) CGFloat velY;
@property(nonatomic, assign) CGFloat targetX;
@property(nonatomic, assign) CGFloat targetY;

// Visibility & spring pop-in / pop-out state
@property(nonatomic, assign) BOOL desiredVisible;
@property(nonatomic, assign) CGFloat curAlpha;
@property(nonatomic, assign) CGFloat popScale;
@property(nonatomic, assign) CGFloat popVel;
@property(nonatomic, assign) CGFloat popOffsetY;
@property(nonatomic, assign) CGFloat popOffsetVel;
@property(nonatomic, assign) CGFloat tiltDeg;
@property(nonatomic, assign) NSTimeInterval hideStartTime;
@property(nonatomic, assign) NSTimeInterval clickStartTime;
@property(nonatomic, assign) BOOL initializedPos;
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
        _curAlpha = 0.0;
        _popScale = 0.25;
        _popVel = 0.0;
        _popOffsetY = 10.0;
        _popOffsetVel = 0.0;
        _tiltDeg = 0.0;
        _hideStartTime = 0.0;
        _clickStartTime = 0.0;
        _initializedPos = NO;
        _lastTickTime = [NSDate timeIntervalSinceReferenceDate];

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
        _window.contentView = _cursorView;

        [self updateWindowFrame];

        // 120Hz ProMotion-ready physics loop (delta-time driven)
        _animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 120.0)
                                                      target:self
                                                    selector:@selector(tick:)
                                                    userInfo:nil
                                                     repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_animTimer forMode:NSRunLoopCommonModes];
    }
    return self;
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
    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    CGFloat dt = (CGFloat)(now - self.lastTickTime);
    self.lastTickTime = now;
    if (dt < 0.001) dt = 0.001;
    if (dt > 0.033) dt = 0.033;

    if (!self.window.isVisible && !self.desiredVisible) {
        return;
    }

    BOOL needsRedraw = NO;

    // 1. Silky critically-damped 2D spring glide for cursor movement
    CGFloat dx = self.targetX - self.curX;
    CGFloat dy = self.targetY - self.curY;
    if (fabs(dx) > 0.12 || fabs(dy) > 0.12 || fabs(self.velX) > 1.0 || fabs(self.velY) > 1.0) {
        CGFloat omega = 16.5; // crisp, silky Apple-like response (~220ms glide)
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

    // Subtle velocity-driven pointer banking (up to ±6.5 deg) for natural physical feel
    CGFloat targetTilt = fmax(-6.5, fmin(6.5, self.velX * 0.0045));
    if (fabs(targetTilt - self.tiltDeg) > 0.04) {
        self.tiltDeg += (targetTilt - self.tiltDeg) * fmin(1.0, dt * 16.0);
        self.cursorView.tiltAngleDeg = self.tiltDeg;
        needsRedraw = YES;
    }

    // 2. Pop-in ("蹦出") underdamped spring vs. Pop-out ("消失") smooth shrink-fade
    if (self.desiredVisible) {
        if (!self.window.isVisible) {
            [self.window orderFrontRegardless];
        }
        // Underdamped spring: snappy playful overshoot (~1.13x) settling cleanly at 1.0x
        CGFloat kScale = 440.0;
        CGFloat cScale = 23.0;
        CGFloat aScale = kScale * (1.0 - self.popScale) - cScale * self.popVel;
        self.popVel += aScale * dt;
        self.popScale += self.popVel * dt;

        // Vertical pop-up spring (10pt -> 0pt)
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
        // Disappear animation (~210ms): slight anticipation bump then crisp shrink + fade out
        NSTimeInterval elapsed = now - self.hideStartTime;
        CGFloat dur = 0.21;
        CGFloat t = (CGFloat)fmin(1.0, fmax(0.0, elapsed / dur));
        if (t < 1.0) {
            // Subtle ease-in-back shrink (1.0 -> 1.05 -> 0.25)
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
            self.window.alphaValue = 0.0;
            [self.window orderOut:nil];
        }
    }

    // 3. Click tactile press-down & elastic rebound + concentric ripple rings
    if (self.clickStartTime > 0.0) {
        NSTimeInterval elapsed = now - self.clickStartTime;
        if (elapsed < kClickPressDuration) {
            CGFloat t = (CGFloat)(elapsed / kClickPressDuration);
            CGFloat cs;
            if (t < 0.32) {
                // Fast crisp press down (1.0 -> 0.78)
                CGFloat u = t / 0.32;
                cs = 1.0 - 0.22 * sin(u * M_PI * 0.5);
            } else {
                // Springy rebound (0.78 -> 1.05 -> 1.0)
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

    // Keep animating dynamic ellipsis dots when statusLabel ends with "…" or "..."
    if (self.desiredVisible && self.curAlpha > 0.05 &&
        ([self.cursorView.statusLabel hasSuffix:@"…"] || [self.cursorView.statusLabel hasSuffix:@"..."])) {
        needsRedraw = YES;
    }

    if (needsRedraw) {
        [self.cursorView setNeedsDisplay:YES];
    }
}

- (void)handlePayload:(NSDictionary *)dict {
    NSString *cmd = [dict[@"cmd"] isKindOfClass:[NSString class]] ? dict[@"cmd"] : @"";
    NSString *label = [dict[@"label"] isKindOfClass:[NSString class]] ? dict[@"label"] : nil;
    NSNumber *nx = [dict[@"x"] isKindOfClass:[NSNumber class]] ? dict[@"x"] : nil;
    NSNumber *ny = [dict[@"y"] isKindOfClass:[NSNumber class]] ? dict[@"y"] : nil;

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    if ([cmd isEqualToString:@"hide"]) {
        if (self.desiredVisible) {
            self.desiredVisible = NO;
            self.hideStartTime = now;
        }
        return;
    }

    BOOL wasHidden = !self.desiredVisible && self.curAlpha < 0.05;

    if (nx && ny) {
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
    }

    if (wasHidden) {
        // Launch fresh spring pop-in ("蹦出") from compact scale with upward impulse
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
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        // Completely invisible to Dock, Cmd+Tab, menu bar, and other apps
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];

        HaloCursorController *controller = [[HaloCursorController alloc] init];

        // Read newline-delimited JSON commands from stdin on a dedicated thread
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
            // Parent closed stdin -> exit cleanly so no orphan process remains
            dispatch_async(dispatch_get_main_queue(), ^{
                [NSApp terminate:nil];
            });
        });

        [app run];
    }
    return 0;
}
