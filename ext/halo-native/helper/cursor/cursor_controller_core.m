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

@end
