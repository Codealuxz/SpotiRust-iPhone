import SwiftUI
import UIKit

// Même calcul que theme.js sur l'iPhone : la couleur vive la plus présente, éclaircie pour rester lisible sur fond noir.
enum CoverAccent {
    private static let sample = 32
    private static let bucketShift: UInt32 = 5
    private static let minBrightness = 0.18
    private static let minLightness = 0.6
    private static let maxLightness = 0.78
    private static let minSaturation = 0.45

    static func of(_ image: UIImage) -> Color? {
        guard let cgImage = image.cgImage else { return nil }
        let side = sample
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        guard let context = CGContext(data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: side, height: side))

        var buckets: [UInt32: (r: Double, g: Double, b: Double, count: Double)] = [:]
        for offset in stride(from: 0, to: pixels.count, by: 4) {
            let r = UInt32(pixels[offset]), g = UInt32(pixels[offset + 1]), b = UInt32(pixels[offset + 2])
            let key = ((r >> bucketShift) << 10) | ((g >> bucketShift) << 5) | (b >> bucketShift)
            var bucket = buckets[key] ?? (0, 0, 0, 0)
            bucket.r += Double(r); bucket.g += Double(g); bucket.b += Double(b); bucket.count += 1
            buckets[key] = bucket
        }
        let lit = buckets.values.compactMap { bucket -> (channels: [Double], count: Double, saturation: Double)? in
            let channels = [bucket.r, bucket.g, bucket.b].map { $0 / bucket.count / 255 }
            let high = channels.max() ?? 0
            guard high >= minBrightness else { return nil }
            return (channels, bucket.count, high > 0 ? (high - (channels.min() ?? 0)) / high : 0)
        }
        guard let vivid = lit.max(by: { $0.count * $0.saturation * $0.saturation < $1.count * $1.saturation * $1.saturation }) else { return nil }
        if vivid.saturation < 0.12 { return .white }
        let (hue, saturation, lightness) = hsl(vivid.channels)
        return Color(hue: hue, saturation: max(saturation, minSaturation), lightness: min(max(lightness, minLightness), maxLightness))
    }

    private static func hsl(_ c: [Double]) -> (Double, Double, Double) {
        let high = c.max() ?? 0, low = c.min() ?? 0
        let lightness = (high + low) / 2
        guard high != low else { return (0, 0, lightness) }
        let delta = high - low
        let saturation = lightness > 0.5 ? delta / (2 - high - low) : delta / (high + low)
        var hue: Double
        if high == c[0] { hue = (c[1] - c[2]) / delta + (c[1] < c[2] ? 6 : 0) }
        else if high == c[1] { hue = (c[2] - c[0]) / delta + 2 }
        else { hue = (c[0] - c[1]) / delta + 4 }
        return (hue / 6, saturation, lightness)
    }
}

extension Color {
    init(hue: Double, saturation: Double, lightness: Double) {
        let value = lightness + saturation * min(lightness, 1 - lightness)
        let hsvSaturation = value == 0 ? 0 : 2 * (1 - lightness / value)
        self.init(hue: hue, saturation: hsvSaturation, brightness: value)
    }
}
