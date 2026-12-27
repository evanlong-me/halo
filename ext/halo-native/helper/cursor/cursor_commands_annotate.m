#import "cursor_common.h"

@implementation HaloCursorController (CommandsAnnotate)

- (BOOL)handleAnnotationCommand:(NSString *)cmd
                           dict:(NSDictionary *)dict
                             nx:(NSNumber *)nx
                             ny:(NSNumber *)ny
                             nw:(NSNumber *)nw
                             nh:(NSNumber *)nh
                          label:(NSString *)label
                       styleStr:(NSString *)styleStr
                        holdNum:(NSNumber *)holdNum
                            now:(NSTimeInterval)now {
    if ([cmd isEqualToString:@"clear_circle"]) {
        [self clearCircleOverlay];
        return YES;
    }

    if ([cmd isEqualToString:@"refresh_circle_hold"]) {
        if ([self.circleView hasAnyAnnotationContent]) {
            NSTimeInterval hold = holdNum ? fmax(1.2, holdNum.doubleValue) : 4.8;
            [self.circleView refreshHoldForExistingLayersAtTime:now minHoldSeconds:hold];
            [self invalidateCircleOverlayDirtyRect];
            [self ensureAnimTimerRunning];
        }
        return YES;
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
        return YES;
    }

    if ([cmd isEqualToString:@"annotate_point"] && nx && ny) {
        if (self.circlePhase != HaloCirclePhaseDraw || !self.circleView.useLiveTrace) {
            return YES;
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
        return YES;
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
        return YES;
    }

    if ([cmd isEqualToString:@"annotate_text_start"] && nx && ny) {
        NSString *textStr = [dict[@"text"] isKindOfClass:[NSString class]] ? dict[@"text"] : @"";
        if (textStr.length == 0) return YES;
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
        return YES;
    }

    if ([cmd isEqualToString:@"annotate_text_step"]) {
        HaloScreenNote *note = self.circleView.screenNotes.lastObject;
        if (!note) return YES;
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
        return YES;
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
        return YES;
    }

    return NO;
}

@end
