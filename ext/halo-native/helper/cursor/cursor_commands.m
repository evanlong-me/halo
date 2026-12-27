#import "cursor_common.h"

@implementation HaloCursorController (Commands)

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
