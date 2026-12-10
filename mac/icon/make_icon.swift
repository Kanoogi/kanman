// Draws KanMan's app icon at 1024 px: a blue-to-violet rounded square with three stacked release
// cards (Production, Test, Preview), the front one carrying a "K". Usage: swift make_icon.swift out.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon-1024.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext

// The macOS icon grid: an 824 px rounded square centred in 1024, corner radius ~185.
let inset: CGFloat = 100
let body = CGRect(x: inset, y: inset, width: size - 2 * inset, height: size - 2 * inset)
let squircle = CGPath(roundedRect: body, cornerWidth: 185, cornerHeight: 185, transform: nil)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: NSColor.black.withAlphaComponent(0.35).cgColor)
ctx.addPath(squircle); ctx.setFillColor(NSColor.black.cgColor); ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(squircle); ctx.clip()
let colors = [NSColor(srgbRed: 0.16, green: 0.62, blue: 0.98, alpha: 1).cgColor,
              NSColor(srgbRed: 0.38, green: 0.27, blue: 0.93, alpha: 1).cgColor,
              NSColor(srgbRed: 0.23, green: 0.12, blue: 0.55, alpha: 1).cgColor] as CFArray
let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 0.55, 1])!
ctx.drawLinearGradient(grad, start: CGPoint(x: body.minX, y: body.maxY), end: CGPoint(x: body.maxX, y: body.minY), options: [])

// Three cards, back to front: each a little lower, wider and more opaque.
func card(_ r: CGRect, alpha: CGFloat, shadow: Bool) {
    let p = CGPath(roundedRect: r, cornerWidth: 56, cornerHeight: 56, transform: nil)
    ctx.saveGState()
    if shadow { ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: NSColor.black.withAlphaComponent(0.30).cgColor) }
    ctx.addPath(p); ctx.setFillColor(NSColor.white.withAlphaComponent(alpha).cgColor); ctx.fillPath()
    ctx.restoreGState()
}
card(CGRect(x: 330, y: 610, width: 364, height: 150), alpha: 0.35, shadow: false)
card(CGRect(x: 290, y: 545, width: 444, height: 170), alpha: 0.6, shadow: true)
let front = CGRect(x: 240, y: 230, width: 544, height: 380)
card(front, alpha: 1, shadow: true)

// The "K" on the front card, in the gradient's deep violet.
let font = NSFont.systemFont(ofSize: 300, weight: .heavy)
let k = NSAttributedString(string: "K", attributes: [.font: font, .foregroundColor: NSColor(srgbRed: 0.30, green: 0.20, blue: 0.80, alpha: 1)])
let ks = k.size()
k.draw(at: CGPoint(x: front.midX - ks.width / 2, y: front.midY - ks.height / 2 + 6))
ctx.restoreGState()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
