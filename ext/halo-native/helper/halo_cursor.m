// Independent lightweight macOS virtual cursor daemon for Halo.
// Runs with NSApplicationActivationPolicyProhibited (invisible to Dock/Cmd+Tab/other apps),
// listens on stdin for newline-delimited JSON commands, and renders Halo's smooth-rounded
// white pointer + containerless floating status text at 60fps.

#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <QuartzCore/QuartzCore.h>
#import <math.h>
#import <stdio.h>

static const CGFloat kWindowWidth = 360.0;
static const CGFloat kWindowHeight = 46.0;
// Hotspot offset inside window (top-left of pointer tip sits at (10, 8) from top-left)
static const CGFloat kHotspotX = 10.0;
static const CGFloat kHotspotY = 8.0;

@interface HaloCursorView : NSView
@property(nonatomic, copy) NSString *statusLabel;
@property(nonatomic, assign) CGFloat clickScale;
@end

@implementation HaloCursorView

- (BOOL)isFlipped {
    return YES;
}

- (CGPathRef)createPointerPathWithOrigin:(CGPoint)origin scale:(CGFloat)s {
    // Matches Halo's symmetric, full-bodied, subtly rounded macOS pointer icon
    // In flipped coordinates (+Y down): pointing up-left with apex at origin
    CGPoint raw[4] = {
        {  0.00, -0.96 }, // apex (up)
        {  0.84,  0.74 }, // right wing
        {  0.00,  0.32 }, // inner notch
        { -0.84,  0.74 }, // left wing
    };
    CGFloat angle = -42.0 * M_PI / 180.0; // CCW in screen coords -> apex points up-left
    CGFloat ca = cos(angle);
    CGFloat sa = sin(angle);

    CGPoint rotated[4];
    for (int i = 0; i < 4; i++) {
        rotated[i] = CGPointMake(
            raw[i].x * ca - raw[i].y * sa,
            raw[i].x * sa + raw[i].y * ca
        );
    }

    // Align apex (index 0) cleanly to hotspot origin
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

    CGFloat s = 11.5 * (self.clickScale > 0.1 ? self.clickScale : 1.0);
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY);
    CGPathRef ptrPath = [self createPointerPathWithOrigin:hotspot scale:s];

    // 1. Soft dark shadow + pure white pointer with subtle dark hairstroke for universal legibility
    CGContextSaveGState(ctx);
    CGColorRef shadowColor = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 0.52);
    CGContextSetShadowWithColor(ctx, CGSizeMake(0.0, 2.0), 5.0, shadowColor);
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

    // 2. Containerless floating status text right beside the virtual pointer (ZERO box/background!)
    if (self.statusLabel.length > 0) {
        NSFont *font = [NSFont fontWithName:@"Maple Mono NF CN" size:12.0];
        if (!font) {
            font = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
        }

        NSShadow *textShadow = [[NSShadow alloc] init];
        textShadow.shadowOffset = NSMakeSize(0.0, -1.0);
        textShadow.shadowBlurRadius = 4.0;
        textShadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.88];

        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.97 alpha:0.98],
            NSShadowAttributeName: textShadow,
        };

        // Subtle double-pass halo shadow so floating text stays readable over both pure white and pure black apps
        NSShadow *outerShadow = [[NSShadow alloc] init];
        outerShadow.shadowOffset = NSMakeSize(0.0, 0.0);
        outerShadow.shadowBlurRadius = 8.0;
        outerShadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.75];
        NSDictionary *shadowAttrs = @{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedWhite:0.0 alpha:0.35],
            NSShadowAttributeName: outerShadow,
        };

        NSRect textRect = NSMakeRect(kHotspotX + 24.0, kHotspotY + 4.0, kWindowWidth - kHotspotX - 30.0, 24.0);
        [self.statusLabel drawInRect:textRect withAttributes:shadowAttrs];
        [self.statusLabel drawInRect:textRect withAttributes:attrs];
    }
}

@end

@interface HaloCursorController : NSObject
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) HaloCursorView *cursorView;
@property(nonatomic, strong) NSTimer *animTimer;
@property(nonatomic, assign) CGFloat curX;
@property(nonatomic, assign) CGFloat curY;
@property(nonatomic, assign) CGFloat targetX;
@property(nonatomic, assign) CGFloat targetY;
@property(nonatomic, assign) CGFloat curAlpha;
@property(nonatomic, assign) CGFloat targetAlpha;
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
        _curAlpha = 0.0;
        _targetAlpha = 0.0;
        _initializedPos = NO;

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
        _cursorView.clickScale = 1.0;
        _cursorView.statusLabel = @"";
        _window.contentView = _cursorView;

        [self updateWindowFrame];

        _animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / 60.0)
                                                      target:self
                                                    selector:@selector(tick:)
                                                    userInfo:nil
                                                     repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_animTimer forMode:NSRunLoopCommonModes];
    }
    return self;
}

- (void)updateWindowFrame {
    // Convert top-left screen coords (macOS Quartz/CG) into AppKit bottom-left screen coords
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
    BOOL needsRedraw = NO;

    CGFloat dx = self.targetX - self.curX;
    CGFloat dy = self.targetY - self.curY;
    if (fabs(dx) > 0.25 || fabs(dy) > 0.25) {
        self.curX += dx * 0.24;
        self.curY += dy * 0.24;
        [self updateWindowFrame];
    } else if (dx != 0.0 || dy != 0.0) {
        self.curX = self.targetX;
        self.curY = self.targetY;
        [self updateWindowFrame];
    }

    CGFloat da = self.targetAlpha - self.curAlpha;
    if (fabs(da) > 0.01) {
        self.curAlpha += da * 0.22;
        if (self.curAlpha < 0.01 && self.targetAlpha == 0.0) {
            self.curAlpha = 0.0;
            [self.window orderOut:nil];
        } else {
            if (!self.window.isVisible) {
                [self.window orderFrontRegardless];
            }
            self.window.alphaValue = self.curAlpha;
        }
    }

    if (self.clickStartTime > 0.0) {
        NSTimeInterval elapsed = [NSDate timeIntervalSinceReferenceDate] - self.clickStartTime;
        if (elapsed < 0.18) {
            CGFloat t = (CGFloat)(elapsed / 0.18);
            self.cursorView.clickScale = 1.0 - 0.14 * sin(t * M_PI);
            needsRedraw = YES;
        } else {
            self.clickStartTime = 0.0;
            self.cursorView.clickScale = 1.0;
            needsRedraw = YES;
        }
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

    if ([cmd isEqualToString:@"hide"]) {
        self.targetAlpha = 0.0;
        return;
    }

    if (nx && ny) {
        CGFloat x = nx.doubleValue;
        CGFloat y = ny.doubleValue;
        if (!self.initializedPos || self.curAlpha < 0.02) {
            self.curX = x;
            self.curY = y;
            self.initializedPos = YES;
            [self updateWindowFrame];
        }
        self.targetX = x;
        self.targetY = y;
    }

    if (label != nil) {
        self.cursorView.statusLabel = label;
        [self.cursorView setNeedsDisplay:YES];
    }

    if ([cmd isEqualToString:@"click"]) {
        self.clickStartTime = [NSDate timeIntervalSinceReferenceDate];
    }

    self.targetAlpha = 1.0;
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
