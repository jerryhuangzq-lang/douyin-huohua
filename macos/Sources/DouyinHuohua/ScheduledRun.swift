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
                output.append(contentsOf: (line.text + "\n").utf8)
                if output.count > outputLimit {
                    output = recentLogLines(output, limit: outputLimit)
                }
            }
            exitCode = await process.wait().exitCode
        } catch {
            output = Data("Unable to start scheduled run: \(error.localizedDescription)\n".utf8)
            exitCode = 2
        }

        do {
            let override = [environment["HUOHUA_LOG_DIR"], environment["HUOHUA_SCHEDULED_LOG_DIR"]]
                .compactMap { $0 }.first { !$0.isEmpty }
            let directory = override.map { URL(fileURLWithPath: $0, isDirectory: true) }
                ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DouyinHuohua")
            var entry = header(at: startedAt, exitCode: exitCode)
            entry.append(recentLogLines(output, limit: outputLimit))
            try writeLog(entry, in: directory)
        } catch {
            try? FileHandle.standardError.write(contentsOf: Data("Unable to write scheduled log: \(error.localizedDescription)\n".utf8))
        }
        return exitCode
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
