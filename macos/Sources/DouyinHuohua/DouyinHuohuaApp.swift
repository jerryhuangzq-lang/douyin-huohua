import AppKit
import SwiftUI

@main
enum EntryPoint {
    @MainActor
    static func main() async {
        if CommandLine.arguments.contains("--scheduled-run") {
            exit(await ScheduledRun.run())
        }
        DouyinHuohuaApp.main()
    }
}

struct DouyinHuohuaApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        Window("抖音续火花", id: "main") {
            ContentView(model: delegate.model)
                .tint(.orange)
                .preferredColorScheme(previewColorScheme)
        }
        .windowResizability(.contentSize)
    }

    private var previewColorScheme: ColorScheme? {
        #if DEBUG
        if CommandLine.arguments.contains("--preview-light") { return .light }
        if CommandLine.arguments.contains("--preview-dark") { return .dark }
        #endif
        return nil
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard model.hasChild || model.state != .idle else { return .terminateNow }
        let child = model.cancelForQuit()
        Task {
            _ = await child?.wait()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}
