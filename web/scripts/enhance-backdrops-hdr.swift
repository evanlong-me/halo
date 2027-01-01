import Foundation
import CoreImage
import ImageIO

struct Job {
    let input: String
    let hdrOutput: String
    let pngOutput: String
    let vibrance: Double
    let saturation: Double
    let contrast: Double
    let brightness: Double
    let shadowAmount: Double
    let highlightAmount: Double
    let hdrHeadroom: Double
    let highlightThreshold: Double
}

let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let visualsDir = cwd.appendingPathComponent("public/visuals")

let jobs: [Job] = [
    Job(
        input: "hero-sky-meadow.webp",
        hdrOutput: "hero-sky-meadow-v3-hdr.jpg",
        pngOutput: "hero-sky-meadow-v3-p3.png",
        vibrance: 0.30,
        saturation: 1.18,
        contrast: 1.06,
        brightness: 0.004,
        shadowAmount: 0.05,
        highlightAmount: 0.97,
        hdrHeadroom: 2.2,
        highlightThreshold: 0.56
    ),
    Job(
        input: "macos-sky-clouds.webp",
        hdrOutput: "macos-sky-clouds-v3-hdr.jpg",
        pngOutput: "macos-sky-clouds-v3-p3.png",
        vibrance: 0.30,
        saturation: 1.18,
        contrast: 1.06,
        brightness: 0.004,
        shadowAmount: 0.05,
        highlightAmount: 0.97,
        hdrHeadroom: 2.2,
        highlightThreshold: 0.56
    ),
    Job(
        input: "meadow-horizon-closing.webp",
        hdrOutput: "meadow-horizon-closing-v3-hdr.jpg",
        pngOutput: "meadow-horizon-closing-v3-p3.png",
        vibrance: 0.42,
        saturation: 1.30,
        contrast: 1.09,
        brightness: 0.004,
        shadowAmount: 0.04,
        highlightAmount: 0.96,
        hdrHeadroom: 2.2,
        highlightThreshold: 0.54
    ),
]

guard let workingSpace = CGColorSpace(name: CGColorSpace.extendedLinearDisplayP3),
      let displayP3 = CGColorSpace(name: CGColorSpace.displayP3) else {
    fputs("Failed to initialize Display P3 color spaces\n", stderr)
    exit(1)
}

let ctx = CIContext(options: [
    .workingColorSpace: workingSpace,
    .outputColorSpace: displayP3,
    .useSoftwareRenderer: false,
])

func clamp(_ img: CIImage, minVal: Double = 0.0, maxVal: Double = 1.0) -> CIImage {
    let f = CIFilter(name: "CIColorClamp")!
    f.setValue(img, forKey: kCIInputImageKey)
    f.setValue(CIVector(x: minVal, y: minVal, z: minVal, w: 0.0), forKey: "inputMinComponents")
    f.setValue(CIVector(x: maxVal, y: maxVal, z: maxVal, w: 1.0), forKey: "inputMaxComponents")
    return f.outputImage!
}

func makeGainMask(from sdr: CIImage, threshold: Double) -> CIImage {
    // Convert linear Display P3 RGB to scalar luminance
    let lum = CIFilter(name: "CIColorMatrix")!
    lum.setValue(sdr, forKey: kCIInputImageKey)
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputRVector")
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputGVector")
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputBVector")
    lum.setValue(CIVector(x: 0, y: 0, z: 0, w: 1), forKey: "inputAVector")

    // Remap [threshold, 1.0] -> [0.0, 1.0] smoothly
    let span = max(0.05, 1.0 - threshold)
    let slope = 1.0 / span
    let bias = -threshold * slope

    let remap = CIFilter(name: "CIColorMatrix")!
    remap.setValue(lum.outputImage!, forKey: kCIInputImageKey)
    remap.setValue(CIVector(x: slope, y: 0, z: 0, w: 0), forKey: "inputRVector")
    remap.setValue(CIVector(x: 0, y: slope, z: 0, w: 0), forKey: "inputGVector")
    remap.setValue(CIVector(x: 0, y: 0, z: slope, w: 0), forKey: "inputBVector")
    remap.setValue(CIVector(x: bias, y: bias, z: bias, w: 0), forKey: "inputBiasVector")

    let clamped = clamp(remap.outputImage!, minVal: 0.0, maxVal: 1.0)
    // Apply gentle gamma curve so only true sunlit highlights hit maximum headroom
    let gamma = CIFilter(name: "CIGammaAdjust")!
    gamma.setValue(clamped, forKey: kCIInputImageKey)
    gamma.setValue(1.45, forKey: "inputPower")
    return gamma.outputImage!
}

for job in jobs {
    let inputUrl = visualsDir.appendingPathComponent(job.input)
    let hdrUrl = visualsDir.appendingPathComponent(job.hdrOutput)
    let pngUrl = visualsDir.appendingPathComponent(job.pngOutput)

    guard let raw = CIImage(contentsOf: inputUrl) else {
        fputs("Failed to load \(inputUrl.path)\n", stderr)
        exit(1)
    }

    // 1. Subtle shadow/highlight clarity balance
    let hsa = CIFilter(name: "CIHighlightShadowAdjust")!
    hsa.setValue(raw, forKey: kCIInputImageKey)
    hsa.setValue(job.shadowAmount, forKey: "inputShadowAmount")
    hsa.setValue(job.highlightAmount, forKey: "inputHighlightAmount")

    // 2. Vibrance boost for crisp, non-muddy sky & foliage
    let vib = CIFilter(name: "CIVibrance")!
    vib.setValue(hsa.outputImage!, forKey: kCIInputImageKey)
    vib.setValue(job.vibrance, forKey: "inputAmount")

    // 3. Maximum vivid saturation + luminous contrast
    let cc = CIFilter(name: "CIColorControls")!
    cc.setValue(vib.outputImage!, forKey: kCIInputImageKey)
    cc.setValue(job.saturation, forKey: kCIInputSaturationKey)
    cc.setValue(job.contrast, forKey: kCIInputContrastKey)
    cc.setValue(job.brightness, forKey: kCIInputBrightnessKey)

    let sdr = clamp(cc.outputImage!, minVal: 0.0, maxVal: 1.0).cropped(to: raw.extent)

    // 4. Construct extended-linear Display P3 HDR image (headroom up to 2.8x SDR white)
    let boosted = CIFilter(name: "CIColorMatrix")!
    boosted.setValue(sdr, forKey: kCIInputImageKey)
    boosted.setValue(CIVector(x: job.hdrHeadroom, y: 0, z: 0, w: 0), forKey: "inputRVector")
    boosted.setValue(CIVector(x: 0, y: job.hdrHeadroom, z: 0, w: 0), forKey: "inputGVector")
    boosted.setValue(CIVector(x: 0, y: 0, z: job.hdrHeadroom, w: 0), forKey: "inputBVector")
    boosted.setValue(CIVector(x: 0, y: 0, z: 0, w: 1), forKey: "inputAVector")

    let mask = makeGainMask(from: sdr, threshold: job.highlightThreshold)

    let blend = CIFilter(name: "CIBlendWithMask")!
    blend.setValue(sdr, forKey: kCIInputBackgroundImageKey)
    blend.setValue(boosted.outputImage!.cropped(to: raw.extent), forKey: kCIInputImageKey)
    blend.setValue(mask, forKey: kCIInputMaskImageKey)
    let hdr = blend.outputImage!.cropped(to: raw.extent)

    // 5. Export true HDR Gain Map JPEG (ISO 21496-1 / Apple Gain Map)
    do {
        try ctx.writeJPEGRepresentation(
            of: sdr,
            to: hdrUrl,
            colorSpace: displayP3,
            options: [
                CIImageRepresentationOption.hdrImage: hdr,
                kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.88,
            ]
        )
        try ctx.writePNGRepresentation(
            of: sdr,
            to: pngUrl,
            format: .RGBA8,
            colorSpace: displayP3,
            options: [:]
        )
    } catch {
        fputs("Failed writing outputs for \(job.input): \(error)\n", stderr)
        exit(1)
    }

    // Verify ISO 21496-1 HDR gain map exists
    if let src = CGImageSourceCreateWithURL(hdrUrl as CFURL, nil) {
        let isoAux = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, kCGImageAuxiliaryDataTypeISOGainMap)
        let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
        let w = props?[kCGImagePropertyPixelWidth] ?? 0
        let h = props?[kCGImagePropertyPixelHeight] ?? 0
        let colorModel = props?[kCGImagePropertyProfileName] ?? "unknown"
        print("OK \(job.hdrOutput): \(w)x\(h), profile=\(colorModel), isoGainMap=\(isoAux != nil)")
    }
}
