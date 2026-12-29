use std::cell::RefCell;
use std::rc::Weak;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{AnyThread, DefinedClass, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSBezierPath, NSColor, NSEvent, NSFont, NSFontWeightRegular, NSImage, NSImageResizingMode,
    NSLayoutManager, NSLineBreakMode, NSMutableParagraphStyle, NSPanel, NSTextContainer,
    NSTextStorage, NSView,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{
    NSEdgeInsets, NSObjectProtocol, NSRange, NSString,
};

use crate::cg::{
    CGColorRef, CGContextAddLineToPoint, CGContextAddPath, CGContextBeginPath,
    CGContextClearRect, CGContextFillPath, CGContextMoveToPoint, CGContextRestoreGState,
    CGContextSaveGState, CGContextSetLineCap, CGContextSetLineWidth, CGContextSetRGBFillColor,
    CGContextSetRGBStrokeColor, CGContextStrokePath, CGPathCreateWithRoundedRect, CGPathRelease,
    current_cg_context, kCGLineCapRound, point_in_rect, rect_inset,
};
use crate::controller::core::AppState;
use crate::types::{GLASS_NOTE_CORNER_RADIUS, GLASS_NOTE_PADDING, lerp_f};

thread_local! {
    static CACHED_MASK: RefCell<Option<(f64, Retained<NSImage>)>> = const { RefCell::new(None) };
}

/// Converts a UTF-16 code unit count (like `NSString.length`) to a safe UTF-8 byte offset
/// aligned strictly to a Unicode scalar boundary (never splitting surrogate pairs).
pub fn utf16_prefix_byte_len(s: &str, max_u16: usize) -> usize {
    if max_u16 == 0 {
        return 0;
    }
    let mut u16_count = 0usize;
    for (byte_idx, ch) in s.char_indices() {
        let len_u16 = ch.len_utf16();
        if u16_count + len_u16 > max_u16 {
            return byte_idx;
        }
        u16_count += len_u16;
    }
    s.len()
}

/// Returns the end UTF-16 offset after advancing by one Unicode scalar value from `cur_u16`.
pub fn advance_one_scalar_u16(s: &str, cur_u16: usize) -> usize {
    let byte_off = utf16_prefix_byte_len(s, cur_u16);
    if byte_off >= s.len() {
        return cur_u16;
    }
    if let Some(ch) = s[byte_off..].chars().next() {
        cur_u16 + ch.len_utf16()
    } else {
        cur_u16
    }
}

pub fn rounded_mask_image(radius: f64) -> Retained<NSImage> {
    if let Some(cached) = CACHED_MASK.with(|c| {
        c.borrow()
            .as_ref()
            .filter(|(r, _)| (*r - radius).abs() < 0.01)
            .map(|(_, img)| img.clone())
    }) {
        return cached;
    }
    let edge = radius * 2.0 + 2.0;
    let sz = CGSize::new(edge, edge);
    let img = NSImage::initWithSize(NSImage::alloc(), sz);
    #[allow(deprecated)]
    {
        img.lockFocus();
        NSColor::blackColor().setFill();
        let rect = CGRect::new(CGPoint::new(0.0, 0.0), sz);
        let path = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(rect, radius, radius);
        path.fill();
        img.unlockFocus();
    }
    img.setCapInsets(NSEdgeInsets {
        top: radius,
        left: radius,
        bottom: radius,
        right: radius,
    });
    img.setResizingMode(NSImageResizingMode::Stretch);
    CACHED_MASK.with(|c| {
        *c.borrow_mut() = Some((radius, img.clone()));
    });
    img
}

pub fn screen_note_font(font_size: f64) -> Retained<NSFont> {
    let f_size = if font_size > 0.0 {
        font_size.clamp(13.0, 34.0)
    } else {
        17.0
    };
    let name = NSString::from_str("PingFang SC");
    NSFont::fontWithName_size(&name, f_size)
        .unwrap_or_else(|| unsafe { NSFont::systemFontOfSize_weight(f_size, NSFontWeightRegular) })
}

pub fn screen_note_vertical_pad(font_size: f64) -> f64 {
    let font = screen_note_font(font_size);
    let line_h = (font.ascender() - font.descender() + font.leading()).ceil();
    let glyph_inset_y = ((line_h - font.pointSize()) * 0.5).max(0.0);
    (GLASS_NOTE_PADDING - glyph_inset_y).round().max(10.0)
}

pub fn screen_note_paragraph_style(font_size: f64) -> Retained<NSMutableParagraphStyle> {
    let para = NSMutableParagraphStyle::new();
    para.setLineBreakMode(NSLineBreakMode::ByWordWrapping);
    para.setLineSpacing((font_size * 0.30).max(4.0));
    para
}

pub fn measure_screen_note_text(text: &str, font_size: f64, max_inner_width: f64) -> CGSize {
    let font = screen_note_font(font_size);
    if text.is_empty() {
        return CGSize::new(48.0, (font.ascender() - font.descender() + font.leading()).ceil());
    }
    let para = screen_note_paragraph_style(font.pointSize());
    let ns_text = NSString::from_str(text);
    let layout = build_note_layout(&ns_text, &font, &para, None, max_inner_width.max(80.0));
    let used = layout.used_rect();
    let all_glyphs = layout.glyph_range();
    let mut visual_h = used.size.height;
    if all_glyphs.length > 0 && para.lineSpacing() > 0.0 {
        let last_idx = all_glyphs.location + all_glyphs.length - 1;
        let last_rect = unsafe {
            layout
                .lm
                .lineFragmentRectForGlyphAtIndex_effectiveRange(last_idx, std::ptr::null_mut())
        };
        let natural_single_h = (font.ascender() - font.descender() + font.leading()).ceil();
        if last_rect.size.height >= natural_single_h + para.lineSpacing() * 0.5 {
            visual_h = (visual_h - para.lineSpacing()).max(natural_single_h);
        }
    }
    CGSize::new(used.size.width.ceil(), visual_h.ceil())
}

pub struct NoteTextLayout {
    pub _storage: Retained<NSTextStorage>,
    pub lm: Retained<NSLayoutManager>,
    pub tc: Retained<NSTextContainer>,
}

impl NoteTextLayout {
    pub fn used_rect(&self) -> CGRect {
        self.lm.usedRectForTextContainer(&self.tc)
    }

    pub fn glyph_range(&self) -> NSRange {
        self.lm.glyphRangeForTextContainer(&self.tc)
    }
}

pub fn build_note_layout(
    text: &NSString,
    font: &NSFont,
    para: &NSMutableParagraphStyle,
    fg_color: Option<&NSColor>,
    container_width: f64,
) -> NoteTextLayout {
    let attrs = unsafe {
        let mut keys: Vec<&NSString> = vec![
            objc2_app_kit::NSFontAttributeName,
            objc2_app_kit::NSParagraphStyleAttributeName,
        ];
        let mut vals: Vec<&AnyObject> = vec![
            &*(font as *const NSFont as *const AnyObject),
            &*(para as *const NSMutableParagraphStyle as *const AnyObject),
        ];
        if let Some(c) = fg_color {
            keys.push(objc2_app_kit::NSForegroundColorAttributeName);
            vals.push(&*(c as *const NSColor as *const AnyObject));
        }
        let mut key_ptrs: Vec<std::ptr::NonNull<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSCopying>>> =
            keys.iter()
                .map(|k| std::ptr::NonNull::new_unchecked(*k as *const NSString as *mut _))
                .collect();
        let mut val_ptrs: Vec<std::ptr::NonNull<AnyObject>> = vals
            .iter()
            .map(|v| std::ptr::NonNull::new_unchecked(*v as *const AnyObject as *mut _))
            .collect();
        objc2_foundation::NSDictionary::<NSString, AnyObject>::dictionaryWithObjects_forKeys_count(
            val_ptrs.as_mut_ptr(),
            key_ptrs.as_mut_ptr(),
            keys.len(),
        )
    };
    let storage: Retained<NSTextStorage> = unsafe {
        msg_send![NSTextStorage::alloc(), initWithString: text, attributes: &*attrs]
    };
    let lm = NSLayoutManager::new();
    let tc = NSTextContainer::initWithContainerSize(
        NSTextContainer::alloc(),
        CGSize::new(container_width, f64::MAX),
    );
    tc.setLineFragmentPadding(0.0);
    lm.addTextContainer(&tc);
    storage.addLayoutManager(&lm);
    lm.ensureLayoutForTextContainer(&tc);
    NoteTextLayout { _storage: storage, lm, tc }
}

pub fn close_button_rect(bounds: CGRect) -> CGRect {
    let hit = 18.0;
    CGRect::new(
        CGPoint::new(bounds.size.width - hit - 3.0, 3.0),
        CGSize::new(hit, hit),
    )
}

define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "HaloGlassNotePanel"]
    pub struct HaloGlassNotePanel;

    impl HaloGlassNotePanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> Bool {
            Bool::NO
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> Bool {
            Bool::NO
        }
    }
);

pub struct GlassNoteViewIvars {
    pub state: Weak<RefCell<AppState>>,
    pub note_id: u64,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "HaloGlassNoteContentView"]
    #[ivars = GlassNoteViewIvars]
    pub struct HaloGlassNoteContentView;

    unsafe impl NSObjectProtocol for HaloGlassNoteContentView {}

    impl HaloGlassNoteContentView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> Bool {
            Bool::YES
        }

        #[unsafe(method(isOpaque))]
        fn is_opaque(&self) -> Bool {
            Bool::NO
        }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: *mut AnyObject) -> Bool {
            Bool::YES
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let loc = self.convertPoint_fromView(event.locationInWindow(), None);
            let close_rect = rect_inset(close_button_rect(self.bounds()), -3.0, -3.0);
            if point_in_rect(loc, close_rect) {
                if let Some(state_rc) = self.ivars().state.upgrade() {
                    let note_id = self.ivars().note_id;
                    state_rc.borrow_mut().dismiss_note_by_id(note_id);
                }
                return;
            }
            unsafe {
                let _: () = msg_send![super(self), mouseDown: event];
            }
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty_rect: CGRect) {
            let Some(state_rc) = self.ivars().state.upgrade() else {
                return;
            };
            let note_id = self.ivars().note_id;
            let ctx = current_cg_context();
            if ctx.is_null() {
                return;
            }
            let (dm, full_text, vis_u16, font_size, text_box, hover_a, close_hover_a, dismissed) = {
                let Ok(st) = state_rc.try_borrow() else {
                    return;
                };
                let Some(note) = st.overlay.screen_notes.iter().find(|n| n.id == note_id) else {
                    return;
                };
                (
                    st.cur_dark_mix,
                    note.full_text.clone(),
                    note.visible_len_u16,
                    note.font_size,
                    note.text_box_size,
                    note.hover_alpha,
                    note.close_hover_alpha,
                    note.user_dismissed,
                )
            };
            let bounds = self.bounds();
            let radius = GLASS_NOTE_CORNER_RADIUS.min(bounds.size.width.min(bounds.size.height) * 0.5);
            unsafe {
                CGContextClearRect(ctx, bounds);
                let fill_path = CGPathCreateWithRoundedRect(bounds, radius, radius, std::ptr::null());
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, fill_path);
                let bg_r = lerp_f(246.0 / 255.0, 15.0 / 255.0, dm);
                let bg_g = lerp_f(246.0 / 255.0, 15.0 / 255.0, dm);
                let bg_b = lerp_f(248.0 / 255.0, 18.0 / 255.0, dm);
                let bg_a = lerp_f(0.74, 0.76, dm);
                CGContextSetRGBFillColor(ctx, bg_r, bg_g, bg_b, bg_a);
                CGContextFillPath(ctx);
                CGContextRestoreGState(ctx);
                CGPathRelease(fill_path);

                let stroke_rect = rect_inset(bounds, 0.5, 0.5);
                let br = (radius - 0.5).max(1.0);
                let border_path = CGPathCreateWithRoundedRect(stroke_rect, br, br, std::ptr::null());
                CGContextSaveGState(ctx);
                CGContextAddPath(ctx, border_path);
                let b_r = lerp_f(0.0, 1.0, dm);
                let b_a = lerp_f(0.11, 0.13, dm);
                CGContextSetRGBStrokeColor(ctx, b_r, b_r, b_r, b_a);
                CGContextSetLineWidth(ctx, 0.75);
                CGContextStrokePath(ctx);
                CGContextRestoreGState(ctx);
                CGPathRelease(border_path);
            }

            let byte_len = utf16_prefix_byte_len(&full_text, vis_u16);
            if byte_len > 0 {
                let shown = &full_text[..byte_len];
                let pad = GLASS_NOTE_PADDING;
                let inner_w = (bounds.size.width - pad * 2.0).max(40.0);
                let font = screen_note_font(font_size);
                let para = screen_note_paragraph_style(font.pointSize());
                let fg = NSColor::colorWithCalibratedRed_green_blue_alpha(
                    lerp_f(24.0 / 255.0, 245.0 / 255.0, dm),
                    lerp_f(24.0 / 255.0, 245.0 / 255.0, dm),
                    lerp_f(27.0 / 255.0, 247.0 / 255.0, dm),
                    lerp_f(0.96, 0.98, dm),
                );
                let ns_shown = NSString::from_str(shown);
                let layout = build_note_layout(&ns_shown, &font, &para, Some(&fg), inner_w + 0.5);
                let glyphs = layout.glyph_range();
                let text_w = if text_box.width > 1.0 { text_box.width } else { inner_w };
                let text_h = if text_box.height > 1.0 {
                    text_box.height
                } else {
                    bounds.size.height - pad * 2.0
                };
                let draw_x = ((bounds.size.width - text_w) * 0.5).round();
                let draw_y = ((bounds.size.height - text_h) * 0.5).round();
                layout
                    .lm
                    .drawGlyphsForGlyphRange_atPoint(glyphs, CGPoint::new(draw_x, draw_y));
            }

            if hover_a > 0.01 && !dismissed {
                let btn = close_button_rect(bounds);
                let cx = btn.origin.x + btn.size.width * 0.5;
                let cy = btn.origin.y + btn.size.height * 0.5;
                let arm = 2.6;
                let xr = lerp_f(0.20, 0.96, dm);
                let xg = lerp_f(0.20, 0.96, dm);
                let xb = lerp_f(0.24, 0.98, dm);
                let xa = lerp_f(0.42, 0.92, close_hover_a) * hover_a;
                unsafe {
                    CGContextSaveGState(ctx);
                    CGContextSetLineCap(ctx, kCGLineCapRound);
                    CGContextSetLineWidth(ctx, 1.15);
                    CGContextSetRGBStrokeColor(ctx, xr, xg, xb, xa);
                    CGContextBeginPath(ctx);
                    CGContextMoveToPoint(ctx, cx - arm, cy - arm);
                    CGContextAddLineToPoint(ctx, cx + arm, cy + arm);
                    CGContextMoveToPoint(ctx, cx + arm, cy - arm);
                    CGContextAddLineToPoint(ctx, cx - arm, cy + arm);
                    CGContextStrokePath(ctx);
                    CGContextRestoreGState(ctx);
                }
            }
        }
    }
);

impl HaloGlassNoteContentView {
    pub fn new(
        mtm: objc2::MainThreadMarker,
        frame: CGRect,
        state: Weak<RefCell<AppState>>,
        note_id: u64,
    ) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(GlassNoteViewIvars { state, note_id });
        unsafe { msg_send![super(this), initWithFrame: frame] }
    }
}

pub fn create_glass_note_panel(
    mtm: objc2::MainThreadMarker,
    frame: CGRect,
) -> Retained<NSPanel> {
    let style = objc2_app_kit::NSWindowStyleMask::Borderless
        | objc2_app_kit::NSWindowStyleMask::NonactivatingPanel;
    let panel: Retained<HaloGlassNotePanel> = unsafe {
        msg_send![
            mtm.alloc::<HaloGlassNotePanel>(),
            initWithContentRect: frame,
            styleMask: style.0,
            backing: objc2_app_kit::NSBackingStoreType::Buffered.0,
            defer: false,
        ]
    };
    unsafe { Retained::cast_unchecked::<NSPanel>(panel) }
}

pub fn clear_view_layer_bg(view: &NSView) {
    view.setWantsLayer(true);
    if let Some(layer) = view.layer() {
        let clear = NSColor::clearColor();
        let cg_color: CGColorRef = unsafe { msg_send![&*clear, CGColor] };
        unsafe {
            let _: () = msg_send![&*layer, setBackgroundColor: cg_color];
            layer.setOpaque(false);
        }
    }
}
