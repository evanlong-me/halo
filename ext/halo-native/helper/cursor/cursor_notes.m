#import "cursor_common.h"

NSImage *haloRoundedMaskImage(CGFloat radius) {
    static NSImage *cachedMask = nil;
    static CGFloat cachedRadius = 0.0;
    if (cachedMask && fabs(cachedRadius - radius) < 0.01) {
        return cachedMask;
    }
    CGFloat edge = radius * 2.0 + 2.0;
    NSSize sz = NSMakeSize(edge, edge);
    NSImage *img = [NSImage imageWithSize:sz flipped:NO drawingHandler:^BOOL(NSRect dstRect) {
        [[NSColor blackColor] setFill];
        [[NSBezierPath bezierPathWithRoundedRect:dstRect xRadius:radius yRadius:radius] fill];
        return YES;
    }];
    img.capInsets = NSEdgeInsetsMake(radius, radius, radius, radius);
    img.resizingMode = NSImageResizingModeStretch;
    cachedMask = img;
    cachedRadius = radius;
    return img;
}

NSFont *haloScreenNoteFont(CGFloat fontSize) {
    CGFloat fSize = fmax(13.0, fmin(34.0, fontSize > 0.0 ? fontSize : 17.0));
    NSFont *font = [NSFont fontWithName:@"PingFang SC" size:fSize];
    if (!font) {
        font = [NSFont systemFontOfSize:fSize weight:NSFontWeightRegular];
    }
    return font;
}

CGFloat haloScreenNoteVerticalPad(CGFloat fontSize) {
    NSFont *font = haloScreenNoteFont(fontSize);
    CGFloat lineH = ceil(font.ascender - font.descender + font.leading);
    CGFloat glyphInsetY = fmax(0.0, (lineH - font.pointSize) * 0.5);
    return fmax(10.0, round(kGlassNotePadding - glyphInsetY));
}

NSMutableParagraphStyle *haloScreenNoteParagraphStyle(CGFloat fontSize) {
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    para.lineBreakMode = NSLineBreakByWordWrapping;
    para.lineSpacing = fmax(4.0, fontSize * 0.30);
    return para;
}

NSSize haloMeasureScreenNoteText(NSString *text, CGFloat fontSize, CGFloat maxInnerWidth) {
    NSFont *font = haloScreenNoteFont(fontSize);
    if (!text || text.length == 0) {
        return NSMakeSize(48.0, ceil(font.ascender - font.descender + font.leading));
    }
    NSMutableParagraphStyle *para = haloScreenNoteParagraphStyle(font.pointSize);
    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSParagraphStyleAttributeName: para,
    };
    NSTextStorage *storage = [[NSTextStorage alloc] initWithString:text attributes:attrs];
    NSLayoutManager *lm = [[NSLayoutManager alloc] init];
    NSTextContainer *tc = [[NSTextContainer alloc] initWithContainerSize:NSMakeSize(fmax(80.0, maxInnerWidth), CGFLOAT_MAX)];
    tc.lineFragmentPadding = 0.0;
    [lm addTextContainer:tc];
    [storage addLayoutManager:lm];
    [lm ensureLayoutForTextContainer:tc];
    NSRect used = [lm usedRectForTextContainer:tc];

    // AppKit's NSTypesetter includes `para.lineSpacing` beneath the final line fragment too,
    // which makes the bottom padding look ~5pt taller than the top padding unless stripped.
    NSRange allGlyphs = [lm glyphRangeForTextContainer:tc];
    CGFloat visualH = used.size.height;
    if (allGlyphs.length > 0 && para.lineSpacing > 0.0) {
        NSRect lastLineRect = [lm lineFragmentRectForGlyphAtIndex:(NSMaxRange(allGlyphs) - 1) effectiveRange:NULL];
        CGFloat naturalSingleLineH = ceil(font.ascender - font.descender + font.leading);
        if (lastLineRect.size.height >= naturalSingleLineH + para.lineSpacing * 0.5) {
            visualH = fmax(naturalSingleLineH, visualH - para.lineSpacing);
        }
    }
    return NSMakeSize(ceil(used.size.width), ceil(visualH));
}


@implementation HaloGlassNotePanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end


@implementation HaloGlassNoteContentView

- (BOOL)isFlipped {
    return YES;
}

- (BOOL)isOpaque {
    return NO;
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    (void)event;
    return YES;
}

- (NSRect)closeButtonRect {
    // Invisible 18x18pt hit target tucked cleanly into the top-right corner
    CGFloat hitSize = 18.0;
    return NSMakeRect(self.bounds.size.width - hitSize - 3.0, 3.0, hitSize, hitSize);
}

- (void)mouseDown:(NSEvent *)event {
    NSPoint local = [self convertPoint:event.locationInWindow fromView:nil];
    if (NSPointInRect(local, NSInsetRect([self closeButtonRect], -3.0, -3.0))) {
        if (self.onDismiss) {
            self.onDismiss();
        }
        return;
    }
    [super mouseDown:event];
}

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    HaloScreenNote *note = self.note;
    if (!note) return;

    CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
    if (!ctx) return;

    CGFloat dm = self.darkMix;
    CGRect bounds = self.bounds;
    CGFloat radius = fmin(kGlassNoteCornerRadius, fmin(bounds.size.width, bounds.size.height) * 0.5);

    // Clear outside rounded rect so borderless panel corners stay 100% transparent (never white!)
    CGContextClearRect(ctx, bounds);

    // Exact Halo main-panel frosted glass tint overlay clipped strictly inside the rounded rect:
    // Dark: rgba(15, 15, 18, 0.76) | Light: rgba(246, 246, 248, 0.74)
    CGPathRef fillPath = CGPathCreateWithRoundedRect(bounds, radius, radius, NULL);
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, fillPath);
    CGFloat bgR = lerpF(246.0 / 255.0, 15.0 / 255.0, dm);
    CGFloat bgG = lerpF(246.0 / 255.0, 15.0 / 255.0, dm);
    CGFloat bgB = lerpF(248.0 / 255.0, 18.0 / 255.0, dm);
    CGFloat bgA = lerpF(0.74, 0.76, dm);
    CGContextSetRGBFillColor(ctx, bgR, bgG, bgB, bgA);
    CGContextFillPath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(fillPath);

    // Razor-thin 0.5pt hairline border matching Halo main panel (`borderWindow`)
    CGRect strokeRect = CGRectInset(bounds, 0.5, 0.5);
    CGPathRef borderPath = CGPathCreateWithRoundedRect(strokeRect, fmax(1.0, radius - 0.5), fmax(1.0, radius - 0.5), NULL);
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, borderPath);
    CGFloat bR = lerpF(0.0, 1.0, dm);
    CGFloat bA = lerpF(0.11, 0.13, dm);
    CGContextSetRGBStrokeColor(ctx, bR, bR, bR, bA);
    CGContextSetLineWidth(ctx, 0.75);
    CGContextStrokePath(ctx);
    CGContextRestoreGState(ctx);
    CGPathRelease(borderPath);

    // Draw progressive text with strictly uniform symmetric padding on all 4 sides (top/bottom/left/right)
    NSUInteger visLen = MIN(note.visibleLength, note.fullText.length);
    NSString *shown = (visLen > 0 && note.fullText) ? [note.fullText substringToIndex:visLen] : @"";
    if (shown.length > 0) {
        CGFloat pad = kGlassNotePadding;
        CGFloat innerW = fmax(40.0, bounds.size.width - pad * 2.0);
        NSFont *font = haloScreenNoteFont(note.fontSize);
        CGFloat textR = lerpF(24.0 / 255.0, 245.0 / 255.0, dm);
        CGFloat textG = lerpF(24.0 / 255.0, 245.0 / 255.0, dm);
        CGFloat textB = lerpF(27.0 / 255.0, 247.0 / 255.0, dm);
        CGFloat textA = lerpF(0.96, 0.98, dm);
        NSDictionary *attrs = @{
            NSFontAttributeName: font,
            NSParagraphStyleAttributeName: haloScreenNoteParagraphStyle(font.pointSize),
            NSForegroundColorAttributeName: [NSColor colorWithCalibratedRed:textR green:textG blue:textB alpha:textA],
        };
        NSTextStorage *storage = [[NSTextStorage alloc] initWithString:shown attributes:attrs];
        NSLayoutManager *lm = [[NSLayoutManager alloc] init];
        NSTextContainer *tc = [[NSTextContainer alloc] initWithContainerSize:NSMakeSize(innerW + 0.5, CGFLOAT_MAX)];
        tc.lineFragmentPadding = 0.0;
        [lm addTextContainer:tc];
        [storage addLayoutManager:lm];
        [lm ensureLayoutForTextContainer:tc];
        NSRange glyphRange = [lm glyphRangeForTextContainer:tc];
        CGFloat textW = note.textBoxSize.width > 1.0 ? note.textBoxSize.width : innerW;
        CGFloat textH = note.textBoxSize.height > 1.0 ? note.textBoxSize.height : (bounds.size.height - pad * 2.0);
        CGFloat drawX = round((bounds.size.width - textW) * 0.5);
        CGFloat drawY = round((bounds.size.height - textH) * 0.5);
        [lm drawGlyphsForGlyphRange:glyphRange atPoint:NSMakePoint(drawX, drawY)];
    }

    // Minimal, compact bare `×` close glyph at top-right on hover (no circle/ring)
    CGFloat ha = note.hoverAlpha;
    if (ha > 0.01 && !note.userDismissed) {
        CGFloat cha = note.closeHoverAlpha;
        NSRect btnRect = [self closeButtonRect];
        CGFloat cx = NSMidX(btnRect);
        CGFloat cy = NSMidY(btnRect);
        CGFloat arm = 2.6;
        CGFloat xR = lerpF(0.20, 0.96, dm);
        CGFloat xG = lerpF(0.20, 0.96, dm);
        CGFloat xB = lerpF(0.24, 0.98, dm);
        CGFloat xA = lerpF(0.42, 0.92, cha) * ha;
        CGContextSaveGState(ctx);
        CGContextSetLineCap(ctx, kCGLineCapRound);
        CGContextSetLineWidth(ctx, 1.15);
        CGContextSetRGBStrokeColor(ctx, xR, xG, xB, xA);
        CGContextBeginPath(ctx);
        CGContextMoveToPoint(ctx, cx - arm, cy - arm);
        CGContextAddLineToPoint(ctx, cx + arm, cy + arm);
        CGContextMoveToPoint(ctx, cx + arm, cy - arm);
        CGContextAddLineToPoint(ctx, cx - arm, cy + arm);
        CGContextStrokePath(ctx);
        CGContextRestoreGState(ctx);
    }
}

@end

@implementation HaloScreenNote

- (void)teardownPanel {
    if (_notePanel) {
        _notePanel.ignoresMouseEvents = YES;
        [_notePanel orderOut:nil];
        [_notePanel close];
        _notePanel = nil;
    }
    _effectView = nil;
    if (_contentView) {
        _contentView.onDismiss = nil;
        _contentView.note = nil;
        _contentView = nil;
    }
}

- (void)dealloc {
    [self teardownPanel];
}

@end

// MARK: - Full-Screen Action & Hand-Drawn Circle Overlay View

