// pdftool: read a PDF with macOS PDFKit / CoreGraphics only (nothing installed).
//   pdftool info FILE.pdf               -> JSON: pages, page boxes of pages 1..3 and the last,
//                                          fonts (BaseFont), image streams (filter, size), viewer direction
//   pdftool png FILE.pdf OUTDIR DPI P1,P2,...  -> OUTDIR/p<N>.png for each page N
//   pdftool imgpages FILE.pdf WIDTH     -> the pages that draw an image WIDTH pixels wide (e.g. 2067: openers)
// Build: swiftc -O tools/pdftool.swift -o WORK/pdftool
import Foundation
import PDFKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

func box(_ d: CGPDFDictionaryRef, _ key: String) -> [Double]? {
    var arr: CGPDFArrayRef?
    guard CGPDFDictionaryGetArray(d, key, &arr), let a = arr else { return nil }
    var out: [Double] = []
    for i in 0..<CGPDFArrayGetCount(a) {
        var r: CGPDFReal = 0
        if CGPDFArrayGetNumber(a, i, &r) { out.append(Double(r)) }
    }
    return out
}

func name(_ d: CGPDFDictionaryRef, _ key: String) -> String? {
    var p: UnsafePointer<Int8>?
    guard CGPDFDictionaryGetName(d, key, &p), let s = p else { return nil }
    return String(cString: s)
}

func int(_ d: CGPDFDictionaryRef, _ key: String) -> Int? {
    var v: CGPDFInteger = 0
    return CGPDFDictionaryGetInteger(d, key, &v) ? Int(v) : nil
}

var fonts = Set<String>()
var images: [String: Int] = [:]   // "filter WxH bytes" -> count of pages using it (shared streams counted per use)
var imageKeys = Set<String>()

func scanResources(_ res: CGPDFDictionaryRef, depth: Int = 0) {
    if depth > 4 { return }
    var fd: CGPDFDictionaryRef?
    if CGPDFDictionaryGetDictionary(res, "Font", &fd), let f = fd {
        CGPDFDictionaryApplyBlock(f, { _, obj, _ in
            var dict: CGPDFDictionaryRef?
            if CGPDFObjectGetValue(obj, .dictionary, &dict), let d = dict, let b = name(d, "BaseFont") { fonts.insert(b) }
            return true
        }, nil)
    }
    var xd: CGPDFDictionaryRef?
    if CGPDFDictionaryGetDictionary(res, "XObject", &xd), let x = xd {
        CGPDFDictionaryApplyBlock(x, { _, obj, _ in
            var st: CGPDFStreamRef?
            if CGPDFObjectGetValue(obj, .stream, &st), let s = st, let d = CGPDFStreamGetDictionary(s) {
                let sub = name(d, "Subtype") ?? "?"
                if sub == "Image" {
                    var filter = name(d, "Filter") ?? ""
                    if filter.isEmpty {
                        var fa: CGPDFArrayRef?
                        if CGPDFDictionaryGetArray(d, "Filter", &fa), let a = fa {
                            var p: UnsafePointer<Int8>?
                            if CGPDFArrayGetName(a, 0, &p), let n = p { filter = String(cString: n) }
                        }
                    }
                    let key = "\(filter.isEmpty ? "none" : filter) \(int(d, "Width") ?? 0)x\(int(d, "Height") ?? 0) len=\(int(d, "Length") ?? -1)"
                    images[key, default: 0] += 1
                    imageKeys.insert(key)
                } else if sub == "Form" {
                    var r2: CGPDFDictionaryRef?
                    if CGPDFDictionaryGetDictionary(d, "Resources", &r2), let rr = r2 { scanResources(rr, depth: depth + 1) }
                }
            }
            return true
        }, nil)
    }
}

let args = CommandLine.arguments
guard args.count >= 3, let doc = CGPDFDocument(URL(fileURLWithPath: args[2]) as CFURL) else {
    FileHandle.standardError.write("usage: pdftool info|png FILE ...\n".data(using: .utf8)!); exit(2)
}
let n = doc.numberOfPages

if args[1] == "info" {
    var pages: [[String: Any]] = []
    for i in 1...n {
        guard let pg = doc.page(at: i), let d = pg.dictionary else { continue }
        var res: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(d, "Resources", &res), let r = res { scanResources(r) }
        if i <= 3 || i == n {
            var e: [String: Any] = ["page": i]
            for k in ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"] { if let b = box(d, k) { e[k] = b } }
            pages.append(e)
        }
    }
    var direction = "none"
    if let cat = doc.catalog {
        var vp: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(cat, "ViewerPreferences", &vp), let v = vp { direction = name(v, "Direction") ?? "none" }
    }
    let byFilter = Dictionary(grouping: imageKeys, by: { String($0.split(separator: " ")[0]) }).mapValues { $0.count }
    let out: [String: Any] = ["pages": n, "boxes": pages, "fonts": fonts.sorted(),
                              "image_streams_distinct": imageKeys.count, "image_streams_by_filter": byFilter,
                              "image_examples": Array(imageKeys.sorted().prefix(4)), "viewer_direction": direction]
    let data = try! JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
    print(String(data: data, encoding: .utf8)!)
} else if args[1] == "imgpages" {
    var hits: [Int] = []
    for i in 1...n {
        guard let pg = doc.page(at: i), let d = pg.dictionary else { continue }
        images = [:]
        var res: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(d, "Resources", &res), let r = res { scanResources(r) }
        if images.keys.contains(where: { $0.contains(" \(args[3])x") }) { hits.append(i) }
    }
    print(hits.map(String.init).joined(separator: ","))
} else if args[1] == "png" {
    let outDir = args[3], dpi = Double(args[4])!
    let want = args[5].split(separator: ",").compactMap { Int($0) }
    for p in want where p >= 1 && p <= n {
        guard let pg = doc.page(at: p) else { continue }
        let mb = pg.getBoxRect(.mediaBox)
        let w = Int(mb.width * dpi / 72), h = Int(mb.height * dpi / 72)
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.scaleBy(x: CGFloat(dpi / 72), y: CGFloat(dpi / 72))
        ctx.translateBy(x: -mb.origin.x, y: -mb.origin.y)
        ctx.drawPDFPage(pg)
        let url = URL(fileURLWithPath: "\(outDir)/p\(p).png") as CFURL
        let dst = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dst, ctx.makeImage()!, nil); CGImageDestinationFinalize(dst)
    }
}
