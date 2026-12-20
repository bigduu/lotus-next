import AppKit
import PDFKit

// Only a single supplied document, no path handling or interactive annotations.
guard CommandLine.arguments.count == 2, let index = Int(CommandLine.arguments[1]), index >= 0 else {
  exit(1)
}
let input = FileHandle.standardInput.readDataToEndOfFile()
guard input.count <= 32 * 1024 * 1024,
  let data = Data(base64Encoded: input), data.count <= 24 * 1024 * 1024,
  let doc = PDFDocument(data: data), !doc.isLocked, index < doc.pageCount,
  let page = doc.page(at: index)
else { exit(2) }
let bounds = page.bounds(for: .cropBox)
guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else {
  exit(3)
}
let scale = 1800 / max(bounds.width, bounds.height)
let image = page.thumbnail(
  of: NSSize(width: bounds.width * scale, height: bounds.height * scale), for: .cropBox)
guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
  let jpg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.92]),
  jpg.count <= 5_000_000
else { exit(4) }
print("\(doc.pageCount):\(jpg.base64EncodedString())")
