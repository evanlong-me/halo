#import "cursor_common.h"

@implementation HaloCircleOverlayView (Drawing)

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
