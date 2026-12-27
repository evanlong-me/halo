#import "cursor_common.h"

@implementation HaloCursorController (Notes)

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

@end
