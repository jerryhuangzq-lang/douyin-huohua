import Foundation
import XCTest
@testable import DouyinHuohua

final class AutomaticStatusTests: XCTestCase {
    func testInactiveAndWaitingStates() throws {
        let now = try date("2026-12-08T12:59:00Z")
        let time = try date("2000-01-01T13:00:00Z")
        let sample = FriendList(names: ["Fixture"], scheduled: true)
        XCTAssertEqual(status(now, time: time, list: sample, enabled: false), "自动续火花已关闭")
        XCTAssertEqual(status(now, time: time, list: nil, approval: true), "等待系统批准")
        XCTAssertEqual(status(now, time: time, list: nil), "名单缺失或为空，已暂停")
        XCTAssertEqual(status(now, time: time, list: FriendList(names: [], scheduled: true)), "名单缺失或为空，已暂停")
        XCTAssertEqual(status(now, time: time, list: FriendList(names: ["Fixture"], scheduled: false)), "名单设为手动，已暂停")
        XCTAssertEqual(status(now, time: time, list: sample), "北京时间 21:00 后检查")
        XCTAssertEqual(status(now.addingTimeInterval(60), time: time, list: sample), "等待后台检查")
        XCTAssertEqual(status(now, time: nil, list: sample), "按后台检查间隔运行")
    }

    func testRetryAndBeijingDayRollover() throws {
        let run = try date("2026-12-08T15:59:00Z")
        let sample = FriendList(names: ["Fixture"], scheduled: true)
        let snapshot = try XCTUnwrap(AutomaticRunResult(
            startedAt: run, exitCode: 2, result: nil, details: nil, reason: "Chrome 未就绪"
        ))
        let stored = AutomaticStatus(result: snapshot, ledger: nil)
        XCTAssertEqual(stored.message(at: run, time: nil, list: sample, enabled: true, approval: false),
                       "Chrome 未就绪，下次检查会重试")
        XCTAssertEqual(stored.message(at: run.addingTimeInterval(60), time: nil, list: sample, enabled: true, approval: false),
                       "按后台检查间隔运行")
    }

    func testManualCompletionAndPartialAutomaticSend() throws {
        let run = try date("2026-12-08T13:01:00Z")
        let sample = FriendList(names: ["Fixture"], scheduled: true)
        let done = AutomaticStatus.Ledger(date: "2026-12-08", done: true, pending: nil, sent: ["Fixture|avatar": "sent"])
        XCTAssertEqual(AutomaticStatus(result: nil, ledger: done)
            .message(at: run, time: nil, list: sample, enabled: true, approval: false), "今日发送已结束")
        let partial = try XCTUnwrap(AutomaticRunResult(
            startedAt: run, exitCode: 1, result: RunResult(output: "续火花: sent 1, skipped 0, failed 1"),
            details: nil, reason: "有会话发送失败"
        ))
        let failed = AutomaticStatus.Ledger(date: "2026-12-08", done: true, pending: nil, sent: nil)
        XCTAssertEqual(AutomaticStatus(result: partial, ledger: failed)
            .message(at: run, time: nil, list: sample, enabled: true, approval: false), "今天已停止自动发送")
        XCTAssertEqual(AutomaticStatus(result: partial, ledger: done)
            .message(at: run, time: nil, list: sample, enabled: true, approval: false), "今日发送已结束")
        let marked = AutomaticStatus.Ledger(date: "2026-12-08", done: nil, pending: nil, sent: ["Fixture|": "sent"])
        XCTAssertEqual(AutomaticStatus(result: nil, ledger: marked)
            .message(at: run, time: nil, list: sample, enabled: true, approval: false), "今日发送已结束")
        let pending = AutomaticStatus.Ledger(date: "2026-12-08", done: true, pending: ["Fixture"], sent: nil)
        XCTAssertEqual(AutomaticStatus(result: partial, ledger: pending)
            .message(at: run, time: nil, list: sample, enabled: true, approval: false), "有会话待核实，今天已停止自动发送")
    }

    func testSilentChecksPreserveLastResultAndOlderRunsCannotReplaceIt() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let now = try date("2026-12-08T13:01:00Z")
        let result = RunResult(output: "续火花: sent 2, skipped 1, failed 0", date: now)
        let details = RunDetails(skipped: [.init(name: "Fixture", reason: "duplicate")])
        let saved = try XCTUnwrap(AutomaticRunResult(startedAt: now, exitCode: 0, result: result, details: details, reason: nil))
        try saved.save(in: directory)
        let attributes = try FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent("automatic-result.json").path)
        XCTAssertEqual(attributes[.posixPermissions] as? Int, 0o600)
        XCTAssertNil(AutomaticRunResult(startedAt: now, exitCode: 0, result: nil, details: nil, reason: nil))
        let older = try XCTUnwrap(AutomaticRunResult(
            startedAt: now.addingTimeInterval(-1), exitCode: 2, result: nil, details: nil, reason: nil
        ))
        try older.save(in: directory)
        XCTAssertEqual(AutomaticStatus.load(in: directory).result, saved)
        XCTAssertEqual(saved.summary, "已发送 2 · 跳过 1 · 失败 0")
    }

    func testManualOnlySummaryDoesNotReplaceAutomaticResult() throws {
        let now = try date("2026-12-08T13:01:00Z")
        let result = RunResult(output: "续火花: sent 0, skipped 1, failed 0", date: now)
        let skipped = RunDetails(skipped: [.init(name: "Fixture", reason: "sent_today")])
        XCTAssertNil(AutomaticRunResult(startedAt: now, exitCode: 0, result: result, details: skipped, reason: nil))
    }

    func testReservedDayWithoutTerminalEvidenceDoesNotShowCompletion() throws {
        let now = try date("2026-12-08T13:01:00Z")
        let ledger = AutomaticStatus.Ledger(date: "2026-12-08", done: true, pending: nil, sent: ["Alice|avatar": "sent"])
        let list = FriendList(names: ["Alice", "Bob"], scheduled: true)
        XCTAssertEqual(AutomaticStatus(result: nil, ledger: ledger)
            .message(at: now, time: nil, list: list, enabled: true, approval: false), "今天已停止自动发送")
        XCTAssertEqual(AutomaticStatus(result: nil, ledger: ledger, taskInProgress: true)
            .message(at: now, time: nil, list: list, enabled: true, approval: false), "续火花任务正在运行")
    }

    func testSuccessfulRunDoesNotCarryIntoNextBeijingDay() throws {
        let now = try date("2026-12-08T15:59:00Z")
        let result = RunResult(output: "续火花: sent 1, skipped 0, failed 0", date: now)
        let saved = try XCTUnwrap(AutomaticRunResult(startedAt: now, exitCode: 0, result: result, details: nil, reason: nil))
        let ledger = AutomaticStatus.Ledger(date: "2026-12-08", done: true, pending: nil, sent: ["Fixture|": "sent"])
        let state = AutomaticStatus(result: saved, ledger: ledger)
        let list = FriendList(names: ["Fixture"], scheduled: true)
        XCTAssertEqual(state.message(at: now, time: nil, list: list, enabled: true, approval: false), "今天已完成自动检查")
        XCTAssertEqual(state.message(at: now.addingTimeInterval(60), time: nil, list: list, enabled: true, approval: false),
                       "按后台检查间隔运行")
    }

    func testReadsActiveLockWithoutChangingIt() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        XCTAssertFalse(AutomaticStatus.load(in: directory).taskInProgress)

        let output = Pipe()
        let input = Pipe()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/lockf")
        process.arguments = ["-k", "-t", "0", directory.appendingPathComponent("run.lock").path,
                             "/bin/sh", "-c", "printf ready; read -r line"]
        process.standardOutput = output
        process.standardInput = input
        try process.run()
        defer {
            try? input.fileHandleForWriting.close()
            process.waitUntilExit()
        }
        let signal = try output.fileHandleForReading.read(upToCount: 5)
        XCTAssertEqual(signal, Data("ready".utf8))
        XCTAssertTrue(AutomaticStatus.load(in: directory).taskInProgress)
    }

    @MainActor
    func testAutomaticEntryPreservesFailureReasonAndManualOnlyChecks() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let core = directory.appendingPathComponent("scripts")
        try FileManager.default.createDirectory(at: core, withIntermediateDirectories: true)
        let script = core.appendingPathComponent("huohua.js")
        let environment = [
            "HUOHUA_HOME": directory.path,
            "HUOHUA_CORE": directory.path,
            "HUOHUA_LOG_DIR": directory.path,
            "HUOHUA_NODE": "/bin/sh",
        ]

        try """
        echo '续火花: sent 1, skipped 0, failed 0'
        """.write(to: script, atomically: true, encoding: .utf8)
        let success = await ScheduledRun.run(environment: environment)
        XCTAssertEqual(success, 0)
        let original = try XCTUnwrap(AutomaticRunResult.load(in: directory))

        try """
        echo '续火花: sent 0, skipped 1, failed 0'
        echo '续火花详情: {"failed":[],"skipped":[{"name":"Fixture","reason":"sent_today"}],"untried":[]}'
        """.write(to: script, atomically: true, encoding: .utf8)
        let noop = await ScheduledRun.run(environment: environment)
        XCTAssertEqual(noop, 0)
        XCTAssertEqual(AutomaticRunResult.load(in: directory), original)

        try """
        for i in $(seq 1 30); do echo 'temporary AppleScript error -1719' >&2; done
        echo 'fatal: douyin chat page not loaded or not logged in' >&2
        exit 2
        """.write(to: script, atomically: true, encoding: .utf8)
        let failure = await ScheduledRun.run(environment: environment)
        XCTAssertEqual(failure, 2)
        XCTAssertEqual(AutomaticRunResult.load(in: directory)?.reason, "未登录抖音网页版或页面未加载")
    }

    private func status(_ now: Date, time: Date?, list: FriendList?, enabled: Bool = true, approval: Bool = false) -> String {
        AutomaticStatus(result: nil, ledger: nil).message(at: now, time: time, list: list, enabled: enabled, approval: approval)
    }

    private func date(_ value: String) throws -> Date {
        try XCTUnwrap(ISO8601DateFormatter().date(from: value))
    }
}
