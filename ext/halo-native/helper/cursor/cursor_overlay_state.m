#import "cursor_common.h"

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

@end
