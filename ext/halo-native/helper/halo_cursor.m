// Independent lightweight macOS virtual cursor & hand-drawn circle guide daemon for Halo.
// Runs with NSApplicationActivationPolicyAccessory (invisible to Dock/Cmd+Tab/Menu Bar),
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
static CGPoint haloHandDrawnPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat t, CGFloat seed) {
    CGFloat startAngle = -0.72 + 0.35 * sin(seed);
    CGFloat theta = startAngle + t * (M_PI * 2.0 * 1.07);
    CGFloat wobble = 1.0
        + 0.034 * sin(2.0 * theta + 0.65 + seed * 0.7)
        + 0.022 * cos(3.0 * theta - 0.45 - seed * 0.5)
        + 0.012 * sin(5.0 * theta + 1.10 + seed);
    // Gentle inward spiral tuck on the final overlap tail
    CGFloat tailTuck = (t > 0.90) ? (1.0 - 0.045 * ((t - 0.90) / 0.10)) : 1.0;
    CGFloat rScale = wobble * tailTuck;
    return CGPointMake(
        center.x + cos(theta) * rx * rScale,
        center.y + sin(theta) * ry * rScale
    );
}

static HaloAnnotationStyle haloResolveAnnotationStyle(
    NSString *styleStr,
    CGPoint localCenter,
    CGFloat rx,
    CGFloat ry,
    CGSize viewSize,
    NSString *cmd
) {
    NSString *norm = styleStr ? [[styleStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString] : @"";
    if ([norm isEqualToString:@"circle"] || [norm isEqualToString:@"ellipse"]) {
        return HaloAnnotationStyleCircle;
    }
    if ([norm isEqualToString:@"underline"] || [norm isEqualToString:@"line"]) {
        return HaloAnnotationStyleUnderline;
    }
    if ([norm isEqualToString:@"box"] || [norm isEqualToString:@"rect"] || [norm isEqualToString:@"frame"]) {
        return HaloAnnotationStyleBox;
    }
    if ([norm isEqualToString:@"arrow"] || [norm isEqualToString:@"pointer"]) {
        return HaloAnnotationStyleArrow;
    }
    if ([norm isEqualToString:@"bracket"] || [norm isEqualToString:@"brace"]) {
        return HaloAnnotationStyleBracket;
    }

    // Smart "auto" selection based on target geometry & screen edge clearance
    CGFloat safeRx = fmax(1.0, rx);
    CGFloat safeRy = fmax(1.0, ry);
    CGFloat aspect = safeRx / safeRy;
    CGFloat invAspect = safeRy / safeRx;

    // Wide horizontal strip (titles, search bars, links, tabs) -> organic underline
    if (aspect >= 2.65 && rx >= 90.0 && ry <= 52.0) {
        return HaloAnnotationStyleUnderline;
    }
    // Tall vertical panel / sidebar / list -> side accent brackets
    if (invAspect >= 2.05 && ry >= 72.0) {
        return HaloAnnotationStyleBracket;
    }
    // Large rectangular area / card / video player -> hand-drawn rounded frame
    if (rx >= 104.0 && ry >= 66.0) {
        return HaloAnnotationStyleBox;
    }
    // Small icon, explicit point, or near screen edge where a circle would clip -> curved pointer arrow
    BOOL nearEdge = (localCenter.x < rx + 18.0)
        || (localCenter.x > viewSize.width - rx - 18.0)
        || (localCenter.y < ry + 18.0)
        || (localCenter.y > viewSize.height - ry - 18.0);
    if (([cmd isEqualToString:@"point"] && rx <= 56.0 && ry <= 38.0)
        || (rx <= 34.0 && ry <= 30.0)
        || nearEdge) {
        return HaloAnnotationStyleArrow;
    }
    return HaloAnnotationStyleCircle;
}

typedef struct {
    CGPoint tail;
    CGPoint ctrl;
    CGPoint tip;
} HaloArrowGeom;

static HaloArrowGeom haloComputeArrowGeom(CGPoint center, CGFloat rx, CGFloat ry, CGSize viewSize, CGFloat seed) {
    // Pick approach vector pointing from target toward the most open side of the screen
    CGFloat dirX = (center.x > viewSize.width * 0.62) ? -1.0 : ((center.x < viewSize.width * 0.30) ? 1.0 : -0.82);
    CGFloat dirY = (center.y < viewSize.height * 0.28) ? 0.85 : ((center.y > viewSize.height * 0.78) ? -0.85 : 0.62);
    CGFloat len = hypot(dirX, dirY);
    if (len < 0.001) { dirX = -0.8; dirY = 0.6; len = 1.0; }
    dirX /= len;
    dirY /= len;

    CGFloat gap = fmin(fmax(fmin(rx, ry) * 0.52, 14.0), 34.0);
    CGFloat shaftLen = 84.0 + 12.0 * sin(seed);
    CGPoint tip = CGPointMake(center.x + dirX * gap, center.y + dirY * gap);
    CGPoint tail = CGPointMake(
        fmax(24.0, fmin(viewSize.width - 24.0, tip.x + dirX * shaftLen)),
        fmax(24.0, fmin(viewSize.height - 24.0, tip.y + dirY * shaftLen))
    );
    // Gentle perpendicular curve for organic hand-drawn feel
    CGFloat vx = tip.x - tail.x;
    CGFloat vy = tip.y - tail.y;
    CGFloat segLen = hypot(vx, vy);
    CGFloat perpX = segLen > 1.0 ? (-vy / segLen) : 0.0;
    CGFloat perpY = segLen > 1.0 ? (vx / segLen) : -1.0;
    CGFloat bendSign = (dirX < 0.0) ? -1.0 : 1.0;
    CGFloat bend = fmin(28.0, segLen * 0.26) * bendSign;
    CGPoint ctrl = CGPointMake(
        (tail.x + tip.x) * 0.5 + perpX * bend,
        (tail.y + tip.y) * 0.5 + perpY * bend
    );
    HaloArrowGeom g = { tail, ctrl, tip };
    return g;
}

static CGPoint haloQuadBezier(CGPoint p0, CGPoint p1, CGPoint p2, CGFloat t) {
    CGFloat u = 1.0 - t;
    return CGPointMake(
        u * u * p0.x + 2.0 * u * t * p1.x + t * t * p2.x,
        u * u * p0.y + 2.0 * u * t * p1.y + t * t * p2.y
    );
}

// Hand-drawn rounded box point for u in [0, 1] tracing top -> right -> bottom -> left with organic wobble
static CGPoint haloHandDrawnBoxPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat u, CGFloat seed) {
    CGFloat x0 = center.x - rx;
    CGFloat x1 = center.x + rx;
    CGFloat y0 = center.y - ry;
    CGFloat y1 = center.y + ry;
    CGFloat cr = fmin(14.0, fmin(rx, ry) * 0.34);
    CGFloat w = fmax(4.0, (x1 - x0) - 2.0 * cr);
    CGFloat h = fmax(4.0, (y1 - y0) - 2.0 * cr);
    CGFloat arc = (CGFloat)(M_PI * 0.5 * cr);
    CGFloat perim = 2.0 * (w + h) + 4.0 * arc;
    // Trace 1.03x perimeter for natural hand-drawn pen closure overlap
    CGFloat s = fmod(u * perim * 1.03, perim);

    CGPoint pt = CGPointZero;
    if (s < w) {
        pt = CGPointMake(x0 + cr + s, y0);
    } else if ((s -= w) < arc) {
        CGFloat a = -M_PI * 0.5 + (s / fmax(0.01, arc)) * (M_PI * 0.5);
        pt = CGPointMake(x1 - cr + cos(a) * cr, y0 + cr + sin(a) * cr);
    } else if ((s -= arc) < h) {
        pt = CGPointMake(x1, y0 + cr + s);
    } else if ((s -= h) < arc) {
        CGFloat a = (s / fmax(0.01, arc)) * (M_PI * 0.5);
        pt = CGPointMake(x1 - cr + cos(a) * cr, y1 - cr + sin(a) * cr);
    } else if ((s -= arc) < w) {
        pt = CGPointMake(x1 - cr - s, y1);
    } else if ((s -= w) < arc) {
        CGFloat a = M_PI * 0.5 + (s / fmax(0.01, arc)) * (M_PI * 0.5);
        pt = CGPointMake(x0 + cr + cos(a) * cr, y1 - cr + sin(a) * cr);
    } else if ((s -= arc) < h) {
        pt = CGPointMake(x0, y1 - cr - s);
    } else {
        s -= h;
        CGFloat a = M_PI + (s / fmax(0.01, arc)) * (M_PI * 0.5);
        pt = CGPointMake(x0 + cr + cos(a) * cr, y0 + cr + sin(a) * cr);
    }
    CGFloat wobX = 1.6 * sin(u * M_PI * 6.0 + seed);
    CGFloat wobY = 1.6 * cos(u * M_PI * 5.0 - seed * 0.8);
    return CGPointMake(pt.x + wobX, pt.y + wobY);
}

// MARK: - Multi-Layer On-Screen Drawing & Progressive Writing Models

static void haloResolveInkColor(NSString *colorStr, CGFloat darkMix, CGFloat *outR, CGFloat *outG, CGFloat *outB) {
    NSString *c = colorStr ? [colorStr.lowercaseString stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] : @"";
    if ([c isEqualToString:@"amber"] || [c isEqualToString:@"yellow"] || [c isEqualToString:@"gold"]) {
        *outR = 0.96; *outG = 0.66; *outB = 0.08;
    } else if ([c isEqualToString:@"emerald"] || [c isEqualToString:@"green"]) {
        *outR = 0.14; *outG = 0.75; *outB = 0.48;
    } else if ([c isEqualToString:@"sky"] || [c isEqualToString:@"blue"] || [c isEqualToString:@"cyan"]) {
        *outR = 0.18; *outG = 0.56; *outB = 0.98;
    } else if ([c isEqualToString:@"rose"] || [c isEqualToString:@"red"] || [c isEqualToString:@"pink"]) {
        *outR = 0.94; *outG = 0.25; *outB = 0.38;
    } else if ([c isEqualToString:@"violet"] || [c isEqualToString:@"purple"]) {
        *outR = 0.58; *outG = 0.38; *outB = 0.96;
    } else if ([c isEqualToString:@"ink"] || [c isEqualToString:@"white"] || [c isEqualToString:@"black"]) {
        *outR = lerpF(0.14, 0.95, darkMix);
        *outG = lerpF(0.15, 0.96, darkMix);
        *outB = lerpF(0.18, 0.98, darkMix);
    } else {
        // Signature Halo coral-orange ink
        *outR = 1.0; *outG = 0.38; *outB = 0.20;
    }
}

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

@implementation HaloCommittedStroke
@end

@class HaloScreenNote;

static const CGFloat kGlassNoteCornerRadius = 16.0;
static const CGFloat kGlassNotePadding = 16.0;

static NSImage *haloRoundedMaskImage(CGFloat radius) {
    static NSImage *cachedMask = nil;
    static CGFloat cachedRadius = 0.0;
    if (cachedMask && fabs(cachedRadius - radius) < 0.01) {
        return cachedMask;
    }
    CGFloat edge = radius * 2.0 + 2.0;
    NSSize sz = NSMakeSize(edge, edge);
    NSImage *img = [NSImage imageWithSize:sz flipped:NO drawingHandler:^BOOL(NSRect dstRect) {
        [[NSColor blackColor] setFill];
        [[NSBezierPath bezierPathWithRoundedRect:dstRect xRadius:radius yRadius:radius] fill];
        return YES;
    }];
    img.capInsets = NSEdgeInsetsMake(radius, radius, radius, radius);
    img.resizingMode = NSImageResizingModeStretch;
    cachedMask = img;
    cachedRadius = radius;
    return img;
}

static NSFont *haloScreenNoteFont(CGFloat fontSize) {
    CGFloat fSize = fmax(13.0, fmin(34.0, fontSize > 0.0 ? fontSize : 17.0));
    NSFont *font = [NSFont fontWithName:@"PingFang SC" size:fSize];
    if (!font) {
        font = [NSFont systemFontOfSize:fSize weight:NSFontWeightRegular];
    }
    return font;
}

static CGFloat haloScreenNoteVerticalPad(CGFloat fontSize) {
    NSFont *font = haloScreenNoteFont(fontSize);
    CGFloat lineH = ceil(font.ascender - font.descender + font.leading);
    CGFloat glyphInsetY = fmax(0.0, (lineH - font.pointSize) * 0.5);
    return fmax(10.0, round(kGlassNotePadding - glyphInsetY));
}

static NSMutableParagraphStyle *haloScreenNoteParagraphStyle(CGFloat fontSize) {
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    para.lineBreakMode = NSLineBreakByWordWrapping;
    para.lineSpacing = fmax(4.0, fontSize * 0.30);
    return para;
}

static NSSize haloMeasureScreenNoteText(NSString *text, CGFloat fontSize, CGFloat maxInnerWidth) {
    NSFont *font = haloScreenNoteFont(fontSize);
    if (!text || text.length == 0) {
        return NSMakeSize(48.0, ceil(font.ascender - font.descender + font.leading));
    }
    NSMutableParagraphStyle *para = haloScreenNoteParagraphStyle(font.pointSize);
    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSParagraphStyleAttributeName: para,
    };
    NSTextStorage *storage = [[NSTextStorage alloc] initWithString:text attributes:attrs];
    NSLayoutManager *lm = [[NSLayoutManager alloc] init];
    NSTextContainer *tc = [[NSTextContainer alloc] initWithContainerSize:NSMakeSize(fmax(80.0, maxInnerWidth), CGFLOAT_MAX)];
    tc.lineFragmentPadding = 0.0;
    [lm addTextContainer:tc];
    [storage addLayoutManager:lm];
    [lm ensureLayoutForTextContainer:tc];
    NSRect used = [lm usedRectForTextContainer:tc];

    // AppKit's NSTypesetter includes `para.lineSpacing` beneath the final line fragment too,
    // which makes the bottom padding look ~5pt taller than the top padding unless stripped.
    NSRange allGlyphs = [lm glyphRangeForTextContainer:tc];
    CGFloat visualH = used.size.height;
    if (allGlyphs.length > 0 && para.lineSpacing > 0.0) {
        NSRect lastLineRect = [lm lineFragmentRectForGlyphAtIndex:(NSMaxRange(allGlyphs) - 1) effectiveRange:NULL];
        CGFloat naturalSingleLineH = ceil(font.ascender - font.descender + font.leading);
        if (lastLineRect.size.height >= naturalSingleLineH + para.lineSpacing * 0.5) {
            visualH = fmax(naturalSingleLineH, visualH - para.lineSpacing);
        }
    }
    return NSMakeSize(ceil(used.size.width), ceil(visualH));
}

@interface HaloGlassNotePanel : NSPanel
@end

@implementation HaloGlassNotePanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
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

@implementation HaloGlassNoteContentView

- (BOOL)isFlipped {
    return YES;
}

- (BOOL)isOpaque {
    return NO;
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    (void)event;
    return YES;
}

- (NSRect)closeButtonRect {
    // Invisible 18x18pt hit target tucked cleanly into the top-right corner
    CGFloat hitSize = 18.0;
    return NSMakeRect(self.bounds.size.width - hitSize - 3.0, 3.0, hitSize, hitSize);
}

- (void)mouseDown:(NSEvent *)event {
    NSPoint local = [self convertPoint:event.locationInWindow fromView:nil];
    if (NSPointInRect(local, NSInsetRect([self closeButtonRect], -3.0, -3.0))) {
        if (self.onDismiss) {
            self.onDismiss();
        }
        return;
    }
    [super mouseDown:event];
}

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    HaloScreenNote *note = self.note;
    if (!note) return;

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGFloat dm = self.darkMix;
    CGRect bounds = self.bounds;
    CGFloat radius = fmin(kGlassNoteCornerRadius, fmin(bounds.size.width, bounds.size.height) * 0.5);

    // Clear outside rounded rect so borderless panel corners stay 100% transparent (never white!)
    CGContextClearRect(ctx, bounds);

    // Exact Halo main-panel frosted glass tint overlay clipped strictly inside the rounded rect:
    // Dark: rgba(15, 15, 18, 0.76) | Light: rgba(246, 246, 248, 0.74)
    CGPathRef fillPath = CGPathCreateWithRoundedRect(bounds, radius, radius, NULL);
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, fillPath);
    CGFloat bgR = lerpF(246.0 / 255.0, 15.0 / 255.0, dm);
    CGFloat bgG = lerpF(246.0 / 255.0, 15.0 / 255.0, dm);
    CGFloat bgB = lerpF(248.0 / 255.0, 18.0 / 255.0, dm);
    CGFloat bgA = lerpF(0.74, 0.76, dm);
    CGContextSetRGBFillColor(ctx, bgR, bgG, bgB, bgA);
    CGContextFillPath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(fillPath);

    // Razor-thin 0.5pt hairline border matching Halo main panel (`borderWindow`)
    CGRect strokeRect = CGRectInset(bounds, 0.5, 0.5);
    CGPathRef borderPath = CGPathCreateWithRoundedRect(strokeRect, fmax(1.0, radius - 0.5), fmax(1.0, radius - 0.5), NULL);
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, borderPath);
    CGFloat bR = lerpF(0.0, 1.0, dm);
    CGFloat bA = lerpF(0.11, 0.13, dm);
    CGContextSetRGBStrokeColor(ctx, bR, bR, bR, bA);
    CGContextSetLineWidth(ctx, 0.75);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(borderPath);

    // Draw progressive text with strictly uniform symmetric padding on all 4 sides (top/bottom/left/right)
    NSUInteger visLen = MIN(note.visibleLength, note.fullText.length);
    NSString *shown = (visLen > 0 && note.fullText) ? [note.fullText substringToIndex:visLen] : @"";
    if (shown.length > 0) {
        CGFloat pad = kGlassNotePadding;
        CGFloat innerW = fmax(40.0, bounds.size.width - pad * 2.0);
        NSFont *font = haloScreenNoteFont(note.fontSize);
        CGFloat textR = lerpF(24.0 / 255.0, 245.0 / 255.0, dm);
        CGFloat textG = lerpF(24.0 / 255.0, 245.0 / 255.0, dm);
        CGFloat textB = lerpF(27.0 / 255.0, 247.0 / 255.0, dm);
        CGFloat textA = lerpF(0.96, 0.98, dm);
        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSParagraphStyleAttributeName: haloScreenNoteParagraphStyle(font.pointSize),
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:textR green:textG blue:textB alpha:textA],
        };
        NSTextStorage *storage = [[NSTextStorage alloc] initWithString:shown attributes:attrs];
        NSLayoutManager *lm = [[NSLayoutManager alloc] init];
        NSTextContainer *tc = [[NSTextContainer alloc] initWithContainerSize:NSMakeSize(innerW + 0.5, CGFLOAT_MAX)];
        tc.lineFragmentPadding = 0.0;
        [lm addTextContainer:tc];
        [storage addLayoutManager:lm];
        [lm ensureLayoutForTextContainer:tc];
        NSRange glyphRange = [lm glyphRangeForTextContainer:tc];
        CGFloat textW = note.textBoxSize.width > 1.0 ? note.textBoxSize.width : innerW;
        CGFloat textH = note.textBoxSize.height > 1.0 ? note.textBoxSize.height : (bounds.size.height - pad * 2.0);
        CGFloat drawX = round((bounds.size.width - textW) * 0.5);
        CGFloat drawY = round((bounds.size.height - textH) * 0.5);
        [lm drawGlyphsForGlyphRange:glyphRange atPoint:NSMakePoint(drawX, drawY)];
    }

    // Minimal, compact bare `×` close glyph at top-right on hover (no circle/ring)
    CGFloat ha = note.hoverAlpha;
    if (ha > 0.01 && !note.userDismissed) {
        CGFloat cha = note.closeHoverAlpha;
        NSRect btnRect = [self closeButtonRect];
        CGFloat cx = NSMidX(btnRect);
        CGFloat cy = NSMidY(btnRect);
        CGFloat arm = 2.6;
        CGFloat xR = lerpF(0.20, 0.96, dm);
        CGFloat xG = lerpF(0.20, 0.96, dm);
        CGFloat xB = lerpF(0.24, 0.98, dm);
        CGFloat xA = lerpF(0.42, 0.92, cha) * ha;
        CGContextSaveGState(ctx);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineWidth(ctx, 1.15);
        CGContextSetRGBStrokeColor(ctx, xR, xG, xB, xA);
        CGContextBeginPath(ctx);
        CGContextMoveToPoint(ctx, cx - arm, cy - arm);
        CGContextAddLineToPoint(ctx, cx + arm, cy + arm);
        CGContextMoveToPoint(ctx, cx + arm, cy - arm);
        CGContextAddLineToPoint(ctx, cx - arm, cy + arm);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
    }
}

@end

@implementation HaloScreenNote

- (void)teardownPanel {
    if (_notePanel) {
        _notePanel.ignoresMouseEvents = YES;
        [_notePanel orderOut:nil];
        [_notePanel close];
        _notePanel = nil;
    }
    _effectView = nil;
    if (_contentView) {
        _contentView.onDismiss = nil;
        _contentView.note = nil;
        _contentView = nil;
    }
}

- (void)dealloc {
    [self teardownPanel];
}

@end

// MARK: - Full-Screen Action & Hand-Drawn Circle Overlay View

@interface HaloCircleOverlayView : NSView {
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

@implementation HaloCircleOverlayView

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (self) {
        _activeInkR = 1.0;
        _activeInkG = 0.38;
        _activeInkB = 0.20;
        _committedStrokes = [NSMutableArray array];
        _screenNotes = [NSMutableArray array];
    }
    return self;
}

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

- (void)resetLiveTrace {
    _traceCount = 0;
}

- (NSTimeInterval)nextFifoFadeStartForNow:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec {
    NSTimeInterval safeHold = fmax(1.2, holdSec);
    NSTimeInterval candidate = now + safeHold;
    NSTimeInterval maxPrevFadeStart = 0.0;
    for (HaloCommittedStroke *layer in self.committedStrokes) {
        // Ignore items already being fast-faded out by a fresh non-keepExisting round
        if (layer.fadeDuration <= kAnnotationFastFadeDuration + 0.05) continue;
        if (layer.fadeStartTime > maxPrevFadeStart) {
            maxPrevFadeStart = layer.fadeStartTime;
        }
    }
    for (HaloScreenNote *note in self.screenNotes) {
        if (note.writingActive) continue;
        if (note.fadeDuration <= kAnnotationFastFadeDuration + 0.05) continue;
        if (note.fadeStartTime > maxPrevFadeStart) {
            maxPrevFadeStart = note.fadeStartTime;
        }
    }
    if (maxPrevFadeStart > 0.0) {
        candidate = fmax(candidate, maxPrevFadeStart + kAnnotationFifoStaggerSec);
    }
    return candidate;
}

- (void)populateFallbackTracePoints {
    _traceCount = 0;
    CGPoint localCenter = CGPointMake(
        self.centerCG.x - self.screenOriginCG.x,
        self.centerCG.y - self.screenOriginCG.y
    );
    CGFloat seed = self.strokeSeed;
    if (self.annotationStyle == HaloAnnotationStyleUnderline) {
        CGFloat viewH = self.bounds.size.height;
        CGFloat baseY = fmin(viewH - 16.0, localCenter.y + fmin(self.ry, 34.0) + 5.0);
        CGFloat x0 = localCenter.x - self.rx;
        CGFloat x1 = localCenter.x + self.rx;
        const int steps = 56;
        for (int i = 0; i <= steps; i++) {
            CGFloat t = (CGFloat)i / (CGFloat)steps;
            CGFloat px = lerpF(x0, x1, t);
            CGFloat py = baseY - 2.4 * sin(t * M_PI) + 1.5 * sin(t * M_PI * 2.8 + seed);
            [self appendLiveTracePointCG:CGPointMake(px + self.screenOriginCG.x, py + self.screenOriginCG.y) moveTo:(i == 0)];
        }
    } else if (self.annotationStyle == HaloAnnotationStyleBox) {
        const int totalSteps = 96;
        for (int i = 0; i <= totalSteps; i++) {
            CGFloat t = (CGFloat)i / (CGFloat)totalSteps;
            CGPoint p = haloHandDrawnBoxPoint(localCenter, self.rx, self.ry, t, seed);
            [self appendLiveTracePointCG:CGPointMake(p.x + self.screenOriginCG.x, p.y + self.screenOriginCG.y) moveTo:(i == 0)];
        }
    } else if (self.annotationStyle == HaloAnnotationStyleArrow) {
        HaloArrowGeom g = haloComputeArrowGeom(localCenter, self.rx, self.ry, self.bounds.size, seed);
        const int shaftSteps = 44;
        for (int i = 0; i <= shaftSteps; i++) {
            CGFloat t = (CGFloat)i / (CGFloat)shaftSteps;
            CGPoint p = haloQuadBezier(g.tail, g.ctrl, g.tip, t);
            [self appendLiveTracePointCG:CGPointMake(p.x + self.screenOriginCG.x, p.y + self.screenOriginCG.y) moveTo:(i == 0)];
        }
        CGFloat angle = atan2(g.tip.y - g.ctrl.y, g.tip.x - g.ctrl.x);
        CGFloat headLen = 15.5;
        CGPoint w1 = CGPointMake(g.tip.x + cos(angle + M_PI - 0.48) * headLen, g.tip.y + sin(angle + M_PI - 0.48) * headLen);
        CGPoint w2 = CGPointMake(g.tip.x + cos(angle + M_PI + 0.48) * headLen, g.tip.y + sin(angle + M_PI + 0.48) * headLen);
        [self appendLiveTracePointCG:CGPointMake(g.tip.x + self.screenOriginCG.x, g.tip.y + self.screenOriginCG.y) moveTo:YES];
        [self appendLiveTracePointCG:CGPointMake(w1.x + self.screenOriginCG.x, w1.y + self.screenOriginCG.y) moveTo:NO];
        [self appendLiveTracePointCG:CGPointMake(g.tip.x + self.screenOriginCG.x, g.tip.y + self.screenOriginCG.y) moveTo:YES];
        [self appendLiveTracePointCG:CGPointMake(w2.x + self.screenOriginCG.x, w2.y + self.screenOriginCG.y) moveTo:NO];
    } else {
        const int totalSteps = 96;
        for (int i = 0; i <= totalSteps; i++) {
            CGFloat t = (CGFloat)i / (CGFloat)totalSteps;
            CGPoint p = haloHandDrawnPoint(localCenter, self.rx, self.ry, t, seed);
            [self appendLiveTracePointCG:CGPointMake(p.x + self.screenOriginCG.x, p.y + self.screenOriginCG.y) moveTo:(i == 0)];
        }
    }
}

- (void)commitCurrentLiveTraceAtTime:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec {
    if (_traceCount <= 0 && !self.useLiveTrace && self.drawProgress > 0.01) {
        [self populateFallbackTracePoints];
    }
    if (_traceCount <= 0) {
        self.drawingLive = NO;
        self.drawProgress = 0.0;
        self.hintLabel = @"";
        self.hintAlpha = 0.0;
        return;
    }
    HaloCommittedStroke *layer = [[HaloCommittedStroke alloc] init];
    layer.pointsData = [NSData dataWithBytes:_tracePoints length:(NSUInteger)_traceCount * sizeof(TracePoint)];
    layer.pointCount = _traceCount;
    layer.inkR = self.activeInkR;
    layer.inkG = self.activeInkG;
    layer.inkB = self.activeInkB;
    layer.isHighlighter = self.activeIsHighlighter;
    layer.style = self.annotationStyle;
    layer.centerCG = self.centerCG;
    layer.rx = self.rx;
    layer.ry = self.ry;
    layer.strokeSeed = self.strokeSeed;
    if (self.annotationStyle == HaloAnnotationStyleArrow && _traceCount >= 2) {
        layer.hasArrowTail = YES;
        layer.arrowTailCG = _tracePoints[0].ptCG;
    } else {
        layer.hasArrowTail = NO;
        layer.arrowTailCG = CGPointZero;
    }
    layer.hintLabel = self.hintLabel ?: @"";
    layer.finishedAt = now;
    layer.holdSeconds = fmax(1.2, holdSec);
    layer.fadeStartTime = [self nextFifoFadeStartForNow:now holdSeconds:layer.holdSeconds];
    layer.fadeDuration = kAnnotationFadeDuration;
    layer.currentAlpha = 1.0;
    layer.hintFadeOffsetY = 0.0;
    if (!self.committedStrokes) {
        self.committedStrokes = [NSMutableArray array];
    }
    if (self.committedStrokes.count >= MAX_COMMITTED_STROKES) {
        [self.committedStrokes removeObjectAtIndex:0];
    }
    [self.committedStrokes addObject:layer];
    _traceCount = 0;
    self.drawingLive = NO;
    self.drawProgress = 0.0;
    self.hintLabel = @"";
    self.hintAlpha = 0.0;
    self.hintOffsetY = 0.0;
}

- (void)beginFastFadeExistingLayersAtTime:(NSTimeInterval)now {
    // Smoothly dissolve previous turn's annotations instead of abruptly cutting them off.
    if (_traceCount > 0 || (!self.useLiveTrace && self.drawProgress > 0.01)) {
        [self commitCurrentLiveTraceAtTime:now holdSeconds:1.2];
    }
    for (HaloCommittedStroke *layer in self.committedStrokes) {
        if (layer.fadeDuration > kAnnotationFastFadeDuration + 0.05) {
            layer.fadeStartTime = now;
            layer.fadeDuration = kAnnotationFastFadeDuration;
        }
    }
    for (HaloScreenNote *note in self.screenNotes) {
        note.writingActive = NO;
        note.autoAnimate = NO;
        if (note.fadeDuration > kAnnotationFastFadeDuration + 0.05) {
            note.fadeStartTime = now;
            note.fadeDuration = kAnnotationFastFadeDuration;
        }
    }
}

- (void)refreshHoldForExistingLayersAtTime:(NSTimeInterval)now minHoldSeconds:(NSTimeInterval)holdSec {
    // Extend active hold while strictly preserving FIFO order and staggered disappearance.
    NSMutableArray *items = [NSMutableArray array];
    for (HaloCommittedStroke *layer in self.committedStrokes) {
        if (layer.fadeDuration > kAnnotationFastFadeDuration + 0.05) {
            [items addObject:layer];
        }
    }
    for (HaloScreenNote *note in self.screenNotes) {
        if (!note.writingActive && note.fadeDuration > kAnnotationFastFadeDuration + 0.05) {
            [items addObject:note];
        }
    }
    if (items.count == 0) return;
    [items sortUsingComparator:^NSComparisonResult(id a, id b) {
        NSTimeInterval ta = [a isKindOfClass:[HaloCommittedStroke class]]
            ? ((HaloCommittedStroke *)a).fadeStartTime
            : ((HaloScreenNote *)a).fadeStartTime;
        NSTimeInterval tb = [b isKindOfClass:[HaloCommittedStroke class]]
            ? ((HaloCommittedStroke *)b).fadeStartTime
            : ((HaloScreenNote *)b).fadeStartTime;
        if (ta < tb) return NSOrderedAscending;
        if (ta > tb) return NSOrderedDescending;
        return NSOrderedSame;
    }];

    NSTimeInterval minFirstFadeStart = now + fmax(2.0, fmin(holdSec, 6.0) * 0.65);
    NSTimeInterval prevFadeStart = 0.0;
    for (NSUInteger i = 0; i < items.count; i++) {
        id obj = items[i];
        if ([obj isKindOfClass:[HaloCommittedStroke class]]) {
            HaloCommittedStroke *layer = (HaloCommittedStroke *)obj;
            // Don't resurrect an item that is already more than halfway faded out
            if (layer.fadeStartTime > 0.0 && now > layer.fadeStartTime + layer.fadeDuration * 0.45) {
                continue;
            }
            NSTimeInterval target = (prevFadeStart > 0.0)
                ? fmax(layer.fadeStartTime, prevFadeStart + kAnnotationFifoStaggerSec)
                : fmax(layer.fadeStartTime, minFirstFadeStart);
            layer.fadeStartTime = target;
            if (now < target) {
                layer.currentAlpha = 1.0;
                layer.hintFadeOffsetY = 0.0;
            }
            prevFadeStart = target;
        } else {
            HaloScreenNote *note = (HaloScreenNote *)obj;
            if (note.fadeStartTime > 0.0 && now > note.fadeStartTime + note.fadeDuration * 0.45) {
                continue;
            }
            NSTimeInterval target = (prevFadeStart > 0.0)
                ? fmax(note.fadeStartTime, prevFadeStart + kAnnotationFifoStaggerSec)
                : fmax(note.fadeStartTime, minFirstFadeStart);
            note.fadeStartTime = target;
            if (now < target) {
                note.currentAlpha = 1.0;
                note.fadeOffsetY = 0.0;
            }
            prevFadeStart = target;
        }
    }
}

- (BOOL)advanceCommittedLifecyclesAtTime:(NSTimeInterval)now {
    BOOL fadingOrRemoved = NO;

    for (NSInteger i = (NSInteger)self.committedStrokes.count - 1; i >= 0; i--) {
        HaloCommittedStroke *layer = self.committedStrokes[(NSUInteger)i];
        if (layer.fadeStartTime > 0.0 && now >= layer.fadeStartTime) {
            NSTimeInterval dur = fmax(0.18, layer.fadeDuration);
            CGFloat t = (CGFloat)fmin(1.0, (now - layer.fadeStartTime) / dur);
            CGFloat smooth = t * t * (3.0 - 2.0 * t);
            layer.currentAlpha = pow(fmax(0.0, 1.0 - smooth), 1.18);
            layer.hintFadeOffsetY = -6.0 * smooth;
            fadingOrRemoved = YES;
            if (t >= 1.0 || layer.currentAlpha <= 0.004) {
                [self.committedStrokes removeObjectAtIndex:(NSUInteger)i];
            }
        } else {
            layer.currentAlpha = 1.0;
            layer.hintFadeOffsetY = 0.0;
        }
    }

    for (NSInteger i = (NSInteger)self.screenNotes.count - 1; i >= 0; i--) {
        HaloScreenNote *note = self.screenNotes[(NSUInteger)i];
        if (note.writingActive) {
            note.currentAlpha = 1.0;
            note.fadeOffsetY = 0.0;
            continue;
        }
        if (note.fadeStartTime > 0.0 && now >= note.fadeStartTime) {
            NSTimeInterval dur = fmax(0.18, note.fadeDuration);
            CGFloat t = (CGFloat)fmin(1.0, (now - note.fadeStartTime) / dur);
            CGFloat smooth = t * t * (3.0 - 2.0 * t);
            note.currentAlpha = pow(fmax(0.0, 1.0 - smooth), 1.18);
            note.fadeOffsetY = -6.0 * smooth;
            fadingOrRemoved = YES;
            if (t >= 1.0 || note.currentAlpha <= 0.004) {
                [note teardownPanel];
                [self.screenNotes removeObjectAtIndex:(NSUInteger)i];
            }
        } else {
            note.currentAlpha = 1.0;
            note.fadeOffsetY = 0.0;
        }
    }

    return fadingOrRemoved;
}

- (void)clearAllLayers {
    _traceCount = 0;
    [self.committedStrokes removeAllObjects];
    for (HaloScreenNote *note in self.screenNotes) {
        [note teardownPanel];
    }
    [self.screenNotes removeAllObjects];
    self.drawingLive = NO;
    self.activeIsHighlighter = NO;
    self.hintLabel = @"";
}

- (BOOL)hasAnyAnnotationContent {
    return _traceCount > 0 || self.committedStrokes.count > 0 || self.screenNotes.count > 0;
}

- (void)appendLiveTracePointCG:(CGPoint)ptCG moveTo:(BOOL)moveTo {
    if (_traceCount >= MAX_TRACE_POINTS) {
        return;
    }
    if (!moveTo && _traceCount > 0) {
        CGPoint prev = _tracePoints[_traceCount - 1].ptCG;
        if (hypot(ptCG.x - prev.x, ptCG.y - prev.y) < 0.6) {
            return;
        }
    }
    _tracePoints[_traceCount].ptCG = ptCG;
    _tracePoints[_traceCount].moveTo = moveTo || (_traceCount == 0);
    _traceCount += 1;
}

- (BOOL)hasLiveTrace {
    return _traceCount > 0;
}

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
                         occupied:(NSMutableArray<NSValue *> *)occupied {
    CGFloat viewW = self.bounds.size.width;
    CGFloat viewH = self.bounds.size.height;
    CGPoint localCenter = CGPointMake(
        centerCG.x - self.screenOriginCG.x,
        centerCG.y - self.screenOriginCG.y
    );

    // Build ordered candidate positions (preferred -> opposite -> top -> bottom -> vertical nudges)
    CGRect candidates[14];
    CGRect *candPtr = candidates;
    __block int candCount = 0;
    void (^addCand)(CGFloat, CGFloat) = ^(CGFloat rawX, CGFloat rawY) {
        if (candCount >= 14) return;
        CGFloat cx = fmax(12.0, fmin(viewW - pillW - 12.0, rawX));
        CGFloat cy = fmax(12.0, fmin(viewH - pillH - 12.0, rawY + floatOffsetY));
        candPtr[candCount++] = CGRectMake(cx, cy, pillW, pillH);
    };

    if (style == HaloAnnotationStyleUnderline) {
        CGFloat baseY = fmin(viewH - 16.0, localCenter.y + fmin(ry, 34.0) + 5.0);
        CGFloat belowY = baseY + 13.0;
        CGFloat aboveY = localCenter.y - ry - pillH - 10.0;
        if (belowY + pillH + 10.0 <= viewH) {
            addCand(localCenter.x - pillW * 0.5, belowY);
            addCand(localCenter.x - pillW * 0.5, aboveY);
        } else {
            addCand(localCenter.x - pillW * 0.5, aboveY);
            addCand(localCenter.x - pillW * 0.5, belowY);
        }
        addCand(localCenter.x + rx + 12.0, localCenter.y - pillH * 0.5);
        addCand(localCenter.x - rx - 12.0 - pillW, localCenter.y - pillH * 0.5);
    } else if (style == HaloAnnotationStyleArrow) {
        CGPoint arrowTail;
        CGPoint arrowTip = localCenter;
        if (hasArrowTail) {
            arrowTail = CGPointMake(
                arrowTailCG.x - self.screenOriginCG.x,
                arrowTailCG.y - self.screenOriginCG.y
            );
        } else {
            HaloArrowGeom g = haloComputeArrowGeom(localCenter, rx, ry, self.bounds.size, seed);
            arrowTail = g.tail;
            arrowTip = g.tip;
        }
        BOOL tailIsLeft = arrowTail.x <= arrowTip.x;
        CGFloat primaryX = tailIsLeft ? (arrowTail.x - pillW - 10.0) : (arrowTail.x + 10.0);
        CGFloat altX = tailIsLeft ? (arrowTail.x + 10.0) : (arrowTail.x - pillW - 10.0);
        if (primaryX >= 12.0 && primaryX + pillW <= viewW - 12.0) {
            addCand(primaryX, arrowTail.y - pillH * 0.5);
        }
        addCand(arrowTail.x - pillW * 0.5, arrowTail.y - pillH - 10.0);
        addCand(arrowTail.x - pillW * 0.5, arrowTail.y + 12.0);
        addCand(altX, arrowTail.y - pillH * 0.5);
    } else {
        CGFloat rightX = localCenter.x + rx + 14.0;
        CGFloat leftX = localCenter.x - rx - 14.0 - pillW;
        if (rightX + pillW + 12.0 <= viewW) {
            addCand(rightX, localCenter.y - pillH * 0.5);
            addCand(leftX, localCenter.y - pillH * 0.5);
        } else {
            addCand(leftX, localCenter.y - pillH * 0.5);
            addCand(rightX, localCenter.y - pillH * 0.5);
        }
        addCand(localCenter.x - pillW * 0.5, localCenter.y - ry - pillH - 12.0);
        addCand(localCenter.x - pillW * 0.5, localCenter.y + ry + 12.0);
    }

    // Add gentle vertical nudges around candidate[0] so densely clustered marks stack cleanly
    if (candCount > 0) {
        CGRect base = candidates[0];
        CGFloat baseY = base.origin.y - floatOffsetY;
        const CGFloat step = pillH + 8.0;
        for (int k = 1; k <= 4; k++) {
            addCand(base.origin.x, baseY + step * (CGFloat)k);
            addCand(base.origin.x, baseY - step * (CGFloat)k);
        }
    }

    CGRect bestRect = candCount > 0 ? candidates[0] : CGRectMake(12.0, 12.0, pillW, pillH);
    CGFloat bestOverlap = 1e12;
    for (int i = 0; i < candCount; i++) {
        CGRect cand = candidates[i];
        CGRect padded = CGRectInset(cand, -4.0, -4.0);
        CGFloat overlapArea = 0.0;
        for (NSValue *val in occupied) {
            CGRect other = [val rectValue];
            CGRect inter = CGRectIntersection(padded, other);
            if (!CGRectIsNull(inter) && !CGRectIsEmpty(inter)) {
                overlapArea += inter.size.width * inter.size.height;
            }
        }
        if (overlapArea <= 0.01) {
            bestRect = cand;
            break;
        }
        if (overlapArea < bestOverlap) {
            bestOverlap = overlapArea;
            bestRect = cand;
        }
    }

    if (occupied) {
        [occupied addObject:[NSValue valueWithRect:bestRect]];
    }
    return bestRect;
}

- (CGRect)computeHintPillRectForWidth:(CGFloat)pillW height:(CGFloat)pillH {
    BOOL hasTail = (self.annotationStyle == HaloAnnotationStyleArrow && self.useLiveTrace && _traceCount >= 2);
    CGPoint tailCG = hasTail ? _tracePoints[0].ptCG : CGPointZero;
    return [self resolvePillRectForStyle:self.annotationStyle
                                centerCG:self.centerCG
                                      rx:self.rx
                                      ry:self.ry
                            hasArrowTail:hasTail
                             arrowTailCG:tailCG
                              strokeSeed:self.strokeSeed
                                   width:pillW
                                  height:pillH
                            floatOffsetY:self.hintOffsetY
                                occupied:nil];
}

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
                occupied:(NSMutableArray<NSValue *> *)occupied {
    if (!text || text.length == 0 || ha <= 0.01) return;
    NSFont *font = [NSFont fontWithName:@"Maple Mono NF CN" size:12.5];
    if (!font) {
        font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightMedium];
    }
    // Neutral/monochrome strokes use Halo's frosted dark glass pill; colored strokes auto-balance text contrast
    BOOL isNeutralInk = (fabs(inkR - inkG) < 0.06 && fabs(inkG - inkB) < 0.06);
    CGFloat fillR = isNeutralInk ? 0.09 : inkR;
    CGFloat fillG = isNeutralInk ? 0.10 : inkG;
    CGFloat fillB = isNeutralInk ? 0.13 : inkB;
    CGFloat fillA = (isNeutralInk ? 0.90 : 0.94) * ha;
    CGFloat lum = 0.299 * fillR + 0.587 * fillG + 0.114 * fillB;
    NSColor *textColor = (lum > 0.62)
        ? [NSColor colorWithCalibratedRed:0.08 green:0.09 blue:0.11 alpha:0.96 * ha]
        : [NSColor colorWithCalibratedRed:1.0 green:1.0 blue:1.0 alpha:0.98 * ha];
    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSForegroundColorAttributeName: textColor,
    };
    NSSize textSz = [text sizeWithAttributes:attrs];
    CGFloat padX = 11.0;
    CGFloat pillW = fmin(textSz.width + padX * 2.0, 280.0);
    CGFloat pillH = 26.0;
    CGRect pillRect = [self resolvePillRectForStyle:style
                                           centerCG:centerCG
                                                 rx:rx
                                                 ry:ry
                                       hasArrowTail:hasArrowTail
                                        arrowTailCG:arrowTailCG
                                         strokeSeed:seed
                                              width:pillW
                                             height:pillH
                                       floatOffsetY:floatOffsetY
                                           occupied:occupied];

    CGPathRef pill = CGPathCreateWithRoundedRect(pillRect, 8.0, 8.0, NULL);
    CGContextSaveGState(ctx);
    CGContextSetShadowWithColor(
        ctx,
        CGSizeMake(0.0, -2.0),
        8.0,
        [NSColor colorWithCalibratedRed:0.0 green:0.0 blue:0.0 alpha:0.20 * ha].CGColor
    );
    CGContextAddPath(ctx, pill);
    CGContextSetRGBFillColor(ctx, fillR, fillG, fillB, fillA);
    CGContextFillPath(ctx);
    CGContextRestoreGState(ctx);

    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, pill);
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, (isNeutralInk ? 0.16 : 0.24) * ha);
    CGContextSetLineWidth(ctx, 0.9);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(pill);

    NSRect textRect = NSMakeRect(pillRect.origin.x + padX, pillRect.origin.y + 4.5, pillW - padX * 2.0, pillH - 6.0);
    [text drawInRect:textRect withAttributes:attrs];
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
    if (self.useLiveTrace && _traceCount > 0 && self.strokeAlpha > 0.005) {
        CGFloat minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        for (int i = 0; i < _traceCount; i++) {
            CGFloat lx = _tracePoints[i].ptCG.x - self.screenOriginCG.x;
            CGFloat ly = _tracePoints[i].ptCG.y - self.screenOriginCG.y;
            if (lx < minX) minX = lx;
            if (ly < minY) minY = ly;
            if (lx > maxX) maxX = lx;
            if (ly > maxY) maxY = ly;
        }
        NSRect traceRect = NSMakeRect(minX - 28.0, minY - 28.0, (maxX - minX) + 56.0, (maxY - minY) + 56.0);
        r = NSIsEmptyRect(r) ? traceRect : NSUnionRect(r, traceRect);
        if (self.hintLabel.length > 0 && self.hintAlpha > 0.005) {
            CGRect pr = [self computeHintPillRectForWidth:286.0 height:34.0];
            NSRect pillRect = NSMakeRect(pr.origin.x - 10.0, pr.origin.y - 10.0, pr.size.width + 20.0, pr.size.height + 20.0);
            r = NSUnionRect(r, pillRect);
        }
    } else if (self.drawProgress > 0.005 && self.strokeAlpha > 0.005) {
        CGFloat cx = self.centerCG.x - self.screenOriginCG.x;
        CGFloat cy = self.centerCG.y - self.screenOriginCG.y;
        NSRect strokeRect;
        if (self.annotationStyle == HaloAnnotationStyleArrow) {
            HaloArrowGeom g = haloComputeArrowGeom(CGPointMake(cx, cy), self.rx, self.ry, self.bounds.size, self.strokeSeed);
            CGFloat minX = fmin(fmin(g.tail.x, g.tip.x), g.ctrl.x) - 28.0;
            CGFloat minY = fmin(fmin(g.tail.y, g.tip.y), g.ctrl.y) - 28.0;
            CGFloat maxX = fmax(fmax(g.tail.x, g.tip.x), g.ctrl.x) + 28.0;
            CGFloat maxY = fmax(fmax(g.tail.y, g.tip.y), g.ctrl.y) + 28.0;
            strokeRect = NSMakeRect(minX, minY, maxX - minX, maxY - minY);
        } else if (self.annotationStyle == HaloAnnotationStyleUnderline) {
            CGFloat baseY = fmin(self.bounds.size.height - 16.0, cy + fmin(self.ry, 34.0) + 5.0);
            strokeRect = NSMakeRect(cx - self.rx - 22.0, baseY - 22.0, (self.rx + 22.0) * 2.0, 52.0);
        } else {
            CGFloat padX = self.rx * 1.15 + 24.0;
            CGFloat padY = self.ry * 1.15 + 24.0;
            strokeRect = NSMakeRect(cx - padX, cy - padY, padX * 2.0, padY * 2.0);
        }
        r = NSIsEmptyRect(r) ? strokeRect : NSUnionRect(r, strokeRect);
        if (self.hintLabel.length > 0 && self.hintAlpha > 0.005) {
            CGRect pr = [self computeHintPillRectForWidth:286.0 height:34.0];
            NSRect pillRect = NSMakeRect(pr.origin.x - 10.0, pr.origin.y - 10.0, pr.size.width + 20.0, pr.size.height + 20.0);
            r = NSUnionRect(r, pillRect);
        }
    }
    if (self.committedStrokes.count > 0 || self.screenNotes.count > 0) {
        // Multi-layer strokes or on-screen written notes active: dirty union covers full overlay cleanly
        return self.bounds;
    }
    if (NSIsEmptyRect(r)) return NSZeroRect;
    return NSIntersectionRect(r, self.bounds);
}

- (void)drawInkPath:(CGPathRef)path
          inContext:(CGContextRef)ctx
               inkR:(CGFloat)inkR
               inkG:(CGFloat)inkG
               inkB:(CGFloat)inkB
       primaryWidth:(CGFloat)primaryWidth
      isHighlighter:(BOOL)isHighlighter
              alpha:(CGFloat)alpha
             breath:(CGFloat)breath
            darkMix:(CGFloat)dm {
    if (!path || CGPathIsEmpty(path) || alpha <= 0.005) return;
    if (isHighlighter) {
        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        CGContextSetLineWidth(ctx, 19.0);
        CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.34 * alpha * breath);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);

        CGContextSaveGState(ctx);
        CGContextAddPath(ctx, path);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineJoin(ctx, kCGLineJoinRound);
        CGContextSetLineWidth(ctx, 11.0);
        CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.24 * alpha * breath);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
        return;
    }

    // Soft outer glow halo around the hand-drawn stroke
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, primaryWidth + 3.6);
    CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.22 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    // Crisp outer contrast rim
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, primaryWidth + 1.25);
    CGFloat rimR = lerpF(1.0, 0.14, dm * 0.4);
    CGFloat rimG = lerpF(0.98, 0.14, dm * 0.4);
    CGFloat rimB = lerpF(0.96, 0.16, dm * 0.4);
    CGContextSetRGBStrokeColor(ctx, rimR, rimG, rimB, 0.36 * alpha);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);

    // Primary crisp hand-drawn ink stroke
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, path);
    CGContextSetLineCap(ctx, kCGLineCapRound);
    CGContextSetLineJoin(ctx, kCGLineJoinRound);
    CGContextSetLineWidth(ctx, primaryWidth);
    CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, 0.96 * alpha * breath);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
}

- (void)drawScreenNotesInContext:(CGContextRef)ctx
                         darkMix:(CGFloat)dm
                        occupied:(NSMutableArray<NSValue *> *)occupied {
    (void)ctx;
    (void)dm;
    // Screen notes now render in dedicated native NSVisualEffectView glass panels
    // (100% matching Halo's main panel hudWindow blur). Register their occupied rects
    // here so hand-drawn shape hint pills still avoid overlapping any glass text card.
    if (!occupied || self.screenNotes.count == 0) return;
    for (HaloScreenNote *note in self.screenNotes) {
        CGFloat noteAlpha = note.writingActive ? 1.0 : note.currentAlpha;
        if (noteAlpha <= 0.01 || !note.layoutPlaced) continue;
        CGRect localRect = CGRectMake(
            note.placedScreenRectCG.origin.x - self.screenOriginCG.x,
            note.placedScreenRectCG.origin.y - self.screenOriginCG.y + note.fadeOffsetY,
            note.placedScreenRectCG.size.width,
            note.placedScreenRectCG.size.height
        );
        note.cachedLocalRect = localRect;
        [occupied addObject:[NSValue valueWithRect:localRect]];
    }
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

    // 3. Multi-layer hand-drawn screen annotations & progressive on-screen notes
    CGFloat alpha = self.strokeAlpha;
    CGFloat breath = 0.92 + 0.08 * sin(self.breathPhase);

    // 3A. Committed stroke layers (each with its own independent FIFO hold & smooth fade-out)
    if (self.committedStrokes.count > 0) {
        for (HaloCommittedStroke *layer in self.committedStrokes) {
            CGFloat layerAlpha = layer.currentAlpha;
            if (layerAlpha <= 0.005) continue;
            const TracePoint *pts = (const TracePoint *)layer.pointsData.bytes;
            NSInteger cnt = layer.pointCount;
            if (!pts || cnt <= 0) continue;
            CGMutablePathRef lpath = CGPathCreateMutable();
            BOOL hasSeg = NO;
            CGPoint prevL = CGPointZero;
            for (NSInteger i = 0; i < cnt; i++) {
                CGPoint lp = CGPointMake(
                    pts[i].ptCG.x - self.screenOriginCG.x,
                    pts[i].ptCG.y - self.screenOriginCG.y
                );
                if (i == 0 || pts[i].moveTo) {
                    CGPathMoveToPoint(lpath, NULL, lp.x, lp.y);
                    prevL = lp;
                } else {
                    CGPathAddLineToPoint(lpath, NULL, lp.x, lp.y);
                    prevL = lp;
                    hasSeg = YES;
                }
            }
            if (!hasSeg && cnt == 1) {
                CGPathAddLineToPoint(lpath, NULL, prevL.x + 0.5, prevL.y + 0.5);
            }
            CGFloat lw = (layer.style == HaloAnnotationStyleUnderline || layer.style == HaloAnnotationStyleArrow) ? 3.1 : 2.85;
            [self drawInkPath:lpath
                    inContext:ctx
                         inkR:layer.inkR
                         inkG:layer.inkG
                         inkB:layer.inkB
                 primaryWidth:lw
                isHighlighter:layer.isHighlighter
                        alpha:layerAlpha
                       breath:breath
                      darkMix:dm];
            CGPathRelease(lpath);
        }
    }

    // 3B. Active stroke (live 120Hz cursor trace OR animated fallback shape)
    BOOL hasActiveStroke = ((self.useLiveTrace && _traceCount > 0) || (!self.useLiveTrace && self.drawProgress > 0.005)) && alpha > 0.005;
    if (hasActiveStroke) {
        CGPoint localCenter = CGPointMake(
            self.centerCG.x - self.screenOriginCG.x,
            self.centerCG.y - self.screenOriginCG.y
        );

        CGMutablePathRef path = CGPathCreateMutable();
        CGMutablePathRef accentPath = NULL;
        CGFloat prog = fmax(0.0, fmin(1.0, self.drawProgress));
        CGFloat seed = self.strokeSeed;
        CGPoint liveTipLocal = CGPointZero;
        BOOL hasLiveTip = NO;

        if (self.useLiveTrace) {
            BOOL hasSegment = NO;
            CGPoint prevLocal = CGPointZero;
            for (int i = 0; i < _traceCount; i++) {
                CGPoint lp = CGPointMake(
                    _tracePoints[i].ptCG.x - self.screenOriginCG.x,
                    _tracePoints[i].ptCG.y - self.screenOriginCG.y
                );
                if (i == 0 || _tracePoints[i].moveTo) {
                    CGPathMoveToPoint(path, NULL, lp.x, lp.y);
                    prevLocal = lp;
                } else {
                    CGPathAddLineToPoint(path, NULL, lp.x, lp.y);
                    prevLocal = lp;
                    hasSegment = YES;
                }
                liveTipLocal = lp;
                hasLiveTip = YES;
            }
            if (!hasSegment && _traceCount == 1) {
                CGPathAddLineToPoint(path, NULL, prevLocal.x + 0.5, prevLocal.y + 0.5);
            }
        } else if (self.annotationStyle == HaloAnnotationStyleUnderline) {
        CGFloat viewH = self.bounds.size.height;
        CGFloat baseY = fmin(viewH - 16.0, localCenter.y + fmin(self.ry, 34.0) + 5.0);
        CGFloat x0 = localCenter.x - self.rx;
        CGFloat x1 = localCenter.x + self.rx;
        CGFloat mainProg = fmin(1.0, prog / 0.78);
        const int steps = 56;
        int maxStep = (int)ceil(mainProg * (CGFloat)steps);
        if (maxStep >= 1) {
            for (int i = 0; i <= maxStep; i++) {
                CGFloat t = fmin(mainProg, (CGFloat)i / (CGFloat)steps);
                CGFloat px = lerpF(x0, x1, t);
                CGFloat arch = -2.4 * sin(t * M_PI) + 1.5 * sin(t * M_PI * 2.8 + seed);
                CGFloat py = baseY + arch;
                if (i == 0) CGPathMoveToPoint(path, NULL, px, py);
                else CGPathAddLineToPoint(path, NULL, px, py);
            }
        }
        // Subtle natural second sweep accent (organic marker under-flick)
        if (prog > 0.74) {
            CGFloat subProg = fmin(1.0, (prog - 0.74) / 0.26);
            accentPath = CGPathCreateMutable();
            CGFloat ax0 = lerpF(x0, x1, 0.22);
            CGFloat ax1 = lerpF(x0, x1, 0.84);
            const int subSteps = 24;
            int subMax = (int)ceil(subProg * (CGFloat)subSteps);
            for (int i = 0; i <= subMax; i++) {
                CGFloat t = fmin(subProg, (CGFloat)i / (CGFloat)subSteps);
                CGFloat px = lerpF(ax0, ax1, t);
                CGFloat py = baseY + 6.5 - 1.4 * sin(t * M_PI) + 0.8 * cos(t * M_PI * 2.0 + seed);
                if (i == 0) CGPathMoveToPoint(accentPath, NULL, px, py);
                else CGPathAddLineToPoint(accentPath, NULL, px, py);
            }
        }
    } else if (self.annotationStyle == HaloAnnotationStyleBox) {
        const int totalSteps = 128;
        int maxStep = (int)ceil(prog * (CGFloat)totalSteps);
        if (maxStep >= 2) {
            CGPoint p0 = haloHandDrawnBoxPoint(localCenter, self.rx, self.ry, 0.0, seed);
            CGPathMoveToPoint(path, NULL, p0.x, p0.y);
            for (int i = 1; i <= maxStep; i++) {
                CGFloat t = fmin(prog, (CGFloat)i / (CGFloat)totalSteps);
                CGPoint p = haloHandDrawnBoxPoint(localCenter, self.rx, self.ry, t, seed);
                CGPathAddLineToPoint(path, NULL, p.x, p.y);
            }
        }
    } else if (self.annotationStyle == HaloAnnotationStyleArrow) {
        HaloArrowGeom g = haloComputeArrowGeom(localCenter, self.rx, self.ry, self.bounds.size, seed);
        CGFloat shaftProg = fmin(1.0, prog / 0.72);
        const int shaftSteps = 44;
        int maxStep = (int)ceil(shaftProg * (CGFloat)shaftSteps);
        if (maxStep >= 1) {
            for (int i = 0; i <= maxStep; i++) {
                CGFloat t = fmin(shaftProg, (CGFloat)i / (CGFloat)shaftSteps);
                CGPoint p = haloQuadBezier(g.tail, g.ctrl, g.tip, t);
                if (i == 0) CGPathMoveToPoint(path, NULL, p.x, p.y);
                else CGPathAddLineToPoint(path, NULL, p.x, p.y);
            }
        }
        // Two-stroke organic hand-drawn arrowhead
        if (prog > 0.70) {
            CGFloat headProg = fmin(1.0, (prog - 0.70) / 0.30);
            CGFloat tanX = g.tip.x - g.ctrl.x;
            CGFloat tanY = g.tip.y - g.ctrl.y;
            CGFloat angle = atan2(tanY, tanX);
            CGFloat headLen = 15.5;
            CGFloat w1 = angle + M_PI - 0.48;
            CGFloat w2 = angle + M_PI + 0.48;
            CGFloat p1 = fmin(1.0, headProg * 2.0);
            CGPoint wing1 = CGPointMake(g.tip.x + cos(w1) * headLen * p1, g.tip.y + sin(w1) * headLen * p1);
            CGPathMoveToPoint(path, NULL, g.tip.x, g.tip.y);
            CGPathAddLineToPoint(path, NULL, wing1.x, wing1.y);
            if (headProg > 0.48) {
                CGFloat p2 = fmin(1.0, (headProg - 0.48) / 0.52);
                CGPoint wing2 = CGPointMake(g.tip.x + cos(w2) * headLen * p2, g.tip.y + sin(w2) * headLen * p2);
                CGPathMoveToPoint(path, NULL, g.tip.x, g.tip.y);
                CGPathAddLineToPoint(path, NULL, wing2.x, wing2.y);
            }
        }
    } else if (self.annotationStyle == HaloAnnotationStyleBracket) {
        CGFloat x0 = localCenter.x - self.rx;
        CGFloat x1 = localCenter.x + self.rx;
        CGFloat y0 = localCenter.y - self.ry;
        CGFloat y1 = localCenter.y + self.ry;
        CGFloat serif = fmin(18.0, fmax(10.0, self.rx * 0.28));
        // Left bracket [ (0.0 .. 0.52)
        CGFloat lp = fmin(1.0, prog / 0.52);
        const int bSteps = 32;
        int lMax = (int)ceil(lp * (CGFloat)bSteps);
        for (int i = 0; i <= lMax; i++) {
            CGFloat t = fmin(lp, (CGFloat)i / (CGFloat)bSteps);
            CGPoint p;
            if (t < 0.16) {
                CGFloat u = t / 0.16;
                p = CGPointMake(lerpF(x0 + serif, x0, u), y0 + 1.0 * sin(u * M_PI));
            } else if (t < 0.84) {
                CGFloat u = (t - 0.16) / 0.68;
                p = CGPointMake(x0 - 3.2 * sin(u * M_PI) + 1.0 * sin(u * M_PI * 3.0 + seed), lerpF(y0, y1, u));
            } else {
                CGFloat u = (t - 0.84) / 0.16;
                p = CGPointMake(lerpF(x0, x0 + serif, u), y1 - 1.0 * sin(u * M_PI));
            }
            if (i == 0) CGPathMoveToPoint(path, NULL, p.x, p.y);
            else CGPathAddLineToPoint(path, NULL, p.x, p.y);
        }
        // Right bracket ] (0.48 .. 1.0)
        if (prog > 0.48) {
            CGFloat rp = fmin(1.0, (prog - 0.48) / 0.52);
            int rMax = (int)ceil(rp * (CGFloat)bSteps);
            for (int i = 0; i <= rMax; i++) {
                CGFloat t = fmin(rp, (CGFloat)i / (CGFloat)bSteps);
                CGPoint p;
                if (t < 0.16) {
                    CGFloat u = t / 0.16;
                    p = CGPointMake(lerpF(x1 - serif, x1, u), y0 + 1.0 * sin(u * M_PI));
                } else if (t < 0.84) {
                    CGFloat u = (t - 0.16) / 0.68;
                    p = CGPointMake(x1 + 3.2 * sin(u * M_PI) + 1.0 * cos(u * M_PI * 3.0 + seed), lerpF(y0, y1, u));
                } else {
                    CGFloat u = (t - 0.84) / 0.16;
                    p = CGPointMake(lerpF(x1, x1 - serif, u), y1 - 1.0 * sin(u * M_PI));
                }
                if (i == 0) CGPathMoveToPoint(path, NULL, p.x, p.y);
                else CGPathAddLineToPoint(path, NULL, p.x, p.y);
            }
        }
    } else {
        // Default: organic hand-drawn circle / ellipse
        const int totalSteps = 128;
        int maxStep = (int)ceil(prog * (CGFloat)totalSteps);
        if (maxStep >= 2) {
            CGPoint p0 = haloHandDrawnPoint(localCenter, self.rx, self.ry, 0.0, seed);
            CGPathMoveToPoint(path, NULL, p0.x, p0.y);
            for (int i = 1; i <= maxStep; i++) {
                CGFloat t = fmin(prog, (CGFloat)i / (CGFloat)totalSteps);
                CGPoint p = haloHandDrawnPoint(localCenter, self.rx, self.ry, t, seed);
                CGPathAddLineToPoint(path, NULL, p.x, p.y);
            }
        }
    }

        if (!CGPathIsEmpty(path)) {
            CGFloat primaryWidth = (self.annotationStyle == HaloAnnotationStyleUnderline || self.annotationStyle == HaloAnnotationStyleArrow) ? 3.1 : 2.85;
            [self drawInkPath:path
                    inContext:ctx
                         inkR:self.activeInkR
                         inkG:self.activeInkG
                         inkB:self.activeInkB
                 primaryWidth:primaryWidth
                isHighlighter:self.activeIsHighlighter
                        alpha:alpha
                       breath:breath
                      darkMix:dm];

            if (accentPath && !CGPathIsEmpty(accentPath)) {
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, accentPath);
                CGContextSetLineCap(ctx, kCGLineCapRound);
                CGContextSetLineJoin(ctx, kCGLineJoinRound);
                CGContextSetLineWidth(ctx, 2.0);
                CGContextSetRGBStrokeColor(ctx, self.activeInkR, self.activeInkG, self.activeInkB, 0.78 * alpha * breath);
                CGContextStrokePath(ctx);
                CGContextRestoreGState(ctx);
            }

            // Glowing live pen nib spark while actively tracing a stroke
            if (self.drawingLive && hasLiveTip) {
                CGFloat nibR = self.activeIsHighlighter ? 9.0 : 5.2;
                CGContextSaveGState(ctx);
                CGContextSetRGBFillColor(ctx, self.activeInkR, self.activeInkG, self.activeInkB, 0.34 * alpha);
                CGContextFillEllipseInRect(ctx, CGRectMake(liveTipLocal.x - nibR * 1.9, liveTipLocal.y - nibR * 1.9, nibR * 3.8, nibR * 3.8));
                CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 0.96 * alpha);
                CGContextFillEllipseInRect(ctx, CGRectMake(liveTipLocal.x - nibR * 0.55, liveTipLocal.y - nibR * 0.55, nibR * 1.1, nibR * 1.1));
                CGContextRestoreGState(ctx);
            }
        }

        CGPathRelease(path);
        if (accentPath) CGPathRelease(accentPath);
    }

    // 3C. Progressive on-screen written text notes (independent per-note FIFO lifecycle)
    NSMutableArray<NSValue *> *occupiedLabelRects = [NSMutableArray array];
    [self drawScreenNotesInContext:ctx darkMix:dm occupied:occupiedLabelRects];

    // 3D. Dedicated top-layer pass for ALL hint pills (committed + active) with 2D collision avoidance
    // Ensures multiple circles/lines simultaneously display all their labels without overlapping or clobbering.
    for (HaloCommittedStroke *layer in self.committedStrokes) {
        if (layer.hintLabel.length == 0 || layer.currentAlpha <= 0.01) continue;
        [self drawHintPillText:layer.hintLabel
                     inContext:ctx
                         style:layer.style
                      centerCG:layer.centerCG
                            rx:layer.rx
                            ry:layer.ry
                  hasArrowTail:layer.hasArrowTail
                   arrowTailCG:layer.arrowTailCG
                    strokeSeed:layer.strokeSeed
                          inkR:layer.inkR
                          inkG:layer.inkG
                          inkB:layer.inkB
                         alpha:layer.currentAlpha
                  floatOffsetY:layer.hintFadeOffsetY
                      occupied:occupiedLabelRects];
    }

    if (hasActiveStroke && self.hintLabel.length > 0 && self.hintAlpha > 0.01) {
        BOOL hasTail = (self.annotationStyle == HaloAnnotationStyleArrow && self.useLiveTrace && _traceCount >= 2);
        CGPoint tailCG = hasTail ? _tracePoints[0].ptCG : CGPointZero;
        [self drawHintPillText:self.hintLabel
                     inContext:ctx
                         style:self.annotationStyle
                      centerCG:self.centerCG
                            rx:self.rx
                            ry:self.ry
                  hasArrowTail:hasTail
                   arrowTailCG:tailCG
                    strokeSeed:self.strokeSeed
                          inkR:self.activeInkR
                          inkG:self.activeInkG
                          inkB:self.activeInkB
                         alpha:self.hintAlpha
                  floatOffsetY:self.hintOffsetY
                      occupied:occupiedLabelRects];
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

    // Companion HUD strictly augments macOS's native real system cursor (ZERO simulated pointer
    // and ZERO virtual scroll-wheel overlay — native OS scroll speaks for itself!).
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY + self.popOffsetY);

    if (self.isDragging) {
        CGFloat gr = 3.8;
        CGRect grabRect = CGRectMake(hotspot.x - gr, hotspot.y - gr, gr * 2.0, gr * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, 0.85);
        CGContextFillEllipseInRect(ctx, grabRect);
        CGContextRestoreGState(ctx);
    }

    CGFloat anchorY = hotspot.y + 10.0;
    CGFloat textOffsetX = 20.0;

    // Minimalist status copy: no leading waveform bars, pulsing dots, or loading spinners.
    // In-progress states are indicated strictly by the animated three-dot ellipsis after the text.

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
        BOOL allowEllipsis = !self.typingActive && !isHotkeyBadge;
        BOOL hasEllipsis = allowEllipsis
            && (self.visualMode == HaloVisualModeSpinner || self.visualMode == HaloVisualModeWaveform);
        NSString *baseText = [[self.statusLabel stringByReplacingOccurrencesOfString:@"\r" withString:@" "]
                              stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
        if (!self.typingActive && !isHotkeyBadge) {
            if ([baseText hasSuffix:@"…"]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 1];
            } else if ([baseText hasSuffix:@"..."]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 3];
            } else if ([baseText hasSuffix:@"中"]) {
                if (allowEllipsis) hasEllipsis = YES;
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
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.90 * la],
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
                CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, caretBlink * la);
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
            CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, lerpF(0.10, 0.16, dm) * la);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, badgePath);
            CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, lerpF(0.22, 0.30, dm) * la);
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
    if (!self.animActivityToken) {
        // Prevent macOS App Nap from throttling or stalling annotation hold/fade timers
        // when the user isn't moving the mouse. Released immediately in `pauseAnimTimer`.
        self.animActivityToken = [[NSProcessInfo processInfo]
            beginActivityWithOptions:(NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical)
                              reason:@"Halo live cursor and screen annotation animation"];
    }
    if (!self.animTimer) {
        NSInteger fps = (self.targetFps >= 30 && self.targetFps <= 120) ? self.targetFps : 120;
        self.lastTickTime = [NSDate timeIntervalSinceReferenceDate];
        self.animTimer = [NSTimer scheduledTimerWithTimeInterval:(1.0 / (double)fps)
                                                          target:self
                                                        selector:@selector(tick:)
                                                        userInfo:nil
                                                         repeats:YES];
        self.animTimer.tolerance = 0.0;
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
    if (self.animActivityToken) {
        [[NSProcessInfo processInfo] endActivity:self.animActivityToken];
        self.animActivityToken = nil;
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
    if (!self.desiredVisible) {
        return;
    }
    CGFloat nx = mouseCg.x;
    CGFloat ny = mouseCg.y;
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
    if (!self.desiredVisible) {
        return;
    }
    [self snapFollowToCGPoint:[self currentMouseInCGCoords]];
}

- (void)handleSystemThemeChanged:(NSNotification *)note {
    (void)note;
    dispatch_async(dispatch_get_main_queue(), ^{
        BOOL isDark = haloIsSystemDarkMode();
        self.targetDarkMix = isDark ? 1.0 : 0.0;
        NSApp.appearance = [NSAppearance appearanceNamed:(isDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua)];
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
    self.cachedPrimaryH = primaryH;
    NSPoint appKitPt = NSMakePoint(ptCG.x, primaryH - ptCG.y);
    NSArray<NSScreen *> *screens = [NSScreen screens];
    NSScreen *target = [NSScreen mainScreen] ?: screens.firstObject;
    for (NSScreen *scr in screens) {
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

- (NSRect)appKitFrameForNoteRectCG:(CGRect)rectCG verticalOffset:(CGFloat)offsetY {
    CGFloat primaryH = self.cachedPrimaryH > 1.0 ? self.cachedPrimaryH : [self primaryScreenHeight];
    CGFloat cgY = rectCG.origin.y + offsetY;
    CGFloat appKitY = primaryH - (cgY + rectCG.size.height);
    return NSMakeRect(round(rectCG.origin.x), round(appKitY), ceil(rectCG.size.width), ceil(rectCG.size.height));
}

- (void)syncBorderAndAppearanceForNote:(HaloScreenNote *)note darkMix:(CGFloat)dm {
    if (!note.notePanel || !note.effectView) return;
    NSAppearanceName winName = (dm >= 0.5) ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
    if (![note.notePanel.appearance.name isEqualToString:winName]) {
        note.notePanel.appearance = [NSAppearance appearanceNamed:winName];
    }
    NSAppearanceName vibName = (dm >= 0.5) ? NSAppearanceNameVibrantDark : NSAppearanceNameVibrantLight;
    if (![note.effectView.appearance.name isEqualToString:vibName]) {
        note.effectView.appearance = [NSAppearance appearanceNamed:vibName];
    }
}

- (void)createAndPlaceGlassPanelForNote:(HaloScreenNote *)note atTime:(NSTimeInterval)now {
    CGFloat primaryH = [self primaryScreenHeight];
    self.cachedPrimaryH = primaryH;
    NSPoint appKitAnchor = NSMakePoint(note.anchorCG.x, primaryH - note.anchorCG.y);
    NSArray<NSScreen *> *screens = [NSScreen screens];
    NSScreen *target = [NSScreen mainScreen] ?: screens.firstObject;
    for (NSScreen *scr in screens) {
        if (NSPointInRect(appKitAnchor, scr.frame)) {
            target = scr;
            break;
        }
    }
    NSRect visible = target ? target.visibleFrame : NSMakeRect(0, 0, 1440, 875);
    CGFloat margin = 16.0;
    CGFloat safeMinX = visible.origin.x + margin;
    CGFloat safeMaxX = visible.origin.x + visible.size.width - margin;
    CGFloat safeMinY = primaryH - (visible.origin.y + visible.size.height) + margin;
    CGFloat safeMaxY = primaryH - visible.origin.y - margin;
    CGFloat safeW = fmax(220.0, safeMaxX - safeMinX);
    CGFloat safeH = fmax(160.0, safeMaxY - safeMinY);

    CGFloat padX = kGlassNotePadding;
    CGFloat padY = haloScreenNoteVerticalPad(note.fontSize);
    CGFloat maxW = fmax(180.0, fmin(safeW, note.maxWidth > 0.0 ? note.maxWidth : 380.0));
    CGFloat fSize = fmax(13.0, fmin(34.0, note.fontSize > 0.0 ? note.fontSize : 17.0));
    NSSize textSz = haloMeasureScreenNoteText(note.fullText, fSize, maxW - padX * 2.0);
    note.textBoxSize = textSz;
    CGFloat cardW = fmin(maxW, fmax(76.0, textSz.width + padX * 2.0));
    CGFloat cardH = fmin(safeH, fmax(fSize + padY * 2.0, textSz.height + padY * 2.0));
    note.cardSize = CGSizeMake(cardW, cardH);

    // Collect existing visible non-dismissed cards for collision-free multi-card 2D placement
    NSMutableArray<NSValue *> *occupied = [NSMutableArray array];
    CGFloat groupTopY = safeMinY + 24.0;
    BOOL hasGroupTop = NO;
    for (HaloScreenNote *other in self.circleView.screenNotes) {
        if (other == note || other.userDismissed || !other.layoutPlaced) continue;
        if (!other.writingActive && other.currentAlpha <= 0.05) continue;
        // Skip items already fast-fading from a replaced batch
        if (!other.writingActive && other.fadeDuration <= kAnnotationFastFadeDuration + 0.05) continue;
        [occupied addObject:[NSValue valueWithRect:other.placedScreenRectCG]];
        if (!hasGroupTop || other.placedScreenRectCG.origin.y < groupTopY) {
            groupTopY = other.placedScreenRectCG.origin.y;
            hasGroupTop = YES;
        }
    }

    CGFloat gap = 12.0;
    CGFloat baseX = fmax(safeMinX, fmin(safeMaxX - cardW, note.anchorCG.x));
    CGFloat baseY = fmax(safeMinY, fmin(safeMaxY - cardH, note.anchorCG.y));
    if (!hasGroupTop) {
        groupTopY = baseY;
    }

    BOOL (^collides)(CGRect) = ^BOOL(CGRect cand) {
        for (NSValue *val in occupied) {
            CGRect other = CGRectInset([val rectValue], -gap * 0.45, -gap * 0.45);
            if (CGRectIntersectsRect(cand, other)) return YES;
        }
        return NO;
    };

    // Build candidate column X positions: primary column first, then alternate left/right
    // preferring the side with more free horizontal space on screen.
    CGFloat safeMidX = (safeMinX + safeMaxX) * 0.5;
    BOOL preferLeft = (baseX + cardW * 0.5) > safeMidX;
    CGFloat colStep = cardW + gap;
    CGFloat candidateCols[7];
    int colCount = 0;
    candidateCols[colCount++] = baseX;
    for (int step = 1; step <= 3; step++) {
        CGFloat leftX = baseX - colStep * (CGFloat)step;
        CGFloat rightX = baseX + colStep * (CGFloat)step;
        if (preferLeft) {
            if (leftX >= safeMinX - 2.0) candidateCols[colCount++] = fmax(safeMinX, leftX);
            if (rightX + cardW <= safeMaxX + 2.0) candidateCols[colCount++] = fmin(safeMaxX - cardW, rightX);
        } else {
            if (rightX + cardW <= safeMaxX + 2.0) candidateCols[colCount++] = fmin(safeMaxX - cardW, rightX);
            if (leftX >= safeMinX - 2.0) candidateCols[colCount++] = fmax(safeMinX, leftX);
        }
    }

    CGRect placed = CGRectMake(baseX, baseY, cardW, cardH);
    BOOL foundFree = NO;
    for (int ci = 0; ci < colCount && !foundFree; ci++) {
        CGFloat cx = candidateCols[ci];
        CGFloat cy = (ci == 0) ? baseY : fmax(safeMinY, fmin(safeMaxY - cardH, groupTopY));
        for (int attempt = 0; attempt < 16; attempt++) {
            CGRect cand = CGRectMake(cx, cy, cardW, cardH);
            if (!collides(cand)) {
                placed = cand;
                foundFree = YES;
                break;
            }
            // Jump below the lowest intersecting rect in this column
            CGFloat nextY = cy + 32.0;
            for (NSValue *val in occupied) {
                CGRect other = CGRectInset([val rectValue], -gap * 0.45, -gap * 0.45);
                if (CGRectIntersectsRect(cand, other)) {
                    CGFloat below = CGRectGetMaxY([val rectValue]) + gap;
                    if (below > nextY) nextY = below;
                }
            }
            if (nextY + cardH <= safeMaxY + 1.0) {
                cy = nextY;
            } else {
                // Out of vertical room in this column; try wrapping from top of column once, else next column
                if (ci == 0 && cy > safeMinY + 24.0 && attempt == 0) {
                    cy = safeMinY;
                    continue;
                }
                break;
            }
        }
    }

    note.placedScreenRectCG = placed;
    note.layoutPlaced = YES;
    note.createdAt = now;
    note.appearAlpha = 0.0;
    note.hoverAlpha = 0.0;
    note.closeHoverAlpha = 0.0;
    note.isHovered = NO;
    note.isCloseHovered = NO;
    note.userDismissed = NO;
    note.lastRenderedDarkMix = -1.0;
    note.lastRenderedVisibleLen = NSUIntegerMax;
    note.lastRenderedHoverAlpha = -1.0;
    note.lastRenderedCloseHoverAlpha = -1.0;

    NSRect panelFrame = [self appKitFrameForNoteRectCG:placed verticalOffset:5.0];
    HaloGlassNotePanel *panel = [[HaloGlassNotePanel alloc]
        initWithContentRect:panelFrame
                  styleMask:(NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel)
                    backing:NSBackingStoreBuffered
                      defer:NO];
    panel.title = @"__halo_note_overlay__";
    panel.sharingType = NSWindowSharingReadOnly;
    panel.opaque = NO;
    panel.backgroundColor = [NSColor clearColor];
    panel.hasShadow = YES;
    panel.ignoresMouseEvents = YES;
    panel.hidesOnDeactivate = NO;
    panel.releasedWhenClosed = NO;
    panel.level = NSScreenSaverWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
        | NSWindowCollectionBehaviorFullScreenAuxiliary
        | NSWindowCollectionBehaviorStationary
        | NSWindowCollectionBehaviorIgnoresCycle;
    panel.alphaValue = 0.0;

    NSRect localBounds = NSMakeRect(0, 0, panelFrame.size.width, panelFrame.size.height);

    // Transparent root container ensures the borderless window has ZERO white rectangular backing;
    // NSVisualEffectView uses native 9-slice maskImage for crisp rounded HUD blur + rounded shadow.
    NSView *rootView = [[NSView alloc] initWithFrame:localBounds];
    rootView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    rootView.wantsLayer = YES;
    rootView.layer.backgroundColor = NSColor.clearColor.CGColor;
    rootView.layer.opaque = NO;

    NSVisualEffectView *effectView = [[NSVisualEffectView alloc] initWithFrame:localBounds];
    effectView.material = NSVisualEffectMaterialHUDWindow;
    effectView.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    effectView.state = NSVisualEffectStateActive;
    effectView.maskImage = haloRoundedMaskImage(kGlassNoteCornerRadius);
    effectView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;

    HaloGlassNoteContentView *contentView = [[HaloGlassNoteContentView alloc] initWithFrame:localBounds];
    contentView.note = note;
    contentView.darkMix = self.curDarkMix;
    contentView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    __weak HaloCursorController *weakSelf = self;
    __weak HaloScreenNote *weakNote = note;
    contentView.onDismiss = ^{
        HaloCursorController *strongSelf = weakSelf;
        HaloScreenNote *strongNote = weakNote;
        if (!strongSelf || !strongNote) return;
        NSTimeInterval dismissNow = [NSDate timeIntervalSinceReferenceDate];
        strongNote.userDismissed = YES;
        strongNote.writingActive = NO;
        strongNote.autoAnimate = NO;
        strongNote.isHovered = NO;
        strongNote.isCloseHovered = NO;
        strongNote.fadeStartTime = dismissNow;
        strongNote.fadeDuration = 0.22;
        if (strongNote.notePanel) {
            strongNote.notePanel.ignoresMouseEvents = YES;
        }
        [strongSelf ensureAnimTimerRunning];
    };

    [rootView addSubview:effectView];
    [rootView addSubview:contentView];
    panel.contentView = rootView;

    note.notePanel = panel;
    note.effectView = effectView;
    note.contentView = contentView;
    [self syncBorderAndAppearanceForNote:note darkMix:self.curDarkMix];
    [panel orderFrontRegardless];
    [panel invalidateShadow];
    if (self.window.isVisible) {
        [self.window orderFrontRegardless];
    }
}

- (void)syncAllNoteBatchHoldAtTime:(NSTimeInterval)now holdSeconds:(NSTimeInterval)holdSec {
    NSTimeInterval safeHold = fmax(2.0, holdSec);
    NSTimeInterval prevFadeStart = 0.0;
    for (HaloScreenNote *note in self.circleView.screenNotes) {
        if (note.userDismissed) continue;
        if (!note.writingActive && note.fadeDuration <= kAnnotationFastFadeDuration + 0.05) continue;
        if (note.writingActive) continue;
        NSTimeInterval target = (prevFadeStart > 0.0)
            ? fmax(note.fadeStartTime, prevFadeStart + 0.40)
            : fmax(note.fadeStartTime, now + safeHold);
        note.holdSeconds = fmax(note.holdSeconds, safeHold);
        note.fadeStartTime = target;
        note.fadeDuration = kAnnotationFadeDuration;
        if (now < target) {
            note.currentAlpha = 1.0;
            note.fadeOffsetY = 0.0;
        }
        prevFadeStart = target;
    }
}

- (void)updateNoteHoverPauseAtTime:(NSTimeInterval)now dt:(NSTimeInterval)dt {
    if (self.circleView.screenNotes.count == 0) return;
    NSPoint mouseAppKit = [NSEvent mouseLocation];
    BOOL anyNoteHovered = NO;

    for (HaloScreenNote *note in self.circleView.screenNotes) {
        if (note.userDismissed || !note.notePanel) {
            note.isHovered = NO;
            note.isCloseHovered = NO;
            continue;
        }
        NSRect panelFrame = note.notePanel.frame;
        BOOL hovered = NSPointInRect(mouseAppKit, NSInsetRect(panelFrame, -4.0, -4.0));
        note.isHovered = hovered;
        BOOL closeHovered = NO;
        if (hovered && note.contentView) {
            NSPoint localPt = NSMakePoint(
                mouseAppKit.x - panelFrame.origin.x,
                panelFrame.size.height - (mouseAppKit.y - panelFrame.origin.y)
            );
            NSRect closeHit = NSInsetRect([note.contentView closeButtonRect], -5.0, -5.0);
            closeHovered = NSPointInRect(localPt, closeHit);
        }
        note.isCloseHovered = closeHovered;
        // Keep the entire card 100% click-through EXCEPT when hovering directly over the `×` button!
        BOOL shouldIgnoreMouse = !closeHovered;
        if (note.notePanel.ignoresMouseEvents != shouldIgnoreMouse) {
            note.notePanel.ignoresMouseEvents = shouldIgnoreMouse;
        }
        if (hovered) {
            anyNoteHovered = YES;
        }
    }

    // Hover-to-pause: while the cursor rests on ANY note card, pause fade-out across the entire
    // visible group and gently revive any card that had just started fading!
    if (anyNoteHovered) {
        NSTimeInterval graceResume = now + 3.0;
        CGFloat recoverK = 1.0 - exp(-dt * 12.0);
        for (HaloScreenNote *note in self.circleView.screenNotes) {
            if (note.userDismissed) continue;
            if (!note.writingActive && note.fadeDuration <= kAnnotationFastFadeDuration + 0.05) continue;
            if (note.fadeStartTime > 0.0) {
                note.fadeStartTime = fmax(note.fadeStartTime, graceResume);
            }
            if (note.currentAlpha < 0.999) {
                note.currentAlpha += (1.0 - note.currentAlpha) * recoverK;
                if (note.currentAlpha > 0.995) note.currentAlpha = 1.0;
            }
            if (fabs(note.fadeOffsetY) > 0.05) {
                note.fadeOffsetY *= (1.0 - recoverK);
                if (fabs(note.fadeOffsetY) <= 0.05) note.fadeOffsetY = 0.0;
            }
        }
    }
}

- (void)syncGlassNotePanelsAtTime:(NSTimeInterval)now dt:(NSTimeInterval)dt {
    if (self.circleView.screenNotes.count == 0) return;
    CGFloat hoverK = 1.0 - exp(-dt * 16.0);
    for (HaloScreenNote *note in self.circleView.screenNotes) {
        if (!note.notePanel || !note.contentView) continue;

        // Smooth 160ms entrance fade & subtle rise
        if (note.appearAlpha < 1.0) {
            NSTimeInterval elapsed = fmax(0.0, now - note.createdAt);
            CGFloat t = (CGFloat)fmin(1.0, elapsed / 0.16);
            note.appearAlpha = t * t * (3.0 - 2.0 * t);
        }

        // Smooth hover `×` reveal & direct close-button highlight
        CGFloat targetHover = (note.isHovered && !note.userDismissed) ? 1.0 : 0.0;
        if (fabs(targetHover - note.hoverAlpha) > 0.004) {
            note.hoverAlpha += (targetHover - note.hoverAlpha) * hoverK;
        } else {
            note.hoverAlpha = targetHover;
        }
        CGFloat targetClose = (note.isCloseHovered && !note.userDismissed) ? 1.0 : 0.0;
        if (fabs(targetClose - note.closeHoverAlpha) > 0.004) {
            note.closeHoverAlpha += (targetClose - note.closeHoverAlpha) * hoverK;
        } else {
            note.closeHoverAlpha = targetClose;
        }

        CGFloat totalAlpha = note.appearAlpha * (note.writingActive ? 1.0 : note.currentAlpha);
        if (fabs(note.notePanel.alphaValue - totalAlpha) > 0.002) {
            note.notePanel.alphaValue = totalAlpha;
        }

        CGFloat vertOffset = (1.0 - note.appearAlpha) * 5.0 + note.fadeOffsetY;
        NSRect desiredFrame = [self appKitFrameForNoteRectCG:note.placedScreenRectCG verticalOffset:vertOffset];
        if (!NSEqualRects(note.notePanel.frame, desiredFrame)) {
            [note.notePanel setFrame:desiredFrame display:NO];
        }

        [self syncBorderAndAppearanceForNote:note darkMix:self.curDarkMix];

        BOOL contentDirty =
            (note.lastRenderedVisibleLen != note.visibleLength)
            || (fabs(note.lastRenderedDarkMix - self.curDarkMix) > 0.004)
            || (fabs(note.lastRenderedHoverAlpha - note.hoverAlpha) > 0.004)
            || (fabs(note.lastRenderedCloseHoverAlpha - note.closeHoverAlpha) > 0.004);
        if (contentDirty) {
            note.contentView.darkMix = self.curDarkMix;
            note.lastRenderedVisibleLen = note.visibleLength;
            note.lastRenderedDarkMix = self.curDarkMix;
            note.lastRenderedHoverAlpha = note.hoverAlpha;
            note.lastRenderedCloseHoverAlpha = note.closeHoverAlpha;
            [note.contentView setNeedsDisplay:YES];
        }
    }
}

- (void)clearCircleOnly {
    self.circlePhase = HaloCirclePhaseNone;
    self.circleView.useLiveTrace = NO;
    [self.circleView clearAllLayers];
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

    BOOL hadAnnotationBeforeTick = [self.circleView hasAnyAnnotationContent];
    // Process hover-to-pause BEFORE advancing fade lifecycles so hovering immediately freezes fade-out!
    [self updateNoteHoverPauseAtTime:now dt:dt];
    BOOL lifecycleChanged = [self.circleView advanceCommittedLifecyclesAtTime:now];
    BOOL overlayHasTrail = [self.circleView pruneTrailAtTime:now];
    BOOL overlayActive = (self.circlePhase != HaloCirclePhaseNone)
        || [self.circleView hasAnyAnnotationContent]
        || (self.circleView.dragAlpha > 0.005)
        || self.isDragging
        || overlayHasTrail;

    if (!self.window.isVisible && !self.desiredVisible && !self.returningHome && !overlayActive) {
        self.curDarkMix = self.targetDarkMix;
        self.cursorView.darkMix = self.curDarkMix;
        self.circleView.darkMix = self.curDarkMix;
        if (self.circleWindow.isVisible) {
            self.circleView.lastPaintedDirtyRect = NSZeroRect;
            [self.circleView setNeedsDisplay:YES];
            [self.circleWindow orderOut:nil];
        }
        [self pauseAnimTimer];
        return;
    }

    BOOL needsRedraw = NO;
    BOOL needsCircleRedraw = overlayHasTrail || lifecycleChanged;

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

    if (self.desiredVisible) {
        [self syncFollowMouseImmediately];
    }

    // 1A. Hand-Drawn Strokes & Progressive On-Screen Writing State Machine (FIFO per-item fade)
    if (self.circlePhase == HaloCirclePhaseDraw) {
        // Handle auto-animated progressive text notes (fallback when Accessibility isn't granted)
        HaloScreenNote *activeAutoNote = nil;
        for (HaloScreenNote *n in self.circleView.screenNotes) {
            if (n.writingActive && n.autoAnimate) {
                activeAutoNote = n;
                break;
            }
        }
        if (activeAutoNote) {
            self.circleView.breathPhase = (CGFloat)(now * 3.0);
            self.circleView.strokeAlpha = 1.0;
            if (now - activeAutoNote.lastAutoStepTime >= 0.032) {
                activeAutoNote.lastAutoStepTime = now;
                if (activeAutoNote.visibleLength < activeAutoNote.fullText.length) {
                    NSRange seq = [activeAutoNote.fullText rangeOfComposedCharacterSequenceAtIndex:activeAutoNote.visibleLength];
                    activeAutoNote.visibleLength = NSMaxRange(seq);
                    needsCircleRedraw = YES;
                } else {
                    activeAutoNote.writingActive = NO;
                    activeAutoNote.autoAnimate = NO;
                    activeAutoNote.finishedAt = now;
                    activeAutoNote.holdSeconds = fmax(1.5, self.circleHoldSec);
                    activeAutoNote.fadeStartTime = [self.circleView nextFifoFadeStartForNow:now holdSeconds:activeAutoNote.holdSeconds];
                    activeAutoNote.fadeDuration = kAnnotationFadeDuration;
                    activeAutoNote.currentAlpha = 1.0;
                    activeAutoNote.fadeOffsetY = 0.0;
                    [self syncAllNoteBatchHoldAtTime:now holdSeconds:activeAutoNote.holdSeconds];
                    self.circlePhase = HaloCirclePhaseNone;
                    needsCircleRedraw = YES;
                }
            }
        } else if (self.circleView.useLiveTrace) {
            // Driven 1:1 by Rust's real-cursor 120Hz `annotate_point` / `annotate_text_step` stream;
            // keep a generous safety fallback in case a caller aborts without `*_finish`.
            self.circleView.breathPhase = (CGFloat)(now * 3.0);
            if (now - self.circlePhaseStart >= 12.0) {
                for (HaloScreenNote *n in self.circleView.screenNotes) {
                    if (n.writingActive) {
                        n.visibleLength = n.fullText.length;
                        n.writingActive = NO;
                        n.autoAnimate = NO;
                        n.finishedAt = now;
                        n.holdSeconds = fmax(1.5, self.circleHoldSec);
                        n.fadeStartTime = [self.circleView nextFifoFadeStartForNow:now holdSeconds:n.holdSeconds];
                        n.fadeDuration = kAnnotationFadeDuration;
                        n.currentAlpha = 1.0;
                        n.fadeOffsetY = 0.0;
                    }
                }
                if ([self.circleView hasLiveTrace]) {
                    [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
                }
                self.circleView.drawingLive = NO;
                self.circlePhase = HaloCirclePhaseNone;
                needsCircleRedraw = YES;
            }
        } else {
            NSTimeInterval elapsed = now - self.circlePhaseStart;
            CGFloat drawDur = 0.36;
            CGFloat lin = (CGFloat)fmin(1.0, fmax(0.0, elapsed / drawDur));
            CGFloat eased = easeInOutNatural(lin);

            self.circleView.drawProgress = eased;
            self.circleView.strokeAlpha = 1.0;
            self.circleView.breathPhase = (CGFloat)(now * 3.0);
            CGFloat hintFadeIn = (eased > 0.55) ? fmin(1.0, (eased - 0.55) / 0.45) : 0.0;
            self.circleView.hintAlpha = hintFadeIn * hintFadeIn * (3.0 - 2.0 * hintFadeIn);
            self.circleView.hintOffsetY = (1.0 - self.circleView.hintAlpha) * 4.0;
            needsCircleRedraw = YES;

            if (lin >= 1.0) {
                self.circleView.drawProgress = 1.0;
                self.circleView.hintAlpha = 1.0;
                self.circleView.hintOffsetY = 0.0;
                [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
                self.circlePhase = HaloCirclePhaseNone;
            }
        }
    }

    // Sync native NSVisualEffectView glass note panels (hover `×`, fade, entrance, theme polarity)
    [self syncGlassNotePanelsAtTime:now dt:dt];

    // Subtle 30Hz breathing pulse while committed strokes remain on screen
    if (self.circleView.committedStrokes.count > 0) {
        if (lifecycleChanged || (now - self.lastCircleBreathRedrawTime >= 0.033)) {
            self.lastCircleBreathRedrawTime = now;
            self.circleView.breathPhase = (CGFloat)(now * 2.8);
            needsCircleRedraw = YES;
        }
    } else if (hadAnnotationBeforeTick && ![self.circleView hasAnyAnnotationContent] && self.circlePhase == HaloCirclePhaseNone) {
        // The last annotation just finished fading out cleanly!
        self.circleView.strokeAlpha = 0.0;
        self.circleView.hintAlpha = 0.0;
        self.circleView.hintOffsetY = 0.0;
        needsCircleRedraw = YES;
        if (self.desiredVisible && !self.returningHome && self.detachedForTask
            && self.lastActiveCommandTime <= self.circleCommandTime + 0.05) {
            [self startReturnHomeAt:now fast:NO];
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
        BOOL hasAnimatedEllipsis = !self.cursorView.typingActive
            && !self.cursorView.hotkeyActive
            && ![self.cursorView hasActiveScrollAt:now]
            && (self.cursorView.visualMode == HaloVisualModeSpinner
                || self.cursorView.visualMode == HaloVisualModeWaveform
                || [self.cursorView.statusLabel hasSuffix:@"…"]
                || [self.cursorView.statusLabel hasSuffix:@"..."]
                || [self.cursorView.statusLabel hasSuffix:@"中"]);
        if (self.cursorView.typingActive || hasAnimatedEllipsis) {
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
    NSString *styleStr = [dict[@"style"] isKindOfClass:[NSString class]] ? dict[@"style"] : nil;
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

    if ([cmd isEqualToString:@"refresh_circle_hold"]) {
        if ([self.circleView hasAnyAnnotationContent]) {
            NSTimeInterval hold = holdNum ? fmax(1.2, holdNum.doubleValue) : 4.8;
            [self.circleView refreshHoldForExistingLayersAtTime:now minHoldSeconds:hold];
            [self invalidateCircleOverlayDirtyRect];
            [self ensureAnimTimerRunning];
        }
        return;
    }

    if ([cmd isEqualToString:@"annotate_start"] && nx && ny) {
        self.circleCommandTime = now;
        CGPoint center = CGPointMake(nx.doubleValue, ny.doubleValue);
        CGFloat rx = nw ? fmax(24.0, fmin(440.0, nw.doubleValue * 0.5 + 14.0)) : 46.0;
        CGFloat ry = nh ? fmax(20.0, fmin(300.0, nh.doubleValue * 0.5 + 12.0)) : 28.0;
        NSNumber *keepNum = [dict[@"keepExisting"] isKindOfClass:[NSNumber class]] ? dict[@"keepExisting"] : nil;
        NSNumber *hlNum = [dict[@"isHighlighter"] isKindOfClass:[NSNumber class]] ? dict[@"isHighlighter"] : nil;
        NSString *colorStr = [dict[@"color"] isKindOfClass:[NSString class]] ? dict[@"color"] : nil;
        BOOL keepExisting = keepNum ? keepNum.boolValue : NO;

        [self positionCircleOverlayForCGPoint:center];
        [self ensureOverlayVisibleAtCGPoint:center];
        CGPoint localCenter = CGPointMake(
            center.x - self.circleView.screenOriginCG.x,
            center.y - self.circleView.screenOriginCG.y
        );
        HaloAnnotationStyle resolvedStyle = haloResolveAnnotationStyle(
            styleStr,
            localCenter,
            rx,
            ry,
            self.circleView.bounds.size,
            @"circle"
        );

        if (keepExisting) {
            if ([self.circleView hasLiveTrace] || (!self.circleView.useLiveTrace && self.circleView.drawProgress > 0.01)) {
                [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
            }
        } else {
            [self.circleView beginFastFadeExistingLayersAtTime:now];
        }

        CGFloat inkR = 1.0, inkG = 0.38, inkB = 0.20;
        haloResolveInkColor(colorStr, self.curDarkMix, &inkR, &inkG, &inkB);
        self.circleView.activeInkR = inkR;
        self.circleView.activeInkG = inkG;
        self.circleView.activeInkB = inkB;
        self.circleView.activeIsHighlighter = hlNum ? hlNum.boolValue : ([styleStr isEqualToString:@"highlight"]);
        self.circleView.drawingLive = YES;

        self.circleCenter = center;
        self.circleRx = rx;
        self.circleRy = ry;
        self.circleHoldSec = holdNum ? fmax(1.2, holdNum.doubleValue) : 6.0;
        self.circlePhase = HaloCirclePhaseDraw;
        self.circlePhaseStart = now;
        self.circleView.useLiveTrace = YES;
        [self.circleView resetLiveTrace];
        self.circleView.centerCG = center;
        self.circleView.rx = rx;
        self.circleView.ry = ry;
        self.circleView.annotationStyle = resolvedStyle;
        self.circleView.strokeSeed = fmod(center.x * 0.037 + center.y * 0.053 + now, 6.28318);
        self.circleView.drawProgress = 0.01;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.hintAlpha = 0.0;
        self.circleView.hintOffsetY = 4.0;
        self.circleView.hintLabel = label ?: @"";
        self.circleView.lastPaintedDirtyRect = NSZeroRect;
        [self.circleView setNeedsDisplay:YES];
        [self.circleWindow orderFrontRegardless];
        [self ensureAnimTimerRunning];
        return;
    }

    if ([cmd isEqualToString:@"annotate_point"] && nx && ny) {
        if (self.circlePhase != HaloCirclePhaseDraw || !self.circleView.useLiveTrace) {
            return;
        }
        CGPoint pt = CGPointMake(nx.doubleValue, ny.doubleValue);
        NSNumber *newStrokeNum = [dict[@"newStroke"] isKindOfClass:[NSNumber class]] ? dict[@"newStroke"] : nil;
        NSNumber *progNum = [dict[@"progress"] isKindOfClass:[NSNumber class]] ? dict[@"progress"] : nil;
        BOOL isNewStroke = newStrokeNum ? newStrokeNum.boolValue : NO;
        [self.circleView appendLiveTracePointCG:pt moveTo:isNewStroke];
        CGFloat prog = progNum ? fmax(0.02, fmin(1.0, progNum.doubleValue)) : 0.5;
        self.circleView.drawProgress = prog;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.breathPhase = (CGFloat)(now * 3.0);
        CGFloat hintFadeIn = (prog > 0.62) ? fmin(1.0, (prog - 0.62) / 0.38) : 0.0;
        self.circleView.hintAlpha = hintFadeIn * hintFadeIn * (3.0 - 2.0 * hintFadeIn);
        self.circleView.hintOffsetY = (1.0 - self.circleView.hintAlpha) * 4.0;
        self.curX = pt.x;
        self.curY = pt.y;
        self.targetX = pt.x;
        self.targetY = pt.y;
        if (self.desiredVisible) {
            [self updateWindowFrame];
        }
        [self invalidateCircleOverlayDirtyRect];
        return;
    }

    if ([cmd isEqualToString:@"annotate_finish"]) {
        if (self.circlePhase == HaloCirclePhaseDraw && self.circleView.useLiveTrace) {
            if (holdNum) {
                self.circleHoldSec = fmax(1.2, holdNum.doubleValue);
            }
            if (label != nil) {
                self.circleView.hintLabel = label;
            }
            self.circleView.drawProgress = 1.0;
            self.circleView.strokeAlpha = 1.0;
            self.circleView.hintAlpha = 1.0;
            self.circleView.hintOffsetY = 0.0;
            [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
            self.circlePhase = HaloCirclePhaseNone;
            self.lastGlideStepTime = 0.0;
            [self invalidateCircleOverlayDirtyRect];
            [self ensureAnimTimerRunning];
        }
        return;
    }

    if ([cmd isEqualToString:@"annotate_text_start"] && nx && ny) {
        NSString *textStr = [dict[@"text"] isKindOfClass:[NSString class]] ? dict[@"text"] : @"";
        if (textStr.length == 0) return;
        self.circleCommandTime = now;
        CGPoint anchor = CGPointMake(nx.doubleValue, ny.doubleValue);
        NSNumber *keepNum = [dict[@"keepExisting"] isKindOfClass:[NSNumber class]] ? dict[@"keepExisting"] : nil;
        NSNumber *autoNum = [dict[@"autoAnimate"] isKindOfClass:[NSNumber class]] ? dict[@"autoAnimate"] : nil;
        NSNumber *fontSizeNum = [dict[@"fontSize"] isKindOfClass:[NSNumber class]] ? dict[@"fontSize"] : nil;
        NSString *colorStr = [dict[@"color"] isKindOfClass:[NSString class]] ? dict[@"color"] : nil;
        BOOL keepExisting = keepNum ? keepNum.boolValue : NO;
        BOOL autoAnimate = autoNum ? autoNum.boolValue : NO;

        [self positionCircleOverlayForCGPoint:anchor];
        [self ensureOverlayVisibleAtCGPoint:anchor];

        self.circleHoldSec = holdNum ? fmax(2.0, holdNum.doubleValue) : 10.0;

        if (keepExisting) {
            if ([self.circleView hasLiveTrace] || (!self.circleView.useLiveTrace && self.circleView.drawProgress > 0.01)) {
                [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
            }
            [self.circleView refreshHoldForExistingLayersAtTime:now minHoldSeconds:self.circleHoldSec];
        } else {
            [self.circleView beginFastFadeExistingLayersAtTime:now];
        }

        // Mark any prior writing notes finished with their own FIFO fadeStartTime
        for (HaloScreenNote *existing in self.circleView.screenNotes) {
            if (existing.writingActive) {
                existing.visibleLength = existing.fullText.length;
                existing.writingActive = NO;
                existing.autoAnimate = NO;
                existing.finishedAt = now;
                existing.holdSeconds = fmax(2.0, self.circleHoldSec);
                existing.fadeStartTime = [self.circleView nextFifoFadeStartForNow:now holdSeconds:existing.holdSeconds];
                existing.fadeDuration = kAnnotationFadeDuration;
                existing.currentAlpha = 1.0;
                existing.fadeOffsetY = 0.0;
            }
        }

        CGFloat inkR = 1.0, inkG = 0.38, inkB = 0.20;
        haloResolveInkColor(colorStr, self.curDarkMix, &inkR, &inkG, &inkB);

        HaloScreenNote *note = [[HaloScreenNote alloc] init];
        note.anchorCG = anchor;
        note.fullText = textStr;
        note.visibleLength = 0;
        note.maxWidth = nw ? fmax(180.0, fmin(680.0, nw.doubleValue)) : 380.0;
        note.fontSize = fontSizeNum ? fmax(13.0, fmin(34.0, fontSizeNum.doubleValue)) : 17.0;
        note.inkR = inkR;
        note.inkG = inkG;
        note.inkB = inkB;
        note.writingActive = YES;
        note.autoAnimate = autoAnimate;
        note.lastAutoStepTime = now;
        note.penPosCG = anchor;
        note.currentAlpha = 1.0;
        note.fadeOffsetY = 0.0;
        note.fadeDuration = kAnnotationFadeDuration;
        if (!self.circleView.screenNotes) {
            self.circleView.screenNotes = [NSMutableArray array];
        }
        if (self.circleView.screenNotes.count >= MAX_SCREEN_NOTES) {
            HaloScreenNote *oldest = self.circleView.screenNotes.firstObject;
            [oldest teardownPanel];
            [self.circleView.screenNotes removeObjectAtIndex:0];
        }
        [self.circleView.screenNotes addObject:note];
        [self createAndPlaceGlassPanelForNote:note atTime:now];
        if (keepExisting) {
            [self syncAllNoteBatchHoldAtTime:now holdSeconds:self.circleHoldSec];
        }

        self.circlePhase = HaloCirclePhaseDraw;
        self.circlePhaseStart = now;
        self.circleView.useLiveTrace = !autoAnimate;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.breathPhase = (CGFloat)(now * 3.0);
        self.circleView.lastPaintedDirtyRect = NSZeroRect;
        [self.circleView setNeedsDisplay:YES];
        [self syncGlassNotePanelsAtTime:now dt:0.016];
        [self ensureAnimTimerRunning];
        return;
    }

    if ([cmd isEqualToString:@"annotate_text_step"]) {
        HaloScreenNote *note = self.circleView.screenNotes.lastObject;
        if (!note) return;
        NSNumber *visNum = [dict[@"visibleChars"] isKindOfClass:[NSNumber class]] ? dict[@"visibleChars"] : nil;
        if (visNum) {
            NSUInteger targetLen = (NSUInteger)MAX(0, visNum.integerValue);
            if (targetLen > note.fullText.length) {
                targetLen = note.fullText.length;
            } else if (targetLen > 0 && targetLen < note.fullText.length) {
                NSRange seq = [note.fullText rangeOfComposedCharacterSequenceAtIndex:targetLen - 1];
                targetLen = NSMaxRange(seq);
            }
            note.visibleLength = targetLen;
        }
        if (nx && ny) {
            CGPoint pt = CGPointMake(nx.doubleValue, ny.doubleValue);
            note.penPosCG = pt;
            self.curX = pt.x;
            self.curY = pt.y;
            self.targetX = pt.x;
            self.targetY = pt.y;
            if (self.desiredVisible) {
                [self updateWindowFrame];
            }
        }
        self.circleView.strokeAlpha = 1.0;
        self.circleView.breathPhase = (CGFloat)(now * 3.0);
        [self syncGlassNotePanelsAtTime:now dt:0.016];
        return;
    }

    if ([cmd isEqualToString:@"annotate_text_finish"]) {
        if (holdNum) {
            self.circleHoldSec = fmax(2.0, holdNum.doubleValue);
        }
        HaloScreenNote *note = self.circleView.screenNotes.lastObject;
        if (note) {
            note.visibleLength = note.fullText.length;
            note.writingActive = NO;
            note.autoAnimate = NO;
            note.finishedAt = now;
            note.holdSeconds = fmax(2.0, self.circleHoldSec);
            note.fadeStartTime = [self.circleView nextFifoFadeStartForNow:now holdSeconds:note.holdSeconds];
            note.fadeDuration = kAnnotationFadeDuration;
            note.currentAlpha = 1.0;
            note.fadeOffsetY = 0.0;
        }
        [self syncAllNoteBatchHoldAtTime:now holdSeconds:self.circleHoldSec];
        self.circlePhase = HaloCirclePhaseNone;
        self.lastGlideStepTime = 0.0;
        self.circleView.strokeAlpha = 1.0;
        [self syncGlassNotePanelsAtTime:now dt:0.016];
        [self ensureAnimTimerRunning];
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
        // Always dissolve-hide the status HUD window cleanly; hand-drawn annotations live on
        // the independent `circleWindow` and finish their own hold/fade undisturbed.
        [self startDissolveHideAt:now saveResume:YES];
        if (self.window.isVisible || self.curAlpha > 0.001) {
            [self ensureAnimTimerRunning];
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

    // Do not let background status/mode pings disrupt an active spatial gesture's pointer shape,
    // BUT ALWAYS apply explicit semantic status labels & badges so the cursor copy never gets stuck
    // on a stale action string (e.g. "写字中") after moving on to another phase!
    BOOL hardGestureActive = (self.circlePhase == HaloCirclePhaseSwoop || self.circlePhase == HaloCirclePhaseDraw)
        || self.isDragging
        || ((now - self.lastGlideStepTime) < 0.18);
    if (hardGestureActive && ([cmd isEqualToString:@"status"] || [cmd isEqualToString:@"mode"])) {
        BOOL changed = NO;
        if (lvl) {
            self.targetAudioLevel = fmax(0.0, fmin(1.0, lvl.doubleValue));
        }
        if (badgeStr != nil && ![badgeStr isEqualToString:(self.cursorView.statusBadge ?: @"")]) {
            self.cursorView.statusBadge = badgeStr;
            changed = YES;
        }
        if (label != nil && ![label isEqualToString:(self.cursorView.statusLabel ?: @"")]) {
            self.cursorView.statusLabel = label;
            self.cursorView.typingActive = NO;
            self.cursorView.hotkeyActive = NO;
            changed = YES;
        }
        if (modeStr != nil && !self.isDragging) {
            [self applyVisualModeString:modeStr];
            changed = YES;
        }
        if (changed) {
            [self.cursorView setNeedsDisplay:YES];
            [self ensureAnimTimerRunning];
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

    // Real macOS system cursor mode: companion HUD ALWAYS tracks the real macOS pointer 1:1
    // (zero simulated pointer arrow, zero detached fake-cursor jumps).
    self.detachedForTask = NO;
    self.followMouse = YES;
    self.bezierActive = NO;
    self.returningHome = NO;
    self.mirrorSystemCursor = NO;
    self.cursorView.mirrorSystemCursor = NO;
    self.cursorView.followingRealCursor = YES;

    BOOL isCircleGuide = ([cmd isEqualToString:@"circle"] || [cmd isEqualToString:@"point"]) && nx && ny;

    if (isCircleGuide) {
        self.circleCommandTime = now;
        CGPoint center = CGPointMake(nx.doubleValue, ny.doubleValue);
        CGFloat rx = nw ? fmax(24.0, fmin(440.0, nw.doubleValue * 0.5 + 14.0)) : 46.0;
        CGFloat ry = nh ? fmax(20.0, fmin(300.0, nh.doubleValue * 0.5 + 12.0)) : 28.0;

        [self positionCircleOverlayForCGPoint:center];
        [self ensureOverlayVisibleAtCGPoint:center];
        CGPoint localCenter = CGPointMake(
            center.x - self.circleView.screenOriginCG.x,
            center.y - self.circleView.screenOriginCG.y
        );
        HaloAnnotationStyle resolvedStyle = haloResolveAnnotationStyle(
            styleStr,
            localCenter,
            rx,
            ry,
            self.circleView.bounds.size,
            cmd
        );

        // Preserve any prior in-progress guide stroke in the FIFO queue so multiple labels coexist cleanly
        if ([self.circleView hasLiveTrace] || (!self.circleView.useLiveTrace && self.circleView.drawProgress > 0.01)) {
            [self.circleView commitCurrentLiveTraceAtTime:now holdSeconds:self.circleHoldSec];
        }

        // Sync target geometry & style directly onto circleView (fixing top-left offset & zero-radius invisible stroke)
        self.circleCenter = center;
        self.circleRx = rx;
        self.circleRy = ry;
        self.circleHoldSec = holdNum ? fmax(1.2, holdNum.doubleValue) : 3.2;
        self.circlePhase = HaloCirclePhaseDraw;
        self.circlePhaseStart = now;
        self.circleView.useLiveTrace = NO;
        [self.circleView resetLiveTrace];
        self.circleView.centerCG = center;
        self.circleView.rx = rx;
        self.circleView.ry = ry;
        self.circleView.annotationStyle = resolvedStyle;
        self.circleView.strokeSeed = fmod(center.x * 0.037 + center.y * 0.053 + now, 6.28318);
        self.circleView.drawProgress = 0.02;
        self.circleView.strokeAlpha = 1.0;
        self.circleView.hintAlpha = 0.0;
        self.circleView.hintOffsetY = 4.0;
        self.circleView.hintLabel = label ?: @"";
        self.circleView.lastPaintedDirtyRect = NSZeroRect;
        [self.circleView setNeedsDisplay:YES];
        [self.circleWindow orderFrontRegardless];
        CGPoint mouseCg = [self currentMouseInCGCoords];
        self.curX = mouseCg.x;
        self.curY = mouseCg.y;
        self.targetX = mouseCg.x;
        self.targetY = mouseCg.y;
        self.initializedPos = YES;
        [self updateWindowFrame];
    } else {
        CGPoint anchorPt = (nx && ny)
            ? CGPointMake(nx.doubleValue, ny.doubleValue)
            : [self currentMouseInCGCoords];
        self.curX = anchorPt.x;
        self.curY = anchorPt.y;
        self.targetX = anchorPt.x;
        self.targetY = anchorPt.y;
        self.velX = 0.0;
        self.velY = 0.0;
        self.initializedPos = YES;
        self.pendingArrivalShape = nil;
        self.pendingArrivalAction = nil;
        self.cursorView.tiltAngleDeg = 0.0;
        self.cursorView.flightScale = 1.0;
        [self updateWindowFrame];

        if ([cmd isEqualToString:@"glide_step"]) {
            self.lastGlideStepTime = (mirrorNum != nil && !mirrorNum.boolValue) ? 0.0 : now;
            [self.cursorView setNeedsDisplay:YES];
        } else if ([cmd isEqualToString:@"drag_move"]) {
            if (self.isDragging) {
                self.circleView.dragEndCG = anchorPt;
                [self invalidateCircleOverlayDirtyRect];
            }
            [self.cursorView setNeedsDisplay:YES];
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
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        BOOL bootDark = haloIsSystemDarkMode();
        [app setAppearance:[NSAppearance appearanceNamed:(bootDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua)]];

        HaloCursorController *controller = [[HaloCursorController alloc] init];
        NSMutableArray<NSDictionary *> *pendingBatch = [NSMutableArray arrayWithCapacity:16];
        __block BOOL flushScheduled = NO;
        NSLock *batchLock = [[NSLock alloc] init];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
            char *lineBuf = NULL;
            size_t lineCap = 0;
            ssize_t lineLen = 0;
            while ((lineLen = getline(&lineBuf, &lineCap, stdin)) > 0) {
                NSData *data = [NSData dataWithBytes:lineBuf length:(NSUInteger)lineLen];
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
            free(lineBuf);
            dispatch_async(dispatch_get_main_queue(), ^{
                [NSApp terminate:nil];
            });
        });

        [app run];
    }
    return 0;
}
