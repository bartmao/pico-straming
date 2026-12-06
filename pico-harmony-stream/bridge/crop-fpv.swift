import Foundation
import AVFoundation
import CoreImage

guard CommandLine.arguments.count >= 3 else {
    fputs("Usage: crop-fpv <input.mp4> <output.mp4>\n", stderr)
    exit(1)
}

let inputURL = URL(fileURLWithPath: CommandLine.arguments[1])
let outputURL = URL(fileURLWithPath: CommandLine.arguments[2])

try? FileManager.default.removeItem(at: outputURL)

let asset = AVURLAsset(url: inputURL)
guard let track = asset.tracks(withMediaType: .video).first else {
    fputs("No video track found\n", stderr)
    exit(2)
}

let size = track.naturalSize
let halfW = size.width / 2.0
// Crop center 80% of left eye to match first-person view without circular VR lens black borders
let cropW = floor((halfW * 0.80) / 2.0) * 2.0
let cropH = floor((size.height * 0.80) / 2.0) * 2.0
let cropX = floor((halfW - cropW) / 2.0)
let cropY = floor((size.height - cropH) / 2.0)
let cropRect = CGRect(x: cropX, y: cropY, width: cropW, height: cropH)

let composition = AVMutableVideoComposition(asset: asset) { request in
    let source = request.sourceImage
    let cropped = source
        .cropped(to: cropRect)
        .transformed(by: CGAffineTransform(translationX: -cropRect.origin.x, y: -cropRect.origin.y))
    request.finish(with: cropped, context: nil)
}
composition.renderSize = CGSize(width: cropW, height: cropH)
composition.frameDuration = CMTime(value: 1, timescale: 30)

guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetHighestQuality) else {
    fputs("Failed to create AVAssetExportSession\n", stderr)
    exit(3)
}

exporter.outputURL = outputURL
exporter.outputFileType = .mp4
exporter.videoComposition = composition
exporter.shouldOptimizeForNetworkUse = true

let sema = DispatchSemaphore(value: 0)
exporter.exportAsynchronously {
    sema.signal()
}
sema.wait()

if exporter.status == .completed {
    print("OK \(Int(cropW))x\(Int(cropH))")
    exit(0)
} else {
    fputs("Export failed: \(exporter.error?.localizedDescription ?? "unknown")\n", stderr)
    exit(4)
}
