import Darwin
import Dispatch
import Foundation
import HuohuaCore

enum ScheduledRun {
    static let maxLogBytes = 1_048_576

    static func run(environment: [String: String] = ProcessInfo.processInfo.environment) async -> Int32 {
        let paths = RuntimeLocator.resolve(environment: environment)
        let startedAt = Date()
        let outputLimit = maxLogBytes - header(at: startedAt, exitCode: .min).count
        var output = Data()
        let exitCode: Int32
        var result: RunResult?
        var details: RunDetails?
        var failureLines: [String] = []
        var reason: String?
        var hint: String?
        var needsAutomationPermission = false

        // A caught signal resets across exec; an ignored signal can leak into the child.
        let originalHandler = signal(SIGTERM, { _ in })
        let (signals, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let signalSource = DispatchSource.makeSignalSource(signal: SIGTERM)
        signalSource.setEventHandler { continuation.yield(()) }
        signalSource.activate()
        defer {
            signalSource.cancel()
            continuation.finish()
            _ = signal(SIGTERM, originalHandler)
        }

        do {
            let process = try ProcessRunner.start(
                executableURL: paths.nodeURL,
                arguments: [paths.scriptURL.path, "--run", "--scheduled", "--require-list"],
                workingDirectoryURL: paths.coreDirectoryURL,
                environment: environment
            )
            let forwarding = Task {
                for await _ in signals {
                    process.cancel()
                    break
                }
            }
            defer { forwarding.cancel() }
            for await line in process.lines {
                if line.stream == .stdout {
                    if let summary = RunResult(output: line.text, date: startedAt) { result = summary }
                    if let parsed = RunDetails(output: line.text) { details = parsed }
                } else {
                    failureLines.append(line.text)
                    if failureLines.count > 20 { failureLines.removeFirst() }
                }
                output.append(contentsOf: (line.text + "\n").utf8)
                if output.count > outputLimit {
                    output = recentLogLines(output, limit: outputLimit)
                }
            }
            exitCode = await process.wait().exitCode
            if exitCode != 0 {
                let fatal = failureLines.last { $0.hasPrefix("fatal:") }
                    .flatMap { ErrorAdvisor.advise(exitCode: exitCode, outputLines: [$0]) }
                if let advice = fatal ?? ErrorAdvisor.advise(exitCode: exitCode, outputLines: failureLines) {
                    reason = advice.title
                    hint = advice.steps.first
                    needsAutomationPermission = advice.settingsURL != nil &&
                        advice.settingsURL == ErrorAdvisor.automationSettingsURL
                } else if details?.untried.isEmpty == false ||
                            details?.failed.contains(where: { $0.reason.contains("no focus") }) == true {
                    reason = "Chrome 未就绪"
                    hint = "请保持 Chrome 打开、停在抖音私信页面，并让屏幕亮着。"
                } else if details?.failed.isEmpty == false {
                    reason = "有会话发送失败"
                }
            }
        } catch {
            output = Data("Unable to start scheduled run: \(error.localizedDescription)\n".utf8)
            exitCode = 2
            reason = "无法启动续火花任务"
        }

        do {
            var entry = header(at: startedAt, exitCode: exitCode)
            entry.append(recentLogLines(output, limit: outputLimit))
            try writeLog(entry, in: logDirectory(environment: environment))
        } catch {
            try? FileHandle.standardError.write(contentsOf: Data("Unable to write scheduled log: \(error.localizedDescription)\n".utf8))
        }
        if let snapshot = AutomaticRunResult(
            startedAt: startedAt, exitCode: exitCode, result: result, details: details,
            reason: reason, hint: hint, needsAutomationPermission: needsAutomationPermission
        ) {
            let directory = environment["HUOHUA_HOME"].flatMap {
                $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true)
            } ?? FriendList.directory
            do {
                try snapshot.save(in: directory)
            } catch {
                try? FileHandle.standardError.write(contentsOf: Data("Unable to save automatic result: \(error.localizedDescription)\n".utf8))
            }
        }
        return exitCode
    }

    static func logDirectory(environment: [String: String] = ProcessInfo.processInfo.environment) -> URL {
        let override = [environment["HUOHUA_LOG_DIR"], environment["HUOHUA_SCHEDULED_LOG_DIR"]]
            .compactMap { $0 }.first { !$0.isEmpty }
        return override.map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DouyinHuohua")
    }

    private static func header(at date: Date, exitCode: Int32) -> Data {
        Data("[\(ISO8601DateFormatter().string(from: date))] exit=\(exitCode)\n".utf8)
    }

    static func recentLogLines(_ data: Data, limit: Int) -> Data {
        guard data.count > limit else { return data }
        let boundary = data.index(data.endIndex, offsetBy: -limit)
        let precedingByte = data.index(before: boundary)
        guard let newline = data[precedingByte...].firstIndex(of: 0x0A) else { return Data() }
        return Data(data[data.index(after: newline)...])
    }

    private static func writeLog(_ entry: Data, in directory: URL) throws {
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        let url = directory.appendingPathComponent("scheduled.log")
        let available = maxLogBytes - entry.count
        var data = Data()
        if available > 0, FileManager.default.fileExists(atPath: url.path) {
            let existing = try FileHandle(forReadingFrom: url)
            defer { try? existing.close() }
            let size = try existing.seekToEnd()
            let readCount = available + 1
            try existing.seek(toOffset: size > UInt64(readCount) ? size - UInt64(readCount) : 0)
            let tail = try existing.read(upToCount: readCount) ?? Data()
            data = recentLogLines(tail, limit: available)
        }
        data.append(entry)
        try data.write(to: url, options: .atomic)
    }
}
