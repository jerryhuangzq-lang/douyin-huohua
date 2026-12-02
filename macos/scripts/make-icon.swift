// Draws the app icon and writes macos/Resources/AppIcon.icns.
// Run: swift macos/scripts/make-icon.swift   (needs iconutil, ships with macOS)
import AppKit

let macosDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("AppIcon.iconset")
try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)

func render(_ px: Int) -> Data {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    // macOS icon grid: 1024 canvas, 824 body inset 100, corner radius ~185.
    let inset = s * 100 / 1024
    let body = NSRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let radius = body.width * 0.225
    let path = NSBezierPath(roundedRect: body, xRadius: radius, yRadius: radius)

    let shadow = NSShadow()
    shadow.shadowColor = .black.withAlphaComponent(0.28)
    shadow.shadowBlurRadius = s * 0.02
    shadow.shadowOffset = NSSize(width: 0, height: -s * 0.01)
    NSGraphicsContext.saveGraphicsState()
    shadow.set()
    NSColor.black.setFill()
    path.fill()
    NSGraphicsContext.restoreGraphicsState()

    NSGraphicsContext.saveGraphicsState()
    path.addClip()
    NSGradient(colors: [
        NSColor(srgbRed: 1.00, green: 0.62, blue: 0.18, alpha: 1),
        NSColor(srgbRed: 1.00, green: 0.33, blue: 0.20, alpha: 1),
        NSColor(srgbRed: 0.93, green: 0.18, blue: 0.36, alpha: 1),
    ])!.draw(in: body, angle: -90)
    // Soft top highlight.
    NSGradient(colors: [.white.withAlphaComponent(0.22), .white.withAlphaComponent(0)])!
        .draw(in: NSRect(x: body.minX, y: body.midY, width: body.width, height: body.height / 2), angle: -90)

    let config = NSImage.SymbolConfiguration(pointSize: body.width * 0.56, weight: .regular)
        .applying(.init(paletteColors: [.white]))
    if let flame = NSImage(systemSymbolName: "flame.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(config) {
        let size = flame.size
        let rect = NSRect(x: body.midX - size.width / 2, y: body.midY - size.height / 2 - body.height * 0.02,
                          width: size.width, height: size.height)
        let glow = NSShadow()
        glow.shadowColor = NSColor(srgbRed: 0.55, green: 0.05, blue: 0.10, alpha: 0.35)
        glow.shadowBlurRadius = s * 0.03
        glow.shadowOffset = NSSize(width: 0, height: -s * 0.012)
        glow.set()
        flame.draw(in: rect)
    }
    NSGraphicsContext.restoreGraphicsState()

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

for base in [16, 32, 128, 256, 512] {
    try render(base).write(to: iconset.appendingPathComponent("icon_\(base)x\(base).png"))
    try render(base * 2).write(to: iconset.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
}
let out = macosDir.appendingPathComponent("Resources/AppIcon.icns")
let task = Process()
task.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
task.arguments = ["-c", "icns", iconset.path, "-o", out.path]
try task.run()
task.waitUntilExit()
guard task.terminationStatus == 0 else { fatalError("iconutil failed") }
try render(1024).write(to: macosDir.appendingPathComponent("Resources/AppIcon-preview.png"))
print(out.path)
