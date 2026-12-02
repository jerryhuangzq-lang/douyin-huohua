import Combine
import Foundation
import HuohuaCore
import ServiceManagement

protocol AppChildProcess: Sendable {
    var lines: AsyncStream<OutputLine> { get }
    func wait() async -> ProcessResult
    func cancel()
}

extension RunningProcess: AppChildProcess {}

@MainActor
final class AppModel: ObservableObject {
    enum State: Equatable {
        case idle, picking, running, togglingSchedule

        var label: String {
            switch self {
            case .idle: "就绪"
            case .picking: "正在选人"
            case .running: "正在续火花"
            case .togglingSchedule: "正在更新定时"
            }
        }
    }

    enum Prompt: Equatable {
        case installLocation, legacyTasks
    }

    typealias StartProcess = @MainActor (URL, [String], URL, [String: String]?) throws -> any AppChildProcess

    @Published private(set) var state: State = .idle
    @Published private(set) var prompt: Prompt?
    @Published private(set) var scheduleStatus: SMAppService.Status = .notRegistered
    @Published private(set) var friendList: FriendList?
    @Published private(set) var lastResult: RunResult?
    @Published private(set) var lastDetails: RunDetails?
    @Published private(set) var lastRunMessage: String?
    @Published private(set) var diagnostics: Advice?
    @Published private(set) var diagnosticIsError = false
    @Published private(set) var refreshWarning: String?
    @Published private(set) var logs: [String] = []
    @Published var logsExpanded = false

    private let schedule: ScheduleController
    private let paths: RuntimePaths
    private let loadFriendList: @MainActor () -> FriendList?
    private let installLocationOK: @MainActor () -> Bool
    private let legacyPlists: @MainActor () -> [URL]
    private let startProcess: StartProcess
    private var child: (any AppChildProcess)?
    private var refreshed = false
    private var quitting = false

    init(
        schedule: ScheduleController = ScheduleController(),
        paths: RuntimePaths = RuntimeLocator.resolve(),
        installLocationOK: @escaping @MainActor () -> Bool = {
            RuntimeLocator.installLocationOK(bundleURL: Bundle.main.bundleURL)
        },
        legacyPlists: (@MainActor () -> [URL])? = nil,
        loadFriendList: @escaping @MainActor () -> FriendList? = FriendList.load,
        startProcess: @escaping StartProcess = { url, args, cwd, env in
            try ProcessRunner.start(executableURL: url, arguments: args, workingDirectoryURL: cwd, environment: env)
        }
    ) {
        self.schedule = schedule
        self.paths = paths
        self.installLocationOK = installLocationOK
        self.legacyPlists = legacyPlists ?? { schedule.legacyCLIPlists() }
        self.startProcess = startProcess
        self.loadFriendList = loadFriendList
    }

    var scheduleOn: Bool {
        scheduleStatus == .enabled || scheduleStatus == .requiresApproval
            || (refreshWarning != nil && schedule.scheduleDesired)
    }
    var needsApproval: Bool { scheduleStatus == .requiresApproval }
    var busy: Bool { state != .idle || prompt != nil || quitting }
    var hasChild: Bool { child != nil }
    var friendCount: Int { friendList?.names.count ?? 0 }
    var scheduleMissingList: Bool { scheduleOn && friendCount == 0 }
    var scheduleNeedsListMode: Bool { scheduleOn && friendCount > 0 && friendList?.scheduled != true }
    var needsAttention: Bool { diagnostics != nil || refreshWarning != nil || needsApproval || scheduleMissingList || scheduleNeedsListMode }

    func refreshFriendList() {
        friendList = loadFriendList()
    }

    func refreshOnLaunch() {
        guard !refreshed else { return }
        refreshed = true
        // An uninstalled build must not refresh a registered copy's background task.
        guard installLocationOK() else { return }
        do {
            try schedule.refreshIfNeeded()
        } catch {
            refreshWarning = "定时任务需要刷新：请把开关关掉再打开一次"
            appendLog(error.localizedDescription)
            logsExpanded = true
        }
        updateScheduleStatus()
    }

    func updateScheduleStatus() {
        guard installLocationOK(), state == .idle else { return }
        scheduleStatus = schedule.status
    }

    func pick() async {
        await runNode("--pick-ui", as: .picking)
    }

    func runNow() async {
        guard !busy else { return }
        refreshFriendList()
        guard friendCount > 0 else { return }
        await runNode("--run", as: .running)
    }

    func cancelPicker() {
        guard state == .picking else { return }
        child?.cancel()
    }

    func cancelForQuit() -> (any AppChildProcess)? {
        quitting = true
        child?.cancel()
        return child
    }

    func setSchedule(_ enabled: Bool) {
        guard !busy else { return }
        if enabled {
            guard hasListForSchedule() else { return }
            guard installLocationOK() else {
                prompt = .installLocation
                return
            }
            guard legacyPlists().isEmpty else {
                prompt = .legacyTasks
                return
            }
        }
        state = .togglingSchedule
        defer { state = .idle }
        changeSchedule(enabled)
    }

    private func hasListForSchedule() -> Bool {
        refreshFriendList()
        guard friendCount > 0 else {
            showAdvice(Advice(title: "还没选好友", steps: ["请先选择并保存至少一位好友，再开启定时。"]))
            return false
        }
        return true
    }

    func dismissPrompt() {
        prompt = nil
    }

    @discardableResult
    func confirmLegacyRemoval() -> Task<Void, Never>? {
        // SwiftUI can dismiss the alert binding before delivering its explicit action.
        guard prompt != .installLocation, state == .idle, !quitting, installLocationOK(), hasListForSchedule() else { return nil }
        prompt = nil
        state = .togglingSchedule
        return Task { await removeLegacyAndEnable() }
    }

    private func removeLegacyAndEnable() async {
        defer { state = .idle }
        guard !quitting else { return }
        diagnostics = nil

        let script = paths.scriptURL.deletingLastPathComponent().appendingPathComponent("install.sh")
        do {
            for url in legacyPlists() {
                guard !quitting else { return }
                var environment = ProcessInfo.processInfo.environment
                let savedContents = try? Data(contentsOf: url)
                let fileLabel = url.deletingPathExtension().lastPathComponent
                let plistLabel = savedContents.flatMap(Self.legacyLabel)
                environment["HUOHUA_LABEL"] = plistLabel ?? fileLabel
                let outcome = try await collectProcess(
                    URL(fileURLWithPath: "/bin/bash"), [script.path, "--uninstall"], environment
                )
                guard !outcome.result.wasCancelled, !quitting else { return }
                guard outcome.result.exitCode == 0 else {
                    showAdvice(ErrorAdvisor.advise(exitCode: outcome.result.exitCode, lines: outcome.lines)
                        ?? Advice(title: "旧定时任务移除失败", steps: ["请展开运行日志查看错误，再重试。"]))
                    return
                }
                // install.sh removes Label.plist, so a differently named original needs cleanup.
                if let plistLabel, plistLabel != fileLabel, let savedContents,
                   (try? Data(contentsOf: url)) == savedContents {
                    try FileManager.default.removeItem(at: url)
                }
            }
            guard !quitting else { return }
            guard legacyPlists().isEmpty else {
                showAdvice(Advice(title: "仍有旧定时任务", steps: ["请确认旧任务已移除，再开启定时。"]))
                return
            }
            guard hasListForSchedule() else { return }
            changeSchedule(true)
        } catch {
            reportError("旧定时任务移除失败", error)
        }
    }

    private static func legacyLabel(_ contents: Data) -> String? {
        guard let plist = try? PropertyListSerialization.propertyList(from: contents, format: nil) as? [String: Any],
              let label = plist["Label"] as? String,
              !label.isEmpty, !label.contains("/"),
              !label.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return nil }
        return label
    }

    private func changeSchedule(_ enabled: Bool) {
        refreshWarning = nil
        diagnostics = nil
        defer { scheduleStatus = schedule.status }
        do {
            if enabled {
                _ = try schedule.enable()
            } else {
                try schedule.disable()
            }
        } catch {
            reportError("无法更新定时任务", error)
        }
    }

    private func runNode(_ option: String, as operation: State) async {
        guard !busy else { return }
        state = operation
        if operation == .running {
            lastResult = nil
            lastDetails = nil
            lastRunMessage = nil
        }
        defer {
            state = .idle
            if operation == .picking, !quitting { refreshFriendList() }
        }
        diagnostics = nil
        do {
            var arguments = [paths.scriptURL.path, option]
            if operation == .picking { arguments.append("--from-app") }
            let outcome = try await collectProcess(paths.nodeURL, arguments, nil)
            guard !outcome.result.wasCancelled, !quitting else { return }
            let result = operation == .running ? outcome.lines.lazy
                .filter { $0.stream == .stdout }
                .compactMap { RunResult(output: $0.text) }.first : nil
            let details = operation == .running ? outcome.lines.lazy
                .filter { $0.stream == .stdout }
                .compactMap { RunDetails(output: $0.text) }.first : nil
            if operation == .running {
                lastResult = result
                lastDetails = details
                lastRunMessage = outcome.lines.first { $0.stream == .stdout &&
                    $0.text.hasPrefix("今天已发过，跳过 ") }?.text
                if result == nil, lastRunMessage == nil {
                    lastRunMessage = outcome.result.exitCode == 0 ? "本次没有发送" : "本次运行未完成"
                }
            }
            if let advice = ErrorAdvisor.advise(exitCode: outcome.result.exitCode, lines: outcome.lines) {
                showAdvice(advice, isError: outcome.result.exitCode != 75)
            } else if operation == .running, outcome.lines.contains(where: {
                $0.stream == .stdout && $0.text.hasPrefix("上次发送结果待核实，今天跳过：")
            }) {
                showAdvice(Advice(
                    title: "上次发送结果待核实",
                    steps: ["本次已跳过待核实的会话。请展开运行日志查看名单，并到抖音私信确认贴纸是否已发出。"]
                ))
            } else if outcome.result.exitCode != 0, result == nil {
                showAdvice(Advice(title: "任务未完成", steps: ["退出码：\(outcome.result.exitCode)。请查看运行日志。"]), isError: true)
            }
        } catch {
            if operation == .running { lastRunMessage = "本次运行未能启动" }
            reportError("无法启动续火花任务", error)
        }
    }

    private func collectProcess(
        _ executable: URL, _ args: [String], _ environment: [String: String]?
    ) async throws -> (result: ProcessResult, lines: [OutputLine]) {
        let process = try startProcess(executable, args, paths.coreDirectoryURL, environment)
        child = process
        defer { child = nil }
        var lines: [OutputLine] = []
        for await line in process.lines {
            lines.append(line)
            if lines.count > 2_000 { lines.removeFirst() }
            appendLog(line.text)
        }
        return (await process.wait(), lines)
    }

    private func appendLog(_ line: String) {
        logs.append(line)
        if logs.count > 2_000 { logs.removeFirst() }
    }

    private func showAdvice(_ advice: Advice, isError: Bool = false) {
        diagnosticIsError = isError
        diagnostics = advice
        logsExpanded = true
    }

    private func reportError(_ title: String, _ error: any Error) {
        appendLog(error.localizedDescription)
        showAdvice(Advice(title: title, steps: ["请查看运行日志。"]), isError: true)
    }

    #if DEBUG
    func showDiagnosticPreview() {
        guard CommandLine.arguments.contains("--preview-diagnostic") else { return }
        appendLog("Preview: Chrome automation permission is unavailable.")
        showAdvice(Advice(
            title: "需要 Chrome 自动化权限",
            steps: ["打开系统设置中的「自动化」。", "找到「抖音续火花」，检查是否允许控制 Google Chrome。"],
            settingsURL: ErrorAdvisor.automationSettingsURL
        ))
    }
    #endif
}
