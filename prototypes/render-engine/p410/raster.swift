// raster: render PDF pages to PNG with macOS CoreGraphics only (nothing installed).
//   raster FILE.pdf OUTDIR DPI [P1,P2,...]   -> OUTDIR/p<N>.png, the whole MediaBox, on white, sRGB
// Build: swiftc -O raster.swift -o WORK/raster
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
guard a.count >= 4, let doc = CGPDFDocument(URL(fileURLWithPath: a[1]) as CFURL), let dpi = Double(a[3]) else {
    FileHandle.standardError.write("usage: raster FILE.pdf OUTDIR DPI [pages]\n".data(using: .utf8)!); exit(2)
}
let out = URL(fileURLWithPath: a[2])
try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
let pages: [Int] = a.count > 4 ? a[4].split(separator: ",").compactMap { Int($0) } : Array(1...doc.numberOfPages)
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
for n in pages {
    guard let page = doc.page(at: n) else { continue }
    let box = page.getBoxRect(.mediaBox)
    let scale = dpi / 72.0
    let w = Int((box.width * scale).rounded()), h = Int((box.height * scale).rounded())
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: srgb,
                              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { exit(3) }
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.interpolationQuality = .none
    ctx.scaleBy(x: scale, y: scale)
    ctx.translateBy(x: -box.origin.x, y: -box.origin.y)
    ctx.drawPDFPage(page)
    let url = out.appendingPathComponent("p\(n).png")
    guard let img = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { exit(4) }
    CGImageDestinationAddImage(dest, img, nil)
    CGImageDestinationFinalize(dest)
}
