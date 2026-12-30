// The Mac desk test (VW-1283): start Node as a child of this app and show the last line it prints.
// The app never touches Bluetooth itself. The question is whether macOS lets its child do so.

import AppKit

@main
@MainActor
final class VoltrasTest: NSObject, NSApplicationDelegate {
  // `NSApplication.delegate` is weak, so something has to keep it.
  static let shared = VoltrasTest()

  static func main() {
    NSApplication.shared.delegate = shared
    NSApplication.shared.run()
  }

  private let label = NSTextField(wrappingLabelWithString: "")
  private let node = Process()
  private let output = Pipe()
  private let errors = Pipe()
  private var window: NSWindow?

  func applicationDidFinishLaunching(_ notification: Notification) {
    openWindow()
    show("Waiting. If macOS asks about Bluetooth, click Allow.")
    do {
      try startNode()
    } catch {
      show("Node did not start: \(error.localizedDescription)\nRun build.sh again, then try once more.")
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  func applicationWillTerminate(_ notification: Notification) {
    if node.isRunning { node.terminate() }
  }

  private func openWindow() {
    let frame = NSRect(x: 0, y: 0, width: 520, height: 260)
    let window = NSWindow(
      contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
    window.title = "Voltras Test, build \(build)"
    window.isReleasedWhenClosed = false
    label.frame = frame.insetBy(dx: 24, dy: 24)
    label.font = .systemFont(ofSize: 18)
    window.contentView?.addSubview(label)
    window.center()
    window.makeKeyAndOrderFront(nil)
    self.window = window
  }

  /// An app opened from Finder has no shell PATH, so build.sh saved the full path of Node.
  private func startNode() throws {
    let resources = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources")
    let path = try String(contentsOf: resources.appendingPathComponent("node-path"), encoding: .utf8)
    node.executableURL = URL(fileURLWithPath: path)
    node.arguments = [resources.appendingPathComponent("scan.mjs").path]
    node.standardOutput = output
    node.standardError = errors
    output.fileHandleForReading.readabilityHandler = { handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil }
      let text = String(decoding: data, as: UTF8.self)
      DispatchQueue.main.async {
        if text.isEmpty { VoltrasTest.shared.nodeEnded() } else { VoltrasTest.shared.showLast(text) }
      }
    }
    try node.run()
  }

  private func showLast(_ text: String) {
    if let line = text.split(separator: "\n").last { show(String(line)) }
  }

  /// Node ends with 0 after every answer it could put in words. Anything else is added below it.
  private func nodeEnded() {
    node.waitUntilExit()
    if node.terminationReason == .exit && node.terminationStatus == 0 { return }
    let data = (try? errors.fileHandleForReading.readToEnd()) ?? Data()
    let details = String(decoding: data, as: UTF8.self).suffix(400)
    show("\(label.stringValue)\n\nNode stopped early (code \(node.terminationStatus)). \(details)")
  }

  private func show(_ text: String) {
    label.stringValue = text
  }
}
