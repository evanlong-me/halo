#import "cursor_common.h"

@implementation HaloCursorView

- (instancetype)initWithFrame:(NSRect)frameRect {
    self = [super initWithFrame:frameRect];
    if (self) {
        for (int i = 0; i < MAX_RIPPLES; i++) {
            _ripples[i].active = NO;
            _ripples[i].startTime = 0.0;
            _ripples[i].style = HaloRippleStyleLeft;
        }
        _visualMode = HaloVisualModePointer;
        _audioLevel = 0.0;
        _popScale = 0.25;
        _popOffsetY = 8.0;
        _clickScale = 1.0;
        _flightScale = 1.0;
        _tiltAngleDeg = 0.0;
        _useAbsoluteAngle = NO;
        _labelAlpha = 0.0;
        _darkMix = haloIsSystemDarkMode() ? 1.0 : 0.0;
        _statusLabel = @"";
        _statusBadge = @"";
        _followingRealCursor = NO;
        _isDragging = NO;
        _scrollStartTime = 0.0;
        _scrollDuration = kScrollEffectDuration;
        _scrollDx = 0.0;
        _scrollDy = 0.0;
        _typingActive = NO;
        _typingPulseTime = 0.0;
        _imeLabel = @"";
        _cursorShape = @"arrow";
        _mirrorSystemCursor = NO;
        _mirroredCursorImage = nil;
        _mirroredCursorHotSpot = NSZeroPoint;
        _hotkeyActive = NO;
    }
    return self;
}

- (BOOL)isFlipped {
    return YES;
}

- (void)triggerRippleAt:(NSTimeInterval)now style:(HaloRippleStyle)style {
    int slot = 0;
    NSTimeInterval oldest = 1e18;
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) {
            slot = i;
            break;
        }
        if (_ripples[i].startTime < oldest) {
            oldest = _ripples[i].startTime;
            slot = i;
        }
    }
    _ripples[slot].active = YES;
    _ripples[slot].startTime = now;
    _ripples[slot].style = style;
}

- (BOOL)hasActiveRipplesAt:(NSTimeInterval)now {
    BOOL any = NO;
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (_ripples[i].active) {
            if (now - _ripples[i].startTime >= kRippleDuration) {
                _ripples[i].active = NO;
            } else {
                any = YES;
            }
        }
    }
    return any;
}

- (BOOL)hasActiveScrollAt:(NSTimeInterval)now {
    if (self.scrollStartTime <= 0.0) return NO;
    NSTimeInterval dur = fmax(0.28, self.scrollDuration);
    if (now - self.scrollStartTime >= dur) {
        self.scrollStartTime = 0.0;
        return NO;
    }
    return YES;
}


- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] set];
    NSRectFill(dirtyRect);

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];

    CGFloat dm = fmax(0.0, fmin(1.0, self.darkMix));
    CGFloat inkR = lerpF(0.07, 0.97, dm);
    CGFloat inkG = lerpF(0.07, 0.97, dm);
    CGFloat inkB = lerpF(0.09, 0.98, dm);

    // 1. Expanding concentric tactile click / right-click / detach / drop ripples
    for (int i = 0; i < MAX_RIPPLES; i++) {
        if (!_ripples[i].active) continue;
        NSTimeInterval elapsed = now - _ripples[i].startTime;
        if (elapsed < 0.0 || elapsed >= kRippleDuration) continue;

        CGFloat t = (CGFloat)(elapsed / kRippleDuration);
        CGFloat ease = 1.0 - pow(1.0 - t, 3.0);
        CGFloat fade = pow(1.0 - t, 1.40);

        HaloRippleStyle style = _ripples[i].style;
        CGFloat rr = inkR, rg = inkG, rb = inkB;
        CGFloat fillOp = 0.22;
        CGFloat ringOp = 0.88;
        CGFloat maxR = 29.0;

        if (style == HaloRippleStyleRight || style == HaloRippleStyleDrop) {
            rr = 1.0; rg = 0.40; rb = 0.22;
            fillOp = 0.24;
            ringOp = 0.92;
            maxR = (style == HaloRippleStyleRight) ? 31.0 : 25.0;
        } else if (style == HaloRippleStyleDetach) {
            fillOp = 0.14;
            ringOp = 0.62;
            maxR = 22.0;
        }

        CGFloat fillRadius = 3.0 + 13.0 * ease;
        CGRect fillRect = CGRectMake(kHotspotX - fillRadius, kHotspotY - fillRadius, fillRadius * 2.0, fillRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, rr, rg, rb, fillOp * fade);
        CGContextFillEllipseInRect(ctx, fillRect);
        CGContextRestoreGState(ctx);

        CGFloat ringRadius = 4.5 + maxR * ease;
        CGRect ringRect = CGRectMake(kHotspotX - ringRadius, kHotspotY - ringRadius, ringRadius * 2.0, ringRadius * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBStrokeColor(ctx, rr, rg, rb, ringOp * fade);
        CGContextSetLineWidth(ctx, 2.0 - 1.2 * ease);
        CGContextStrokeEllipseInRect(ctx, ringRect);
        CGContextRestoreGState(ctx);

        // Subtle crisp inner echo ring for tactile depth on clicks
        if (style == HaloRippleStyleLeft || style == HaloRippleStyleRight) {
            CGFloat t2 = fmax(0.0, fmin(1.0, (t - 0.10) / 0.90));
            if (t2 > 0.01) {
                CGFloat ease2 = 1.0 - pow(1.0 - t2, 2.5);
                CGFloat fade2 = pow(1.0 - t2, 1.5);
                CGFloat echoR = 3.0 + 17.0 * ease2;
                CGRect echoRect = CGRectMake(kHotspotX - echoR, kHotspotY - echoR, echoR * 2.0, echoR * 2.0);
                CGContextSaveGState(ctx);
                CGContextSetRGBStrokeColor(ctx, rr, rg, rb, 0.45 * fade2);
                CGContextSetLineWidth(ctx, 1.25 - 0.65 * ease2);
                CGContextStrokeEllipseInRect(ctx, echoRect);
                CGContextRestoreGState(ctx);
            }
        }
    }

    // Companion HUD strictly augments macOS's native real system cursor (ZERO simulated pointer
    // and ZERO virtual scroll-wheel overlay — native OS scroll speaks for itself!).
    CGPoint hotspot = CGPointMake(kHotspotX, kHotspotY + self.popOffsetY);

    if (self.isDragging) {
        CGFloat gr = 3.8;
        CGRect grabRect = CGRectMake(hotspot.x - gr, hotspot.y - gr, gr * 2.0, gr * 2.0);
        CGContextSaveGState(ctx);
        CGContextSetRGBFillColor(ctx, 1.0, 0.40, 0.22, 0.85);
        CGContextFillEllipseInRect(ctx, grabRect);
        CGContextRestoreGState(ctx);
    }

    CGFloat anchorY = hotspot.y + 10.0;
    CGFloat textOffsetX = 20.0;

    // Minimalist status copy: no leading waveform bars, pulsing dots, or loading spinners.
    // In-progress states are indicated strictly by the animated three-dot ellipsis after the text.

    // 3. Strictly single-line compact status label + optional concurrency badge (+N)
    if (self.statusLabel.length > 0 && self.labelAlpha > 0.01) {
        static NSFont *sCachedFont = nil;
        static NSFont *sCachedKeycapFont = nil;
        static NSFont *sCachedBadgeFont = nil;
        static NSParagraphStyle *sSingleLineStyle = nil;
        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{
            sCachedFont = [NSFont fontWithName:@"Maple Mono NF CN" size:12.0];
            if (!sCachedFont) {
                sCachedFont = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
            }
            // Native macOS system UI font (SF Pro) for crisp modifier/key glyphs (⌘ ⇧ ⌥ ⌃ ⎋ ↵)
            sCachedKeycapFont = [NSFont systemFontOfSize:12.0 weight:NSFontWeightMedium];
            sCachedBadgeFont = [NSFont monospacedDigitSystemFontOfSize:10.0 weight:NSFontWeightSemibold];
            NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
            ps.lineBreakMode = NSLineBreakByTruncatingTail;
            ps.allowsDefaultTighteningForTruncation = YES;
            sSingleLineStyle = [ps copy];
        });
        NSFont *font = sCachedFont;

        BOOL isHotkeyBadge = self.hotkeyActive;
        BOOL allowEllipsis = !self.typingActive && !isHotkeyBadge;
        BOOL hasEllipsis = allowEllipsis
            && (self.visualMode == HaloVisualModeSpinner || self.visualMode == HaloVisualModeWaveform);
        NSString *baseText = [[self.statusLabel stringByReplacingOccurrencesOfString:@"\r" withString:@" "]
                              stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
        if (!self.typingActive && !isHotkeyBadge) {
            if ([baseText hasSuffix:@"…"]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 1];
            } else if ([baseText hasSuffix:@"..."]) {
                if (allowEllipsis) hasEllipsis = YES;
                baseText = [baseText substringToIndex:baseText.length - 3];
            } else if ([baseText hasSuffix:@"中"]) {
                if (allowEllipsis) hasEllipsis = YES;
            }
        }

        CGFloat la = self.labelAlpha;
        CGFloat textSlideX = self.followingRealCursor ? 0.0 : (1.0 - fmin(1.0, self.popScale)) * -6.0;
        CGFloat textX = kHotspotX + textOffsetX + textSlideX;

        // Measure compact IME tag (during typing) + concurrency badge ("+2", etc.) up front
        NSString *imeTagText = (self.typingActive && self.imeLabel.length > 0) ? self.imeLabel : nil;
        CGFloat imeReserveW = 0.0;
        CGFloat imeW = 0.0;
        NSSize imeSz = NSZeroSize;
        NSDictionary *imeAttrs = nil;
        if (imeTagText) {
            imeAttrs = @{
                NSFontAttributeName: [NSFont systemFontOfSize:9.5 weight:NSFontWeightSemibold],
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.86 * la],
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            imeSz = [imeTagText sizeWithAttributes:imeAttrs];
            imeW = ceil(fmin(imeSz.width, 32.0)) + 8.0;
            imeReserveW = imeW + 5.0;
        }

        NSString *badgeText = self.statusBadge.length > 0 ? self.statusBadge : nil;
        CGFloat badgeReserveW = 0.0;
        CGFloat badgeW = 0.0;
        NSSize badgeSz = NSZeroSize;
        NSDictionary *badgeAttrs = nil;
        if (badgeText) {
            badgeAttrs = @{
                NSFontAttributeName: sCachedBadgeFont,
                NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.90 * la],
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            badgeSz = [badgeText sizeWithAttributes:badgeAttrs];
            badgeW = ceil(fmin(badgeSz.width, 46.0)) + 10.0;
            badgeReserveW = badgeW + 6.0;
        }

        CGFloat rightEdgeLimit = fmin(kWindowWidth - 16.0, textX + 276.0);
        CGFloat tailEndX = textX;

        if (isHotkeyBadge) {
            // Clean borderless, background-free inline hotkey copy ("按下了 ⌘ C…")
            NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
            NSMutableAttributedString *line = [[NSMutableAttributedString alloc] init];
            [line appendAttributedString:[[NSAttributedString alloc] initWithString:@"按下了 "
                                                                         attributes:@{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: inkColor,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            }]];
            [line appendAttributedString:[[NSAttributedString alloc] initWithString:baseText
                                                                         attributes:@{
                NSFontAttributeName: sCachedKeycapFont,
                NSForegroundColorAttributeName: inkColor,
                NSKernAttributeName: @0.3,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            }]];

            NSSize lineSz = [line size];
            CGFloat maxTextW = fmax(40.0, rightEdgeLimit - textX - badgeReserveW);
            CGFloat clampedW = fmin(lineSz.width, maxTextW);
            CGFloat lineY = anchorY - lineSz.height * 0.5;
            [line drawWithRect:NSMakeRect(textX, lineY, clampedW + 2.0, lineSz.height + 2.0)
                       options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)];
            tailEndX = textX + clampedW;
        } else {
            NSColor *inkColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:0.96 * la];
            NSDictionary *attrs = @{
                NSFontAttributeName: font,
                NSForegroundColorAttributeName: inkColor,
                NSParagraphStyleAttributeName: sSingleLineStyle,
            };
            NSSize baseSz = [baseText sizeWithAttributes:attrs];
            CGFloat suffixReserveW = hasEllipsis ? 18.0 : (self.typingActive ? (6.0 + imeReserveW) : 0.0);
            CGFloat maxTextW = fmax(40.0, rightEdgeLimit - textX - suffixReserveW - badgeReserveW);
            CGFloat clampedW = fmin(baseSz.width, maxTextW);
            CGFloat textY = anchorY - baseSz.height * 0.5;
            NSRect textRect = NSMakeRect(textX, textY, maxTextW, baseSz.height + 2.0);
            [baseText drawWithRect:textRect
                           options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                        attributes:attrs];
            tailEndX = textX + clampedW;

            if (self.typingActive) {
                // Smooth pulsing hairline typing caret right at the end of live typed preview
                CGFloat caretBlink = 0.28 + 0.72 * (0.5 + 0.5 * sin(now * 9.0));
                CGFloat caretX = textX + clampedW + 2.5;
                CGFloat caretH = fmax(10.5, baseSz.height - 2.5);
                CGRect caretRect = CGRectMake(caretX, anchorY - caretH * 0.5, 1.2, caretH);
                CGContextSaveGState(ctx);
                CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, caretBlink * la);
                CGContextFillRect(ctx, caretRect);
                CGContextRestoreGState(ctx);
                tailEndX = caretX + 3.0;
            } else if (hasEllipsis) {
                CGFloat dotStartX = textX + clampedW + 2.0;
                CGFloat cycle = (CGFloat)fmod(now * 2.6, 3.0);
                for (int d = 0; d < 3; d++) {
                    CGFloat dist = cycle - (CGFloat)d * 0.48;
                    CGFloat glow = 0.0;
                    if (dist >= 0.0 && dist < 1.15) {
                        glow = sin((dist / 1.15) * M_PI);
                    }
                    CGFloat dotOp = 0.24 + 0.76 * glow;
                    NSColor *dotColor = [NSColor colorWithCalibratedRed:inkR green:inkG blue:inkB alpha:dotOp * la];
                    NSDictionary *dAttrs = @{
                        NSFontAttributeName: font,
                        NSForegroundColorAttributeName: dotColor,
                    };
                    NSRect dRect = NSMakeRect(dotStartX + d * 5.0, textY, 10.0, baseSz.height + 2.0);
                    [@"." drawInRect:dRect withAttributes:dAttrs];
                }
                tailEndX = dotStartX + 16.0;
            }
        }

        if (imeTagText && imeAttrs) {
            CGFloat imeX = tailEndX + 4.0;
            CGFloat imeH = 14.5;
            CGRect imeRect = CGRectMake(imeX, anchorY - imeH * 0.5, imeW, imeH);
            CGPathRef imePath = CGPathCreateWithRoundedRect(imeRect, 4.0, 4.0, NULL);
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, imePath);
            CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, lerpF(0.08, 0.14, dm) * la);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, imePath);
            CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, lerpF(0.20, 0.28, dm) * la);
            CGContextSetLineWidth(ctx, 0.7);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(imePath);

            CGFloat iTextX = imeX + (imeW - fmin(imeSz.width, 32.0)) * 0.5;
            CGFloat iTextY = anchorY - imeSz.height * 0.5;
            [imeTagText drawWithRect:NSMakeRect(iTextX, iTextY, imeW - 4.0, imeSz.height + 1.0)
                             options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                          attributes:imeAttrs];
            tailEndX = imeX + imeW;
        }

        if (badgeText && badgeAttrs) {
            CGFloat badgeX = tailEndX + 5.0;
            CGFloat badgeH = 15.5;
            CGRect badgeRect = CGRectMake(badgeX, anchorY - badgeH * 0.5, badgeW, badgeH);
            CGPathRef badgePath = CGPathCreateWithRoundedRect(badgeRect, badgeH * 0.5, badgeH * 0.5, NULL);
            CGContextSaveGState(ctx);
            CGContextAddPath(ctx, badgePath);
            CGContextSetRGBFillColor(ctx, inkR, inkG, inkB, lerpF(0.10, 0.16, dm) * la);
            CGContextFillPath(ctx);
            CGContextAddPath(ctx, badgePath);
            CGContextSetRGBStrokeColor(ctx, inkR, inkG, inkB, lerpF(0.22, 0.30, dm) * la);
            CGContextSetLineWidth(ctx, 0.75);
            CGContextStrokePath(ctx);
            CGContextRestoreGState(ctx);
            CGPathRelease(badgePath);

            CGFloat bTextX = badgeX + (badgeW - fmin(badgeSz.width, 46.0)) * 0.5;
            CGFloat bTextY = anchorY - badgeSz.height * 0.5;
            [badgeText drawWithRect:NSMakeRect(bTextX, bTextY, badgeW - 6.0, badgeSz.height + 1.0)
                            options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                         attributes:badgeAttrs];
        }
    }
}

@end
