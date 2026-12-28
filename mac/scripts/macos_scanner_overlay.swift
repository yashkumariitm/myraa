import AppKit
import CoreGraphics
import Foundation
import SwiftUI

// MARK: - Live Overlay Model

final class OverlayViewModel: ObservableObject {
    struct MoveBadge: Identifiable {
        let id = UUID()
        let fileName: String
        let targetFolder: String
        let timestamp: Date
    }

    @Published var folderLabel: String = "Folder"
    @Published var phase: String = "scanning" // scanning | moving | complete | cancelled
    @Published var statusLine: String = "Initializing live scan…"
    @Published var currentFile: String = ""
    @Published var currentTarget: String = ""
    @Published var scannedCount: Int = 0
    @Published var totalFiles: Int = 0
    @Published var movedCount: Int = 0
    @Published var skippedCount: Int = 0
    @Published var categorySummary: String = ""
    @Published var logId: String = ""
    @Published var recentBadges: [MoveBadge] = []
    @Published var flashPulse: Bool = false
    @Published var scanProgress: CGFloat = 0.06
    private var scanDirection: CGFloat = 1.0
    private var scanTimer: Timer?

    func startScanAnimation() {
        scanTimer?.invalidate()
        scanTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            if self.phase != "scanning" && self.phase != "moving" {
                return
            }
            var next = self.scanProgress + self.scanDirection * 0.013
            if next >= 0.94 {
                next = 0.94
                self.scanDirection = -1.0
            } else if next <= 0.06 {
                next = 0.06
                self.scanDirection = 1.0
            }
            self.scanProgress = next
        }
    }

    func stopScanAnimation() {
        scanTimer?.invalidate()
        scanTimer = nil
    }

    func pushBadge(fileName: String, targetFolder: String) {
        let badge = MoveBadge(fileName: fileName, targetFolder: targetFolder, timestamp: Date())
        recentBadges.insert(badge, at: 0)
        if recentBadges.count > 5 {
            recentBadges.removeLast(recentBadges.count - 5)
        }
        flashPulse = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
            self?.flashPulse = false
        }
    }
}

// MARK: - SwiftUI Scanner HUD View

struct ScannerOverlayView: View {
    @ObservedObject var model: OverlayViewModel

    private var accentColor: Color {
        switch model.phase {
        case "complete":
            return Color(red: 0.22, green: 0.89, blue: 0.78)
        case "cancelled":
            return Color(red: 0.98, green: 0.45, blue: 0.52)
        case "moving":
            return Color(red: 0.96, green: 0.45, blue: 0.71)
        default:
            return Color(red: 0.22, green: 0.89, blue: 0.78)
        }
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                // Subtle translucent tint over Finder frame
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                accentColor.opacity(model.flashPulse ? 0.13 : 0.06),
                                Color.black.opacity(0.04),
                                accentColor.opacity(0.05),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                // Crisp luminous frame border
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [
                                accentColor.opacity(0.88),
                                accentColor.opacity(0.32),
                                accentColor.opacity(0.85),
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 2
                    )

                // Sweeping horizontal laser scan beam while scanning or moving
                if model.phase == "scanning" || model.phase == "moving" {
                    let beamY = max(18, min(geo.size.height - 18, geo.size.height * model.scanProgress))
                    ZStack {
                        Rectangle()
                            .fill(
                                LinearGradient(
                                    colors: [
                                        accentColor.opacity(0.0),
                                        accentColor.opacity(0.26),
                                        accentColor.opacity(0.0),
                                    ],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                            )
                            .frame(height: 36)

                        Rectangle()
                            .fill(
                                LinearGradient(
                                    colors: [
                                        accentColor.opacity(0.15),
                                        Color.white.opacity(0.95),
                                        accentColor.opacity(0.95),
                                        Color.white.opacity(0.95),
                                        accentColor.opacity(0.15),
                                    ],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                            .frame(height: 2.5)
                            .shadow(color: accentColor.opacity(0.95), radius: 10, x: 0, y: 0)
                    }
                    .frame(width: max(40, geo.size.width - 12))
                    .position(x: geo.size.width / 2, y: beamY)
                }

                // Top status HUD bar
                HStack(spacing: 10) {
                    Circle()
                        .fill(accentColor)
                        .frame(width: 8, height: 8)
                        .shadow(color: accentColor, radius: 6)

                    Text("MYRAA ORGANIZER")
                        .font(.system(size: 11, weight: .bold, design: .rounded))
                        .tracking(1.0)
                        .foregroundColor(.white)

                    Text("·")
                        .foregroundColor(Color.white.opacity(0.4))

                    Text(model.folderLabel)
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundColor(Color.white.opacity(0.88))
                        .lineLimit(1)

                    Spacer(minLength: 8)

                    if model.totalFiles > 0 {
                        Text("\(model.movedCount) moved")
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundColor(accentColor)
                    }

                    Text("ESC to stop")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundColor(Color.white.opacity(0.72))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.12))
                        )
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(red: 0.04, green: 0.05, blue: 0.09).opacity(0.88))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(Color.white.opacity(0.16), lineWidth: 1)
                        )
                )
                .padding(.top, 12)
                .padding(.horizontal, 12)

                // Bottom live file badges / summary card
                VStack(alignment: .leading, spacing: 6) {
                    Spacer()

                    if model.phase == "complete" || model.phase == "cancelled" {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 8) {
                                Text(model.phase == "cancelled" ? "Stopped (Esc)" : "Arrange Complete")
                                    .font(.system(size: 13, weight: .bold, design: .rounded))
                                    .foregroundColor(.white)

                                Text("· \(model.movedCount) file\(model.movedCount == 1 ? "" : "s") arranged")
                                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                    .foregroundColor(accentColor)
                            }

                            if !model.categorySummary.isEmpty {
                                Text(model.categorySummary)
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundColor(Color.white.opacity(0.84))
                                    .lineLimit(2)
                            }

                            if !model.logId.isEmpty {
                                Text("Undo saved: ~/.mayra/move_logs/\(model.logId).json")
                                    .font(.system(size: 10, weight: .regular, design: .monospaced))
                                    .foregroundColor(Color.white.opacity(0.6))
                                    .lineLimit(1)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Color(red: 0.04, green: 0.05, blue: 0.09).opacity(0.92))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .strokeBorder(accentColor.opacity(0.55), lineWidth: 1.2)
                                )
                        )
                    } else {
                        // Flashing badges for files currently being moved
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(Array(model.recentBadges.enumerated()), id: \.element.id) { idx, badge in
                                HStack(spacing: 7) {
                                    Circle()
                                        .fill(accentColor)
                                        .frame(width: 6, height: 6)
                                    Text(badge.fileName)
                                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                        .foregroundColor(.white)
                                        .lineLimit(1)
                                    Text("→")
                                        .font(.system(size: 11, weight: .bold))
                                        .foregroundColor(accentColor)
                                    Text("\(badge.targetFolder)/")
                                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                                        .foregroundColor(accentColor)
                                }
                                .padding(.horizontal, 11)
                                .padding(.vertical, 6)
                                .background(
                                    Capsule()
                                        .fill(Color(red: 0.05, green: 0.06, blue: 0.11).opacity(idx == 0 ? 0.92 : 0.72))
                                        .overlay(
                                            Capsule()
                                                .strokeBorder(
                                                    idx == 0 ? accentColor.opacity(0.75) : Color.white.opacity(0.14),
                                                    lineWidth: 1
                                                )
                                        )
                                )
                                .opacity(max(0.32, 1.0 - Double(idx) * 0.2))
                            }

                            HStack(spacing: 8) {
                                Text(model.statusLine)
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundColor(Color.white.opacity(0.86))
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(
                                Capsule()
                                    .fill(Color(red: 0.04, green: 0.05, blue: 0.09).opacity(0.84))
                            )
                        }
                    }
                }
                .padding(.bottom, 14)
                .padding(.horizontal, 14)
            }
        }
        .onAppear {
            model.startScanAnimation()
        }
        .onDisappear {
            model.stopScanAnimation()
        }
    }
}

// MARK: - AppDelegate & Event Stream Consumer (stdin NDJSON + optional ws://localhost:8765)

final class OverlayAppDelegate: NSObject, NSApplicationDelegate {
    let model = OverlayViewModel()
    var window: NSWindow?
    var initialRect: NSRect
    var wsUrlString: String?
    var autoCloseSeconds: Double
    var wsTask: URLSessionWebSocketTask?
    var escTimer: Timer?
    var globalKeyMonitor: Any?
    var localKeyMonitor: Any?
    var didTriggerCancel = false
    var scheduledCloseWorkItem: DispatchWorkItem?

    init(rect: NSRect, folderLabel: String, wsUrlString: String?, autoCloseSeconds: Double) {
        self.initialRect = rect
        self.wsUrlString = wsUrlString
        self.autoCloseSeconds = autoCloseSeconds
        super.init()
        self.model.folderLabel = folderLabel
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        let win = NSWindow(
            contentRect: initialRect,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = false
        win.level = .statusBar
        win.ignoresMouseEvents = true
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        win.contentView = NSHostingView(rootView: ScannerOverlayView(model: model))
        win.orderFrontRegardless()
        self.window = win

        installEscapeKillSwitch()
        startStdinReader()
        if let wsStr = wsUrlString, let url = URL(string: wsStr) {
            connectWebSocket(url: url)
        }

        // Safety watchdog: never hang indefinitely if parent process exits unexpectedly (max 90s)
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
            NSApp.terminate(nil)
        }
    }

    private func updateWindowTopLeftBounds(x: CGFloat, topY: CGFloat, width: CGFloat, height: CGFloat) {
        guard let win = self.window else { return }
        let primaryHeight = NSScreen.screens.first?.frame.height ?? NSScreen.main?.frame.height ?? 900
        let safeW = max(340, width)
        let safeH = max(240, height)
        let cocoaY = primaryHeight - topY - safeH
        let newRect = NSRect(x: x, y: cocoaY, width: safeW, height: safeH)
        win.setFrame(newRect, display: true, animate: true)
    }

    private func installEscapeKillSwitch() {
        // 1. Hardware/HID session key-state polling for Escape (keyCode 53) — works even when click-through!
        escTimer = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in
            guard let self = self, !self.didTriggerCancel else { return }
            if CGEventSource.keyState(.combinedSessionState, key: 53) {
                self.triggerEscapeCancel()
            }
        }

        // 2. NSEvent global/local monitors as backup
        globalKeyMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] evt in
            if evt.keyCode == 53 {
                DispatchQueue.main.async {
                    self?.triggerEscapeCancel()
                }
            }
        }
        localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] evt in
            if evt.keyCode == 53 {
                DispatchQueue.main.async {
                    self?.triggerEscapeCancel()
                }
            }
            return evt
        }
    }

    private func triggerEscapeCancel() {
        guard !didTriggerCancel else { return }
        didTriggerCancel = true
        model.phase = "cancelled"
        model.statusLine = "Cancelled via Esc"

        // Emit cancel signal on stdout to parent controller and on WebSocket if connected
        if let data = "{\"event\":\"cancel_requested\"}\n".data(using: .utf8) {
            FileHandle.standardOutput.write(data)
        }
        wsTask?.send(.string("{\"event\":\"cancel\"}")) { _ in }

        scheduleAutoClose(after: 1.35)
    }

    private func scheduleAutoClose(after seconds: Double) {
        scheduledCloseWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let win = self?.window else {
                NSApp.terminate(nil)
                return
            }
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.28
                win.animator().alphaValue = 0.0
            }, completionHandler: {
                NSApp.terminate(nil)
            })
        }
        scheduledCloseWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0.3, seconds), execute: item)
    }

    private func handleEventJson(_ dict: [String: Any]) {
        guard let eventName = dict["event"] as? String else { return }

        if let bounds = dict["bounds"] as? [String: Any],
           let bx = bounds["x"] as? Double,
           let by = bounds["y"] as? Double,
           let bw = bounds["width"] as? Double,
           let bh = bounds["height"] as? Double {
            updateWindowTopLeftBounds(x: CGFloat(bx), topY: CGFloat(by), width: CGFloat(bw), height: CGFloat(bh))
        }

        switch eventName {
        case "scan_start":
            if let root = dict["rootDir"] as? String {
                model.folderLabel = (root as NSString).abbreviatingWithTildeInPath
            }
            if let total = dict["total"] as? Int {
                model.totalFiles = total
            }
            model.phase = "scanning"
            model.statusLine = "Scanning \(model.folderLabel)…"

        case "scanning_file":
            let name = (dict["name"] as? String) ?? ""
            if let idx = dict["index"] as? Int {
                model.scannedCount = idx
            }
            if let total = dict["total"] as? Int {
                model.totalFiles = total
            }
            if let skipped = dict["skipped"] as? String, skipped == "open_file" {
                model.statusLine = "Skipping open file: \(name)"
            } else if let target = dict["target"] as? String {
                model.statusLine = "Scanning \(name) → \(target)/"
            } else {
                model.statusLine = "Scanning \(name)…"
            }

        case "moving_file":
            model.phase = "moving"
            let fromPath = (dict["from"] as? String) ?? ""
            let toPath = (dict["to"] as? String) ?? ""
            let name = (dict["name"] as? String) ?? URL(fileURLWithPath: fromPath).lastPathComponent
            let target = (dict["targetFolder"] as? String)
                ?? URL(fileURLWithPath: toPath).deletingLastPathComponent().lastPathComponent
            model.movedCount += 1
            if let total = dict["total"] as? Int {
                model.totalFiles = total
            }
            model.currentFile = name
            model.currentTarget = target
            model.statusLine = "Moving \(name) → \(target)/"
            model.pushBadge(fileName: name, targetFolder: target)

        case "scan_complete":
            let wasCancelled = (dict["cancelled"] as? Bool) ?? false
            model.phase = wasCancelled ? "cancelled" : "complete"
            if let count = dict["moveCount"] as? Int {
                model.movedCount = count
            }
            if let skipped = dict["skippedCount"] as? Int {
                model.skippedCount = skipped
            }
            if let logId = dict["logId"] as? String {
                model.logId = logId
            }
            if let cats = dict["categoryCounts"] as? [String: Any], !cats.isEmpty {
                let parts = cats.keys.sorted().compactMap { key -> String? in
                    if let n = cats[key] as? Int {
                        return "\(key) (\(n))"
                    }
                    return nil
                }
                model.categorySummary = parts.joined(separator: " · ")
            } else if model.movedCount == 0 {
                model.categorySummary = "Folder is already clean — no loose files needed moving."
            }
            scheduleAutoClose(after: autoCloseSeconds)

        case "close":
            scheduleAutoClose(after: 0.25)

        default:
            break
        }
    }

    private func startStdinReader() {
        DispatchQueue.global(qos: .userInteractive).async { [weak self] in
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    continue
                }
                DispatchQueue.main.async {
                    self?.handleEventJson(obj)
                }
            }
        }
    }

    private func connectWebSocket(url: URL) {
        let task = URLSession.shared.webSocketTask(with: url)
        self.wsTask = task
        task.resume()
        receiveNextWsMessage()
    }

    private func receiveNextWsMessage() {
        wsTask?.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let msg):
                let rawText: String?
                switch msg {
                case .string(let s): rawText = s
                case .data(let d): rawText = String(data: d, encoding: .utf8)
                @unknown default: rawText = nil
                }
                if let text = rawText,
                   let data = text.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    DispatchQueue.main.async {
                        self.handleEventJson(obj)
                    }
                }
                self.receiveNextWsMessage()
            case .failure:
                break
            }
        }
    }
}

// MARK: - CLI Entry Point

var argX: CGFloat?
var argY: CGFloat? // top-left screen Y (AppleScript / Finder coordinates)
var argW: CGFloat = 860
var argH: CGFloat = 540
var folderLabel = "~/Downloads"
var wsUrl: String?
var autoClose: Double = 2.4

var idx = 1
let args = CommandLine.arguments
while idx < args.count {
    let flag = args[idx]
    switch flag {
    case "--x":
        if idx + 1 < args.count, let v = Double(args[idx + 1]) { argX = CGFloat(v); idx += 1 }
    case "--y":
        if idx + 1 < args.count, let v = Double(args[idx + 1]) { argY = CGFloat(v); idx += 1 }
    case "--width":
        if idx + 1 < args.count, let v = Double(args[idx + 1]) { argW = CGFloat(v); idx += 1 }
    case "--height":
        if idx + 1 < args.count, let v = Double(args[idx + 1]) { argH = CGFloat(v); idx += 1 }
    case "--folder":
        if idx + 1 < args.count { folderLabel = args[idx + 1]; idx += 1 }
    case "--ws":
        if idx + 1 < args.count { wsUrl = args[idx + 1]; idx += 1 }
    case "--auto-close":
        if idx + 1 < args.count, let v = Double(args[idx + 1]) { autoClose = v; idx += 1 }
    default:
        break
    }
    idx += 1
}

let app = NSApplication.shared
let screenFrame = NSScreen.screens.first?.frame ?? NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
let safeW = max(340, argW)
let safeH = max(240, argH)

let rect: NSRect
if let topX = argX, let topY = argY {
    let cocoaY = screenFrame.height - topY - safeH
    rect = NSRect(x: topX, y: cocoaY, width: safeW, height: safeH)
} else {
    let cx = screenFrame.midX - safeW / 2
    let cy = screenFrame.midY - safeH / 2
    rect = NSRect(x: cx, y: cy, width: safeW, height: safeH)
}

let delegate = OverlayAppDelegate(
    rect: rect,
    folderLabel: (folderLabel as NSString).abbreviatingWithTildeInPath,
    wsUrlString: wsUrl,
    autoCloseSeconds: autoClose
)
app.delegate = delegate
app.run()
