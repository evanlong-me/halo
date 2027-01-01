import Foundation
import CoreImage
import CoreGraphics
import ImageIO
import AppKit

// Renders a pixel-faithful 1200x630 sRGB OG image (2x Retina 2400x1260 internal canvas)
// by compositing the REAL Halo macOS HUD screenshot with authentic translucent frosted glass
// and razor-thin native macOS window hairline borders over a vivid, natural alpine sky backdrop.

let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let visualsDir = cwd.appendingPathComponent("public/visuals")
let skyUrl = visualsDir.appendingPathComponent("hero-sky-meadow.webp")
let hudUrl = visualsDir.appendingPathComponent("halo-hud-preview.jpg")
let outWebUrl = cwd.appendingPathComponent("public/og-halo.jpg")
let outDesktopUrl = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Desktop/og-halo.jpg")

let canvasW = 2400
let canvasH = 1260
let outW = 1200
let outH = 630

guard let srgbSpace = CGColorSpace(name: CGColorSpace.sRGB),
      let workingP3 = CGColorSpace(name: CGColorSpace.extendedLinearDisplayP3) else {
    fputs("Failed to create color spaces\n", stderr)
    exit(1)
}

let p3Ctx = CIContext(options: [
    .workingColorSpace: workingP3,
    .outputColorSpace: srgbSpace,
    .useSoftwareRenderer: false,
])

let srgbCtx = CIContext(options: [
    .workingColorSpace: srgbSpace,
    .outputColorSpace: srgbSpace,
    .useSoftwareRenderer: false,
])

func clampCI(_ img: CIImage, minVal: Double = 0.0, maxVal: Double = 1.0) -> CIImage {
    let f = CIFilter(name: "CIColorClamp")!
    f.setValue(img, forKey: kCIInputImageKey)
    f.setValue(CIVector(x: minVal, y: minVal, z: minVal, w: 0.0), forKey: "inputMinComponents")
    f.setValue(CIVector(x: maxVal, y: maxVal, z: maxVal, w: 1.0), forKey: "inputMaxComponents")
    return f.outputImage!
}

func renderRGBA(_ cgImage: CGImage, width: Int, height: Int) -> [UInt8] {
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let ctx = CGContext(
        data: &pixels,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: srgbSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    )!
    ctx.interpolationQuality = .high
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    return pixels
}

func makeCGImage(from pixels: inout [UInt8], width: Int, height: Int) -> CGImage {
    let data = Data(bytes: pixels, count: pixels.count) as CFData
    let provider = CGDataProvider(data: data)!
    return CGImage(
        width: width,
        height: height,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: width * 4,
        space: srgbSpace,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
        provider: provider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
    )!
}

// 1. Load and grade alpine sky & wildflower meadow backdrop (vivid, sunny, natural)
guard let rawSky = CIImage(contentsOf: skyUrl) else {
    fputs("Failed to load sky image: \(skyUrl.path)\n", stderr)
    exit(1)
}

let hsa = CIFilter(name: "CIHighlightShadowAdjust")!
hsa.setValue(rawSky, forKey: kCIInputImageKey)
hsa.setValue(0.06, forKey: "inputShadowAmount")
hsa.setValue(0.96, forKey: "inputHighlightAmount")

let vib = CIFilter(name: "CIVibrance")!
vib.setValue(hsa.outputImage!, forKey: kCIInputImageKey)
vib.setValue(0.44, forKey: "inputAmount")

let cc = CIFilter(name: "CIColorControls")!
cc.setValue(vib.outputImage!, forKey: kCIInputImageKey)
cc.setValue(1.32, forKey: kCIInputSaturationKey)
cc.setValue(1.09, forKey: kCIInputContrastKey)
cc.setValue(0.005, forKey: kCIInputBrightnessKey)

let gradedSkyFull = clampCI(cc.outputImage!, minVal: 0.0, maxVal: 1.0).cropped(to: rawSky.extent)

// Aspect-fill gradedSky into 2400x1260 anchored slightly toward bottom
let skyExt = gradedSkyFull.extent
let fillScale = max(Double(canvasW) / skyExt.width, Double(canvasH) / skyExt.height)
let scaledW = skyExt.width * fillScale
let scaledH = skyExt.height * fillScale
let offsetX = (Double(canvasW) - scaledW) * 0.5
let excessH = max(0.0, scaledH - Double(canvasH))
let offsetY = -excessH * 0.14

let skyCanvasCI = gradedSkyFull
    .transformed(by: CGAffineTransform(scaleX: fillScale, y: fillScale))
    .transformed(by: CGAffineTransform(translationX: offsetX, y: offsetY))
    .cropped(to: CGRect(x: 0, y: 0, width: canvasW, height: canvasH))

guard let skyCG = p3Ctx.createCGImage(
    skyCanvasCI,
    from: CGRect(x: 0, y: 0, width: canvasW, height: canvasH),
    format: .RGBA8,
    colorSpace: srgbSpace
) else {
    fputs("Failed to render sky CGImage\n", stderr)
    exit(1)
}

// 2. Define real HUD placement on 2x canvas
let hudW = 1260
let hudH = 984
let hudX = 1010
let hudTopY = 138
let hudCGY = canvasH - hudTopY - hudH
let hudRect = CGRect(x: hudX, y: hudCGY, width: hudW, height: hudH)
let cornerRadius: CGFloat = 34 // 17pt @ 2x Retina

// 3. Build live NSVisualEffectView-style blurred frosted sky glass right behind the HUD rect
let bgBehindSky = CIImage(cgImage: skyCG)
let blur = CIFilter(name: "CIGaussianBlur")!
blur.setValue(bgBehindSky.clampedToExtent(), forKey: kCIInputImageKey)
blur.setValue(54.0, forKey: kCIInputRadiusKey)

let satGlass = CIFilter(name: "CIColorControls")!
satGlass.setValue(blur.outputImage!.cropped(to: hudRect), forKey: kCIInputImageKey)
satGlass.setValue(1.55, forKey: kCIInputSaturationKey)
satGlass.setValue(1.04, forKey: kCIInputContrastKey)

guard let blurredBgCG = srgbCtx.createCGImage(
    clampCI(satGlass.outputImage!).cropped(to: hudRect),
    from: hudRect,
    format: .RGBA8,
    colorSpace: srgbSpace
) else {
    fputs("Failed to render blurred background patch\n", stderr)
    exit(1)
}

// 4. Load & crop REAL Halo HUD screenshot (zero AI redrawing)
guard let rawHudData = try? Data(contentsOf: hudUrl),
      let hudSrc = CGImageSourceCreateWithData(rawHudData as CFData, nil),
      let hudFullCG = CGImageSourceCreateImageAtIndex(hudSrc, 0, nil) else {
    fputs("Failed to load real HUD screenshot: \(hudUrl.path)\n", stderr)
    exit(1)
}

// Measured real HUD bounds: x=183..1464, y=205..1206; trim 3px inward to exclude outer wallpaper fringe
let cropTopRect = CGRect(x: 186, y: 208, width: 1276, height: 995)
guard let hudCroppedCG = hudFullCG.cropping(to: cropTopRect) else {
    fputs("Failed to crop HUD rect\n", stderr)
    exit(1)
}

// Compute smooth local dark-glass floor in sRGB from the cropped real screenshot
let hudFloorSrcCI = clampCI(CIImage(cgImage: hudCroppedCG), minVal: 0.0, maxVal: 50.0 / 255.0)
let floorBlur = CIFilter(name: "CIGaussianBlur")!
floorBlur.setValue(hudFloorSrcCI.clampedToExtent(), forKey: kCIInputImageKey)
floorBlur.setValue(38.0, forKey: kCIInputRadiusKey)
guard let floorCG = srgbCtx.createCGImage(
    floorBlur.outputImage!.cropped(to: hudFloorSrcCI.extent),
    from: hudFloorSrcCI.extent,
    format: .RGBA8,
    colorSpace: srgbSpace
) else {
    fputs("Failed to compute local glass floor\n", stderr)
    exit(1)
}

// 5. Pixel-exact 8-bit sRGB frosted-glass compositing:
//    - Glass base: 42% vivid blurred sky/meadow + 58% deep slate dark glass tint (18, 22, 30)
//    - Real UI pixels lifted straight from the screenshot with exact white/gray/color preservation
var bgPx = renderRGBA(blurredBgCG, width: hudW, height: hudH)
let hudPx = renderRGBA(hudCroppedCG, width: hudW, height: hudH)
let floorPx = renderRGBA(floorCG, width: hudW, height: hudH)
var outHudPx = [UInt8](repeating: 255, count: hudW * hudH * 4)

let glassMix: Float = 0.42
let tintMix: Float = 1.0 - glassMix
let tintR: Float = 18.0
let tintG: Float = 22.0
let tintB: Float = 30.0

for i in stride(from: 0, to: hudW * hudH * 4, by: 4) {
    // Authentic dark frosted-glass backing from actual sky/clouds/meadow behind the window
    let gR = Float(bgPx[i]) * glassMix + tintR * tintMix
    let gG = Float(bgPx[i + 1]) * glassMix + tintG * tintMix
    let gB = Float(bgPx[i + 2]) * glassMix + tintB * tintMix

    // Exact sRGB UI delta relative to the real screenshot's local dark-glass floor
    let hR = Float(hudPx[i])
    let hG = Float(hudPx[i + 1])
    let hB = Float(hudPx[i + 2])

    let fR = Float(floorPx[i])
    let fG = Float(floorPx[i + 1])
    let fB = Float(floorPx[i + 2])

    let dR = max(0.0, hR - fR)
    let dG = max(0.0, hG - fG)
    let dB = max(0.0, hB - fB)

    // Normalize lift against remaining headroom so pure white text stays crisp pure white
    // and colored dots/icons retain full saturation while empty glass interior stays pure blurred sky
    let lR = dR * (255.0 / max(80.0, 255.0 - fR))
    let lG = dG * (255.0 / max(80.0, 255.0 - fG))
    let lB = dB * (255.0 / max(80.0, 255.0 - fB))

    let maxLift = max(lR, max(lG, lB))
    if maxLift < 1.5 {
        outHudPx[i] = UInt8(min(255.0, max(0.0, gR)))
        outHudPx[i + 1] = UInt8(min(255.0, max(0.0, gG)))
        outHudPx[i + 2] = UInt8(min(255.0, max(0.0, gB)))
        outHudPx[i + 3] = 255
    } else {
        // Screen-like lift blended by pixel signal strength so text/pills/dividers stay crisp and vibrant
        let strength = min(1.0, maxLift / 22.0)
        // Slight luminance boost on mid-tone UI strokes & labels so muted text stays super legible over bright clouds
        let gain: Float = 1.18
        let sR = min(255.0, gR + lR * gain * (1.0 - gR / 255.0 * 0.42))
        let sG = min(255.0, gG + lG * gain * (1.0 - gG / 255.0 * 0.42))
        let sB = min(255.0, gB + lB * gain * (1.0 - gB / 255.0 * 0.42))

        // For crisp bright pixels (text, active Voice pill, colored icons), blend cleanly toward exact screenshot hue
        let cR = gR * (1.0 - strength) + sR * strength
        let cG = gG * (1.0 - strength) + sG * strength
        let cB = gB * (1.0 - strength) + sB * strength

        outHudPx[i] = UInt8(min(255.0, max(0.0, cR)))
        outHudPx[i + 1] = UInt8(min(255.0, max(0.0, cG)))
        outHudPx[i + 2] = UInt8(min(255.0, max(0.0, cB)))
        outHudPx[i + 3] = 255
    }
}

let hudFinalCG = makeCGImage(from: &outHudPx, width: hudW, height: hudH)

// 6. Render final 2400x1260 2x Retina canvas with CoreGraphics + AppKit vector typography
guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: canvasW,
    pixelsHigh: canvasH,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("Failed to create bitmap rep\n", stderr)
    exit(1)
}

NSGraphicsContext.saveGraphicsState()
let nsCtx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = nsCtx
let cg = nsCtx.cgContext
cg.interpolationQuality = .high

// Draw vivid sky & meadow backdrop
cg.draw(skyCG, in: CGRect(x: 0, y: 0, width: canvasW, height: canvasH))

// Soft localized deep-sky radial tint behind left brand typography
let leftColors = [
    CGColor(colorSpace: srgbSpace, components: [8.0 / 255.0, 34.0 / 255.0, 82.0 / 255.0, 0.24])!,
    CGColor(colorSpace: srgbSpace, components: [8.0 / 255.0, 34.0 / 255.0, 82.0 / 255.0, 0.08])!,
    CGColor(colorSpace: srgbSpace, components: [8.0 / 255.0, 34.0 / 255.0, 82.0 / 255.0, 0.0])!,
] as CFArray
let leftGrad = CGGradient(colorsSpace: srgbSpace, colors: leftColors, locations: [0.0, 0.55, 1.0])!
let leftCenter = CGPoint(x: 470, y: 740)
cg.drawRadialGradient(leftGrad, startCenter: leftCenter, startRadius: 0, endCenter: leftCenter, endRadius: 680, options: [.drawsBeforeStartLocation])

// Draw authentic soft macOS floating-window ambient drop shadow
let outerPath = CGPath(roundedRect: hudRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)
cg.saveGState()
cg.setShadow(
    offset: CGSize(width: 0, height: -20),
    blur: 52,
    color: CGColor(colorSpace: srgbSpace, components: [6.0 / 255.0, 18.0 / 255.0, 36.0 / 255.0, 0.34])!
)
cg.setFillColor(CGColor(colorSpace: srgbSpace, components: [12.0 / 255.0, 16.0 / 255.0, 22.0 / 255.0, 1.0])!)
cg.addPath(outerPath)
cg.fillPath()
cg.restoreGState()

// Draw translucent real Halo HUD clipped cleanly to native rounded corners
cg.saveGState()
cg.addPath(outerPath)
cg.clip()
cg.draw(hudFinalCG, in: hudRect)
cg.restoreGState()

// Razor-thin authentic macOS hairline rim (outer 0.5pt dark + inner 0.5pt specular glass rim)
cg.saveGState()
let outerStrokeRect = hudRect.insetBy(dx: 0.5, dy: 0.5)
let outerStrokePath = CGPath(roundedRect: outerStrokeRect, cornerWidth: cornerRadius - 0.5, cornerHeight: cornerRadius - 0.5, transform: nil)
cg.addPath(outerStrokePath)
cg.setStrokeColor(CGColor(colorSpace: srgbSpace, components: [0.0, 0.0, 0.0, 0.36])!)
cg.setLineWidth(1.0)
cg.strokePath()
cg.restoreGState()

cg.saveGState()
let innerStrokeRect = hudRect.insetBy(dx: 1.5, dy: 1.5)
let innerStrokePath = CGPath(roundedRect: innerStrokeRect, cornerWidth: cornerRadius - 1.5, cornerHeight: cornerRadius - 1.5, transform: nil)
cg.addPath(innerStrokePath)
cg.setStrokeColor(CGColor(colorSpace: srgbSpace, components: [1.0, 1.0, 1.0, 0.16])!)
cg.setLineWidth(1.0)
cg.strokePath()
cg.restoreGState()

// 7. Left-side crisp brand lockup positioned cleanly in clear deep-blue sky
let textShadow = NSShadow()
textShadow.shadowOffset = NSSize(width: 0, height: -5)
textShadow.shadowBlurRadius = 18
textShadow.shadowColor = NSColor(srgbRed: 8.0 / 255.0, green: 32.0 / 255.0, blue: 74.0 / 255.0, alpha: 0.38)

let brandX: CGFloat = 132
let titleTopY: CGFloat = 452
let titleCGY: CGFloat = CGFloat(canvasH) - titleTopY - 140

func drawHaloPointerMark(in ctx: CGContext, frame: CGRect, fill: CGColor) {
    let sx = frame.width / 24.0
    let sy = frame.height / 24.0
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: frame.minX + x * sx, y: frame.maxY - y * sy)
    }
    let path = CGMutablePath()
    path.move(to: pt(8.21, 13.34))
    path.addLine(to: pt(6.39, 6.90))
    path.addCurve(to: pt(6.89, 6.01), control1: pt(6.29, 6.51), control2: pt(6.51, 6.12))
    path.addCurve(to: pt(7.35, 6.03), control1: pt(7.04, 5.96), control2: pt(7.21, 5.97))
    path.addLine(to: pt(19.16, 10.73))
    path.addCurve(to: pt(19.56, 11.67), control1: pt(19.53, 10.88), control2: pt(19.71, 11.30))
    path.addCurve(to: pt(19.08, 12.09), control1: pt(19.48, 11.88), control2: pt(19.30, 12.03))
    path.addLine(to: pt(13.63, 13.60))
    path.addCurve(to: pt(13.26, 13.93), control1: pt(13.46, 13.65), control2: pt(13.33, 13.77))
    path.addLine(to: pt(11.20, 19.20))
    path.addCurve(to: pt(10.26, 19.60), control1: pt(11.05, 19.57), control2: pt(10.63, 19.75))
    path.addCurve(to: pt(9.83, 19.13), control1: pt(10.05, 19.52), control2: pt(9.89, 19.35))
    path.closeSubpath()

    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -5),
        blur: 18,
        color: CGColor(colorSpace: srgbSpace, components: [8.0 / 255.0, 32.0 / 255.0, 74.0 / 255.0, 0.36])!
    )
    ctx.setFillColor(fill)
    ctx.addPath(path)
    ctx.fillPath()
    ctx.restoreGState()
}

let pointerSize: CGFloat = 132
drawHaloPointerMark(
    in: cg,
    frame: CGRect(x: brandX - 18, y: titleCGY + 4, width: pointerSize, height: pointerSize),
    fill: CGColor(colorSpace: srgbSpace, components: [1, 1, 1, 1])!
)

let wordmarkAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 128, weight: .bold),
    .foregroundColor: NSColor.white,
    .kern: -4.2,
    .shadow: textShadow,
]
NSAttributedString(string: "Halo", attributes: wordmarkAttrs)
    .draw(at: NSPoint(x: brandX + 114, y: titleCGY - 8))

let subtitleAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 56, weight: .semibold),
    .foregroundColor: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.96),
    .kern: -1.6,
    .shadow: textShadow,
]
NSAttributedString(string: "Your Mac, in one line", attributes: subtitleAttrs)
    .draw(at: NSPoint(x: brandX, y: titleCGY - 96))

let metaAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 31, weight: .medium),
    .foregroundColor: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.88),
    .kern: -0.2,
    .shadow: textShadow,
]
NSAttributedString(string: "macOS · Local-first · Open Source", attributes: metaAttrs)
    .draw(at: NSPoint(x: brandX, y: titleCGY - 160))

NSGraphicsContext.restoreGraphicsState()

// 8. Downsample 2400x1260 -> exact 1200x630 sRGB JPEG (quality 0.92)
guard let fullCG = rep.cgImage else {
    fputs("Failed to finalize 2x bitmap\n", stderr)
    exit(1)
}

let lanczos = CIFilter(name: "CILanczosScaleTransform")!
lanczos.setValue(CIImage(cgImage: fullCG), forKey: kCIInputImageKey)
lanczos.setValue(Double(outW) / Double(canvasW), forKey: "inputScale")
lanczos.setValue(1.0, forKey: "inputAspectRatio")
let finalOutCI = clampCI(lanczos.outputImage!, minVal: 0.0, maxVal: 1.0)
    .cropped(to: CGRect(x: 0, y: 0, width: outW, height: outH))

do {
    try srgbCtx.writeJPEGRepresentation(
        of: finalOutCI,
        to: outWebUrl,
        colorSpace: srgbSpace,
        options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.92]
    )
    try? FileManager.default.removeItem(at: outDesktopUrl)
    try FileManager.default.copyItem(at: outWebUrl, to: outDesktopUrl)
} catch {
    fputs("Failed writing output: \(error)\n", stderr)
    exit(1)
}

print("OK: wrote \(outWebUrl.path) and \(outDesktopUrl.path)")
