// 画 Mac 安装包（dmg）窗口的背景图。改文字或位置后重新运行：
//   swift src-tauri/dmg/make-background.swift src-tauri/dmg/background.png
// 输出 1280×840 像素、144 dpi 的图，在 640×420 的窗口里按高清屏显示。
// 位置要和 tauri.conf.json 的 bundle.macOS.dmg 对上：软件图标中心 (170, 115)，应用程序文件夹中心 (470, 115)。
// 内容都放在上方 300 点以内：访达开着标签页栏、路径栏时，窗口下部会被挡住。
// 颜色取自 src/style.css：--bg、--fg、--fg-strong、--line-strong、--warn-bg、--attention。
import AppKit

let width = 640.0, height = 420.0, scale = 2.0
func color(_ hex: UInt32) -> NSColor {
  NSColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
          blue: CGFloat(hex & 0xff) / 255, alpha: 1)
}
let bg = color(0xf4f5f7), fg = color(0x2a3140), strong = color(0x12161f), arrow = color(0xd3d7df)
let warnBg = color(0xfff5e8), attention = color(0xf59e0b)

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width * scale), pixelsHigh: Int(height * scale),
                           bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                           colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
rep.size = NSSize(width: width, height: height)  // 点尺寸 = 640×400，像素是两倍
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
// 坐标翻成左上角为原点，和 Finder 的图标位置一致
let ctx = NSGraphicsContext.current!.cgContext
ctx.translateBy(x: 0, y: height)
ctx.scaleBy(x: 1, y: -1)

bg.setFill()
NSRect(x: 0, y: 0, width: width, height: height).fill()

// 两个图标之间的箭头
let path = NSBezierPath()
path.lineWidth = 3
path.lineCapStyle = .round
path.lineJoinStyle = .round
path.move(to: NSPoint(x: 268, y: 115)); path.line(to: NSPoint(x: 372, y: 115))
path.move(to: NSPoint(x: 358, y: 103)); path.line(to: NSPoint(x: 372, y: 115)); path.line(to: NSPoint(x: 358, y: 127))
arrow.setStroke()
path.stroke()

func text(_ s: String, size: CGFloat, weight: NSFont.Weight, color: NSColor, y: CGFloat) {
  let para = NSMutableParagraphStyle()
  para.alignment = .center
  let font = NSFont(name: weight == .regular ? "PingFangSC-Regular" : "PingFangSC-Medium", size: size)
    ?? NSFont.systemFont(ofSize: size, weight: weight)
  let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: para]
  // 画字前把坐标翻回去，否则字是倒的
  NSGraphicsContext.saveGraphicsState()
  ctx.translateBy(x: 0, y: y + size * 1.5)
  ctx.scaleBy(x: 1, y: -1)
  (s as NSString).draw(in: NSRect(x: 0, y: 0, width: width, height: size * 1.5), withAttributes: attrs)
  NSGraphicsContext.restoreGraphicsState()
}

// 底部提醒卡片：没有苹果认证，第一次打开会被系统拦住，这是用户最可能卡住的地方，所以放大加深
let cardRect = NSRect(x: 40, y: 222, width: width - 80, height: 74)
warnBg.setFill()
NSBezierPath(roundedRect: cardRect, xRadius: 12, yRadius: 12).fill()
text("第一次打开被拦住时", size: 16, weight: .medium, color: strong, y: 233)
text("打开「系统设置」→「隐私与安全性」，往下拉，点「仍要打开」", size: 13, weight: .regular, color: fg, y: 262)
// 标题左边的提醒小点
let titleWidth = ("第一次打开被拦住时" as NSString).size(withAttributes: [.font: NSFont(name: "PingFangSC-Medium", size: 16)!]).width
attention.setFill()
NSBezierPath(ovalIn: NSRect(x: width / 2 - titleWidth / 2 - 16, y: 233 + 12 - 4, width: 8, height: 8)).fill()

NSGraphicsContext.restoreGraphicsState()
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "background.png"
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
