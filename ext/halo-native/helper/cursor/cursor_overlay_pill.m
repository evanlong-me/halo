#import "cursor_common.h"

@implementation HaloCircleOverlayView (PillAndHelpers)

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

@end
