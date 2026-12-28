//! Pure-Rust ScreenCaptureKit pixel hashing, ROI signatures, JPEG encoding,
//! resolution alignment, and `CVPixelBuffer` -> sRGB `CGImage` conversion.

use objc2::rc::Retained;
use objc2_core_graphics::kCGColorSpaceSRGB;
use objc2_foundation::{NSDictionary, NSMutableData, NSNumber, NSString};
use std::ffi::c_void;
use std::ptr;

pub(super) const HALO_SIG_GRID_W: usize = 16;
pub(super) const HALO_SIG_GRID_H: usize = 12;
pub(super) const HALO_SIG_LEN: usize = HALO_SIG_GRID_W * HALO_SIG_GRID_H;

const K_CV_PIXEL_BUFFER_LOCK_READ_ONLY: u64 = 1;
const K_CG_IMAGE_ALPHA_NONE: u32 = 0;
const K_CG_IMAGE_ALPHA_NONE_SKIP_FIRST: u32 = 6;
const K_CG_BITMAP_BYTE_ORDER_32_LITTLE: u32 = 2 << 12;
const K_CG_INTERPOLATION_LOW: i32 = 1;

unsafe extern "C" {
    fn CGDisplayCopyDisplayMode(display: u32) -> *const c_void;
    fn CGDisplayModeGetPixelWidth(mode: *const c_void) -> usize;
    fn CGDisplayModeRelease(mode: *const c_void);
    pub(super) fn CGImageRelease(image: *mut c_void);
    pub(super) fn CGImageGetWidth(image: *const c_void) -> usize;
    pub(super) fn CGImageGetHeight(image: *const c_void) -> usize;
    fn CGColorSpaceCreateDeviceGray() -> *mut c_void;
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceCreateWithName(name: *const c_void) -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGBitmapContextGetData(ctx: *mut c_void) -> *mut c_void;
    fn CGBitmapContextCreateImage(ctx: *mut c_void) -> *mut c_void;
    fn CGContextSetInterpolationQuality(ctx: *mut c_void, quality: i32);
    fn CGContextDrawImage(ctx: *mut c_void, rect: crate::macos_bridge::CGRect, image: *const c_void);
    fn CGContextRelease(ctx: *mut c_void);

    fn CGImageDestinationCreateWithData(
        data: *mut c_void,
        type_: *const c_void,
        count: usize,
        options: *const c_void,
    ) -> *mut c_void;
    fn CGImageDestinationAddImage(dest: *mut c_void, image: *const c_void, props: *const c_void);
    fn CGImageDestinationFinalize(dest: *mut c_void) -> u8;
    fn CFRelease(cf: *const c_void);

    static kCGImageDestinationLossyCompressionQuality: *const c_void;

    pub(super) fn CVPixelBufferLockBaseAddress(buf: *mut c_void, flags: u64) -> i32;
    pub(super) fn CVPixelBufferUnlockBaseAddress(buf: *mut c_void, flags: u64) -> i32;
    pub(super) fn CVPixelBufferGetWidth(buf: *mut c_void) -> usize;
    pub(super) fn CVPixelBufferGetHeight(buf: *mut c_void) -> usize;
    pub(super) fn CVPixelBufferGetBytesPerRow(buf: *mut c_void) -> usize;
    pub(super) fn CVPixelBufferGetBaseAddress(buf: *mut c_void) -> *const c_void;
    pub(super) fn CVPixelBufferRetain(buf: *mut c_void) -> *mut c_void;
    pub(super) fn CVPixelBufferRelease(buf: *mut c_void);
}

pub(crate) fn release_cg_image(img: *mut c_void) {
    if !img.is_null() {
        unsafe { CGImageRelease(img) };
    }
}

pub(super) fn display_backing_scale_factor(display_id: u32, logical_w: f64) -> f64 {
    if logical_w <= 0.0 {
        return 1.0;
    }
    let mode = unsafe { CGDisplayCopyDisplayMode(display_id) };
    if mode.is_null() {
        return 1.0;
    }
    let pixel_w = unsafe { CGDisplayModeGetPixelWidth(mode) };
    unsafe { CGDisplayModeRelease(mode) };
    if pixel_w == 0 {
        return 1.0;
    }
    ((pixel_w as f64) / logical_w).clamp(1.0, 3.0)
}

pub(super) fn pick_aligned_resolution(
    display_w: f64,
    display_h: f64,
    backing_scale: f64,
    max_dim: usize,
    anthropic_cap: bool,
) -> (usize, usize) {
    let w = display_w.max(1.0);
    let h = display_h.max(1.0);
    let scale = backing_scale.max(1.0);
    let ratio = w / h;
    let phys_long = (w * scale).max(h * scale);
    let mut target_long = w.max(h).min((max_dim as f64).min(phys_long));

    if anthropic_cap {
        target_long = target_long.min(1568.0);
        let area = if w >= h {
            target_long * (target_long / ratio)
        } else {
            target_long * (target_long * ratio)
        };
        const ANTHROPIC_MAX_PIXELS: f64 = 1_150_000.0;
        if area > ANTHROPIC_MAX_PIXELS && area > 0.0 {
            target_long *= (ANTHROPIC_MAX_PIXELS / area).sqrt();
        }
    }

    let (mut tw, mut th) = if w >= h {
        (target_long.round() as isize, (target_long / ratio).round() as isize)
    } else {
        ((target_long * ratio).round() as isize, target_long.round() as isize)
    };
    tw = tw.max(160) & !1;
    th = th.max(160) & !1;
    (tw.max(160) as usize, th.max(160) as usize)
}

pub(super) fn encode_cg_image_as_jpeg(cg_image: *const c_void, quality: f64) -> Option<Vec<u8>> {
    if cg_image.is_null() {
        return None;
    }
    objc2::rc::autoreleasepool(|_| {
        let data = NSMutableData::new();
        let jpeg_type = NSString::from_str("public.jpeg");
        let dest = unsafe {
            CGImageDestinationCreateWithData(
                Retained::as_ptr(&data).cast_mut().cast::<c_void>(),
                Retained::as_ptr(&jpeg_type).cast::<c_void>(),
                1,
                ptr::null(),
            )
        };
        if dest.is_null() {
            return None;
        }
        let key_ptr = unsafe { kCGImageDestinationLossyCompressionQuality };
        let key_ref = unsafe { &*key_ptr.cast::<NSString>() };
        let q_num = NSNumber::new_f64(quality);
        let props: Retained<NSDictionary<NSString, NSNumber>> =
            NSDictionary::from_slices(&[key_ref], &[&*q_num]);
        unsafe {
            CGImageDestinationAddImage(dest, cg_image, Retained::as_ptr(&props).cast::<c_void>());
        }
        let ok = unsafe { CGImageDestinationFinalize(dest) != 0 };
        unsafe { CFRelease(dest) };
        if ok {
            Some(data.to_vec())
        } else {
            None
        }
    })
}

pub(super) fn compute_cg_image_frame_hash(cg_image: *const c_void) -> u64 {
    if cg_image.is_null() {
        return 0;
    }
    const W: usize = 32;
    const H: usize = 18;
    let mut pixels = [0u8; W * H];
    let gray = unsafe { CGColorSpaceCreateDeviceGray() };
    if gray.is_null() {
        return 0;
    }
    let ctx = unsafe {
        CGBitmapContextCreate(
            pixels.as_mut_ptr().cast::<c_void>(),
            W,
            H,
            8,
            W,
            gray,
            K_CG_IMAGE_ALPHA_NONE,
        )
    };
    unsafe { CGColorSpaceRelease(gray) };
    if ctx.is_null() {
        return 0;
    }
    unsafe {
        CGContextSetInterpolationQuality(ctx, K_CG_INTERPOLATION_LOW);
        let rect = crate::macos_bridge::CGRect {
            origin: crate::macos_bridge::CGPoint { x: 0.0, y: 0.0 },
            size: crate::macos_bridge::CGSize {
                width: W as f64,
                height: H as f64,
            },
        };
        CGContextDrawImage(ctx, rect, cg_image);
        CGContextRelease(ctx);
    }
    let mut h: u64 = 14695981039346656037;
    for px in pixels {
        h ^= u64::from(px >> 3);
        h = h.wrapping_mul(1099511628211);
    }
    if h == 0 { 1 } else { h }
}

pub(super) fn compute_bgra_pixel_buffer_hash_and_sig(
    pix_buf: *mut c_void,
    mut out_sig: Option<&mut [u8; HALO_SIG_LEN]>,
) -> u64 {
    if pix_buf.is_null() {
        return 0;
    }
    if unsafe { CVPixelBufferLockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) } != 0 {
        return 0;
    }
    let width = unsafe { CVPixelBufferGetWidth(pix_buf) };
    let height = unsafe { CVPixelBufferGetHeight(pix_buf) };
    let bpr = unsafe { CVPixelBufferGetBytesPerRow(pix_buf) };
    let base = unsafe { CVPixelBufferGetBaseAddress(pix_buf) }.cast::<u8>();
    let mut h: u64 = 14695981039346656037;

    if !base.is_null() && width > 0 && height > 0 && bpr >= width * 4 {
        const GW: usize = 96;
        const GH: usize = 54;
        for gy in 0..GH {
            let py = (((gy * 2 + 1) * height) / (GH * 2)).min(height - 1);
            let row = unsafe { base.add(py * bpr) };
            for gx in 0..GW {
                let px = (((gx * 2 + 1) * width) / (GW * 2)).min(width - 1);
                let p = unsafe { row.add(px * 4) };
                let (b, g, r) = unsafe { (u32::from(*p), u32::from(*p.add(1)), u32::from(*p.add(2))) };
                let lum = (b * 29 + g * 150 + r * 77) >> 8;
                let chroma = ((r >> 6) << 6) | (lum >> 2);
                h ^= u64::from(chroma & 0xFF);
                h = h.wrapping_mul(1099511628211);
            }
        }
        if let Some(sig) = out_sig.as_deref_mut() {
            for sy in 0..HALO_SIG_GRID_H {
                let py = (((sy * 2 + 1) * height) / (HALO_SIG_GRID_H * 2)).min(height - 1);
                let row = unsafe { base.add(py * bpr) };
                for sx in 0..HALO_SIG_GRID_W {
                    let px = (((sx * 2 + 1) * width) / (HALO_SIG_GRID_W * 2)).min(width - 1);
                    let p = unsafe { row.add(px * 4) };
                    let (b, g, r) = unsafe { (u32::from(*p), u32::from(*p.add(1)), u32::from(*p.add(2))) };
                    let lum = (b * 29 + g * 150 + r * 77) >> 8;
                    let chroma = ((r >> 6) << 6) | (lum >> 2);
                    sig[sy * HALO_SIG_GRID_W + sx] = (chroma & 0xFF) as u8;
                }
            }
        }
    }
    unsafe { CVPixelBufferUnlockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) };
    if h == 0 { 1 } else { h }
}

pub(super) fn compute_signature_diff_ratio(
    a: &[u8; HALO_SIG_LEN],
    b: &[u8; HALO_SIG_LEN],
) -> f64 {
    let mut changed = 0usize;
    for i in 0..HALO_SIG_LEN {
        let (va, vb) = (a[i], b[i]);
        let d_lum = ((va & 0x3F) as i32 - (vb & 0x3F) as i32).abs();
        let ch_a = (va >> 6) & 0x03;
        let ch_b = (vb >> 6) & 0x03;
        if d_lum >= 3 || ch_a != ch_b {
            changed += 1;
        }
    }
    (changed as f64) / (HALO_SIG_LEN as f64)
}

pub(super) fn compute_bgra_pixel_buffer_roi_hash(
    pix_buf: *mut c_void,
    norm_x: f64,
    norm_y: f64,
) -> u64 {
    if pix_buf.is_null() || norm_x < 0.0 || norm_y < 0.0 {
        return 0;
    }
    if unsafe { CVPixelBufferLockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) } != 0 {
        return 0;
    }
    let width = unsafe { CVPixelBufferGetWidth(pix_buf) };
    let height = unsafe { CVPixelBufferGetHeight(pix_buf) };
    let bpr = unsafe { CVPixelBufferGetBytesPerRow(pix_buf) };
    let base = unsafe { CVPixelBufferGetBaseAddress(pix_buf) }.cast::<u8>();
    let mut h: u64 = 14695981039346656037;

    if !base.is_null() && width > 8 && height > 8 && bpr >= width * 4 {
        let cx = (norm_x.clamp(0.0, 1.0) * (width - 1) as f64).round() as isize;
        let cy = (norm_y.clamp(0.0, 1.0) * (height - 1) as f64).round() as isize;
        let half = 72isize;
        let x0 = (cx - half).max(0) as usize;
        let y0 = (cy - half).max(0) as usize;
        let x1 = (cx + half).min(width as isize - 1) as usize;
        let y1 = (cy + half).min(height as isize - 1) as usize;
        let mut py = y0;
        while py <= y1 {
            let row = unsafe { base.add(py * bpr) };
            let mut px = x0;
            while px <= x1 {
                let p = unsafe { row.add(px * 4) };
                let (b, g, r) = unsafe { (u32::from(*p), u32::from(*p.add(1)), u32::from(*p.add(2))) };
                let lum = (b * 29 + g * 150 + r * 77) >> 8;
                let sig = ((r >> 6) << 6) | (lum >> 2);
                h ^= u64::from(sig & 0xFF);
                h = h.wrapping_mul(1099511628211);
                px += 4;
            }
            py += 4;
        }
    }
    unsafe { CVPixelBufferUnlockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) };
    if h == 0 { 1 } else { h }
}

pub(super) fn create_srgb_cg_image_from_bgra_pixel_buffer(pix_buf: *mut c_void) -> *mut c_void {
    if pix_buf.is_null() {
        return ptr::null_mut();
    }
    if unsafe { CVPixelBufferLockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) } != 0 {
        return ptr::null_mut();
    }
    let width = unsafe { CVPixelBufferGetWidth(pix_buf) };
    let height = unsafe { CVPixelBufferGetHeight(pix_buf) };
    let src_bpr = unsafe { CVPixelBufferGetBytesPerRow(pix_buf) };
    let src_base = unsafe { CVPixelBufferGetBaseAddress(pix_buf) }.cast::<u8>();
    if src_base.is_null() || width == 0 || height == 0 {
        unsafe { CVPixelBufferUnlockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) };
        return ptr::null_mut();
    }

    let mut cs = unsafe {
        CGColorSpaceCreateWithName(
            (kCGColorSpaceSRGB as *const objc2_core_foundation::CFString).cast::<c_void>(),
        )
    };
    if cs.is_null() {
        cs = unsafe { CGColorSpaceCreateDeviceRGB() };
    }
    let dst_bpr = width * 4;
    let ctx = unsafe {
        CGBitmapContextCreate(
            ptr::null_mut(),
            width,
            height,
            8,
            dst_bpr,
            cs,
            K_CG_BITMAP_BYTE_ORDER_32_LITTLE | K_CG_IMAGE_ALPHA_NONE_SKIP_FIRST,
        )
    };
    unsafe { CGColorSpaceRelease(cs) };

    let mut out_img = ptr::null_mut();
    if !ctx.is_null() {
        let dst_base = unsafe { CGBitmapContextGetData(ctx) }.cast::<u8>();
        if !dst_base.is_null() {
            let copy_bytes = src_bpr.min(dst_bpr);
            for row in 0..height {
                unsafe {
                    ptr::copy_nonoverlapping(
                        src_base.add(row * src_bpr),
                        dst_base.add(row * dst_bpr),
                        copy_bytes,
                    );
                }
            }
            out_img = unsafe { CGBitmapContextCreateImage(ctx) };
        }
        unsafe { CGContextRelease(ctx) };
    }
    unsafe { CVPixelBufferUnlockBaseAddress(pix_buf, K_CV_PIXEL_BUFFER_LOCK_READ_ONLY) };
    out_img
}
