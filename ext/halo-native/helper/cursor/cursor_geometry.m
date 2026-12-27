#import "cursor_common.h"

BOOL haloIsSystemDarkMode(void) {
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


NSString *haloDetectActiveImeTag(void) {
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
CGPoint haloHandDrawnPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat t, CGFloat seed) {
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

HaloAnnotationStyle haloResolveAnnotationStyle(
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

HaloArrowGeom haloComputeArrowGeom(CGPoint center, CGFloat rx, CGFloat ry, CGSize viewSize, CGFloat seed) {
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

CGPoint haloQuadBezier(CGPoint p0, CGPoint p1, CGPoint p2, CGFloat t) {
    CGFloat u = 1.0 - t;
    return CGPointMake(
        u * u * p0.x + 2.0 * u * t * p1.x + t * t * p2.x,
        u * u * p0.y + 2.0 * u * t * p1.y + t * t * p2.y
    );
}

// Hand-drawn rounded box point for u in [0, 1] tracing top -> right -> bottom -> left with organic wobble
CGPoint haloHandDrawnBoxPoint(CGPoint center, CGFloat rx, CGFloat ry, CGFloat u, CGFloat seed) {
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

void haloResolveInkColor(NSString *colorStr, CGFloat darkMix, CGFloat *outR, CGFloat *outG, CGFloat *outB) {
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


@implementation HaloCommittedStroke
@end

@class HaloScreenNote;



