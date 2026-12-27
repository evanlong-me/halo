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

    if ([self handleAnnotationCommand:cmd dict:dict nx:nx ny:ny nw:nw nh:nh label:label styleStr:styleStr holdNum:holdNum now:now]) {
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

