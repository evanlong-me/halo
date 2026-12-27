#import "cursor_common.h"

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

@end
