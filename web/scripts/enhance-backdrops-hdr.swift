import Foundation
import CoreImage
import ImageIO

struct Variant {
    let hdrOutput: String
    let pngOutput: String
    let targetWidth: Double
    let jpegQuality: Double
}

struct Job {
    let inputName: String
    let fallbackName: String
    let variants: [Variant]
    let vibrance: Double
    let saturation: Double
    let contrast: Double
    let brightness: Double
    let sharpenAmount: Double
    let hdrHeadroom: Double
    let highlightThreshold: Double
}

let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let visualsDir = cwd.appendingPathComponent("public/visuals")
let masterDir: URL = CommandLine.arguments.count > 1
    ? URL(fileURLWithPath: CommandLine.arguments[1])
    : visualsDir

let jobs: [Job] = [
    Job(
        inputName: "hero-sky-meadow-master.png",
        fallbackName: "hero-sky-meadow.webp",
        variants: [
            Variant(
                hdrOutput: "hero-sky-meadow-v5-hdr.jpg",
                pngOutput: "hero-sky-meadow-v5-p3.png",
                targetWidth: 2400,
                jpegQuality: 0.60
            ),
            Variant(
                hdrOutput: "hero-sky-meadow-v5-m-hdr.jpg",
                pngOutput: "hero-sky-meadow-v5-m-p3.png",
                targetWidth: 1200,
                jpegQuality: 0.62
            ),
        ],
        vibrance: 0.14,
        saturation: 1.06,
        contrast: 1.04,
        brightness: 0.0,
        sharpenAmount: 0.32,
        hdrHeadroom: 2.3,
        highlightThreshold: 0.56
    ),
    Job(
        inputName: "macos-sky-clouds-master.png",
        fallbackName: "macos-sky-clouds.webp",
        variants: [
            Variant(
                hdrOutput: "macos-sky-clouds-v5-hdr.jpg",
                pngOutput: "macos-sky-clouds-v5-p3.png",
                targetWidth: 2400,
                jpegQuality: 0.68
            ),
            Variant(
                hdrOutput: "macos-sky-clouds-v5-m-hdr.jpg",
                pngOutput: "macos-sky-clouds-v5-m-p3.png",
                targetWidth: 1200,
                jpegQuality: 0.68
            ),
        ],
        vibrance: 0.14,
        saturation: 1.06,
        contrast: 1.04,
        brightness: 0.0,
        sharpenAmount: 0.30,
        hdrHeadroom: 2.3,
        highlightThreshold: 0.56
    ),
    Job(
        inputName: "meadow-horizon-closing-master.png",
        fallbackName: "meadow-horizon-closing.webp",
        variants: [
            Variant(
                hdrOutput: "meadow-horizon-closing-v5-hdr.jpg",
                pngOutput: "meadow-horizon-closing-v5-p3.png",
                targetWidth: 2400,
                jpegQuality: 0.62
            ),
            Variant(
                hdrOutput: "meadow-horizon-closing-v5-m-hdr.jpg",
                pngOutput: "meadow-horizon-closing-v5-m-p3.png",
                targetWidth: 1200,
                jpegQuality: 0.64
            ),
        ],
        vibrance: 0.14,
        saturation: 1.06,
        contrast: 1.04,
        brightness: 0.0,
        sharpenAmount: 0.32,
        hdrHeadroom: 2.3,
        highlightThreshold: 0.56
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
    let lum = CIFilter(name: "CIColorMatrix")!
    lum.setValue(sdr, forKey: kCIInputImageKey)
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputRVector")
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputGVector")
    lum.setValue(CIVector(x: 0.22897, y: 0.69174, z: 0.07929, w: 0), forKey: "inputBVector")
    lum.setValue(CIVector(x: 0, y: 0, z: 0, w: 1), forKey: "inputAVector")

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
    let gamma = CIFilter(name: "CIGammaAdjust")!
    gamma.setValue(clamped, forKey: kCIInputImageKey)
    gamma.setValue(1.45, forKey: "inputPower")

    // Smooth the HDR illumination mask (standard UltraHDR practice):
    // eliminates high-frequency noise in the gain map for ~8x smaller auxiliary payload
    // while keeping base image sharpness untouched and preventing highlight haloing.
    let blur = CIFilter(name: "CIGaussianBlur")!
    blur.setValue(gamma.outputImage!.clampedToExtent(), forKey: kCIInputImageKey)
    blur.setValue(12.0, forKey: kCIInputRadiusKey)
    return blur.outputImage!.cropped(to: sdr.extent)
}

for job in jobs {
    let preferredUrl = masterDir.appendingPathComponent(job.inputName)
    let inputUrl = FileManager.default.fileExists(atPath: preferredUrl.path)
        ? preferredUrl
        : visualsDir.appendingPathComponent(job.fallbackName)

    guard let raw = CIImage(contentsOf: inputUrl) else {
        fputs("Failed to load \(inputUrl.path)\n", stderr)
        exit(1)
    }

    for variant in job.variants {
        let hdrUrl = visualsDir.appendingPathComponent(variant.hdrOutput)
        let pngUrl = visualsDir.appendingPathComponent(variant.pngOutput)

        // 1. High-fidelity Lanczos scaling to responsive target width
        let scale = variant.targetWidth / raw.extent.width
        let lanczos = CIFilter(name: "CILanczosScaleTransform")!
        lanczos.setValue(raw, forKey: kCIInputImageKey)
        lanczos.setValue(scale, forKey: "inputScale")
        lanczos.setValue(1.0, forKey: "inputAspectRatio")
        let targetW = Int(round(raw.extent.width * scale))
        let targetH = Int(round(raw.extent.height * scale))
        let targetExtent = CGRect(x: 0, y: 0, width: targetW, height: targetH)
        let scaled = lanczos.outputImage!.cropped(to: targetExtent)

        // 2. Subtle optical micro-sharpness (zero haloing)
        let sharpen = CIFilter(name: "CISharpenLuminance")!
        sharpen.setValue(scaled, forKey: kCIInputImageKey)
        sharpen.setValue(job.sharpenAmount, forKey: "inputSharpness")
        sharpen.setValue(1.0, forKey: "inputRadius")

        // 3. Natural vivid Display P3 polish
        let vib = CIFilter(name: "CIVibrance")!
        vib.setValue(sharpen.outputImage!, forKey: kCIInputImageKey)
        vib.setValue(job.vibrance, forKey: "inputAmount")

        let cc = CIFilter(name: "CIColorControls")!
        cc.setValue(vib.outputImage!, forKey: kCIInputImageKey)
        cc.setValue(job.saturation, forKey: kCIInputSaturationKey)
        cc.setValue(job.contrast, forKey: kCIInputContrastKey)
        cc.setValue(job.brightness, forKey: kCIInputBrightnessKey)

        let sdr = clamp(cc.outputImage!, minVal: 0.0, maxVal: 1.0).cropped(to: targetExtent)

        // 4. Extended-linear Display P3 HDR image (headroom up to 2.3x SDR white)
        let boosted = CIFilter(name: "CIColorMatrix")!
        boosted.setValue(sdr, forKey: kCIInputImageKey)
        boosted.setValue(CIVector(x: job.hdrHeadroom, y: 0, z: 0, w: 0), forKey: "inputRVector")
        boosted.setValue(CIVector(x: 0, y: job.hdrHeadroom, z: 0, w: 0), forKey: "inputGVector")
        boosted.setValue(CIVector(x: 0, y: 0, z: job.hdrHeadroom, w: 0), forKey: "inputBVector")
        boosted.setValue(CIVector(x: 0, y: 0, z: 0, w: 1), forKey: "inputAVector")

        let mask = makeGainMask(from: sdr, threshold: job.highlightThreshold)

        let blend = CIFilter(name: "CIBlendWithMask")!
        blend.setValue(sdr, forKey: kCIInputBackgroundImageKey)
        blend.setValue(boosted.outputImage!.cropped(to: targetExtent), forKey: kCIInputImageKey)
        blend.setValue(mask, forKey: kCIInputMaskImageKey)
        let hdr = blend.outputImage!.cropped(to: targetExtent)

        do {
            try ctx.writeJPEGRepresentation(
                of: sdr,
                to: hdrUrl,
                colorSpace: displayP3,
                options: [
                    CIImageRepresentationOption.hdrImage: hdr,
                    kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: variant.jpegQuality,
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
            fputs("Failed writing outputs for \(variant.hdrOutput): \(error)\n", stderr)
            exit(1)
        }

        if let src = CGImageSourceCreateWithURL(hdrUrl as CFURL, nil) {
            let isoAux = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, kCGImageAuxiliaryDataTypeISOGainMap)
            let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
            let w = props?[kCGImagePropertyPixelWidth] ?? 0
            let h = props?[kCGImagePropertyPixelHeight] ?? 0
            let colorModel = props?[kCGImagePropertyProfileName] ?? "unknown"
            let size = (try? FileManager.default.attributesOfItem(atPath: hdrUrl.path)[.size] as? Int) ?? 0
            print("OK \(variant.hdrOutput): \(w)x\(h), \(size / 1024)KB, q=\(variant.jpegQuality), profile=\(colorModel), isoGainMap=\(isoAux != nil), src=\(inputUrl.lastPathComponent)")
        }
    }
}
