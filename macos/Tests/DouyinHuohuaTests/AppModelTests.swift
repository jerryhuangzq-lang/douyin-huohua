import Foundation
import HuohuaCore
import os
import ServiceManagement
import XCTest
@testable import DouyinHuohua

final class AppModelTests: XCTestCase {
    func testDailyTimeRoundTripsAsBeijingWallClock() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let date = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-04T16:05:00Z"))
        XCTAssertNil(DailySendTime.load(in: directory))
        try DailySendTime.save(date, in: directory)
        let path = directory.appendingPathComponent("schedule-time")
        XCTAssertEqual(try String(contentsOf: path, encoding: .utf8), "00:05")
        let restored = try XCTUnwrap(DailySendTime.load(in: directory))
        XCTAssertEqual(DailySendTime.calendar.component(.hour, from: restored), 0)
        XCTAssertEqual(DailySendTime.calendar.component(.minute, from: restored), 5)
        try DailySendTime.save(nil, in: directory)
        XCTAssertNil(DailySendTime.load(in: directory))
    }

    @MainActor
    func testInstallGatePrecedesLegacyRemoval() {
        let model = model(installed: false, legacy: { XCTFail("Install location must be checked first"); return [] })
        model.setSchedule(true)
        XCTAssertEqual(model.prompt, .installLocation)
        XCTAssertEqual(model.state, .idle)
    }

    @MainActor
    func testLegacyPromptCanBeCancelledWithoutStartingAChild() {
        let fake = URL(fileURLWithPath: "/fixtures/com.test.douyin-huohua.plist")
        let service = Service()
        let model = model(service: service, legacy: { [fake] })
        model.setSchedule(true)
        XCTAssertEqual(model.prompt, .legacyTasks)
        XCTAssertEqual(service.calls, [])
        model.dismissPrompt()
        XCTAssertNil(model.prompt)
        XCTAssertEqual(model.state, .idle)
        XCTAssertEqual(service.calls, [])
    }

    @MainActor
    func testLegacyRemovalPrecedesRegistration() async {
        let file = URL(fileURLWithPath: "/fixtures/com.test.douyin-huohua.plist")
        let service = Service()
        var files = [file]
        let model = model(service: service, legacy: { files }, start: { url, args, _, env in
            XCTAssertEqual(service.calls, [])
            XCTAssertEqual(url.path, "/bin/bash")
            XCTAssertEqual(args.last, "--uninstall")
            XCTAssertEqual(env?["HUOHUA_LABEL"], "com.test.douyin-huohua")
            files = []
            return Child(finished: true)
        })
        model.setSchedule(true)
        model.dismissPrompt()
        await model.confirmLegacyRemoval()?.value
        XCTAssertEqual(service.calls, ["register"])
        XCTAssertTrue(model.scheduleOn)
    }

    @MainActor
    func testLegacyRemovalUsesPlistLabelAndRemovesDifferentlyNamedOriginal() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("com.filename.douyin-huohua.plist")
        let plist = try PropertyListSerialization.data(
            fromPropertyList: ["Label": "com.actual.douyin-huohua", "RunAtLoad": true], format: .binary, options: 0
        )
        try plist.write(to: file)
        let service = Service()
        let model = model(service: service, legacy: { FileManager.default.fileExists(atPath: file.path) ? [file] : [] },
                          start: { _, _, _, environment in
            XCTAssertEqual(environment?["HUOHUA_LABEL"], "com.actual.douyin-huohua")
            return Child(finished: true)
        })
        model.setSchedule(true)
        await model.confirmLegacyRemoval()?.value
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(service.calls, ["register"])
    }

    @MainActor
    func testQuitBeforeLegacyChildStartsPreventsRemovalAndRegistration() async {
        let file = URL(fileURLWithPath: "/fixtures/com.test.douyin-huohua.plist")
        let service = Service()
        let model = model(service: service, legacy: { [file] })
        model.setSchedule(true)
        let operation = model.confirmLegacyRemoval()
        XCTAssertEqual(model.state, .togglingSchedule)
        XCTAssertFalse(model.hasChild)
        XCTAssertNil(model.cancelForQuit())
        await operation?.value
        XCTAssertEqual(model.state, .idle)
        XCTAssertEqual(service.calls, [])
    }

    func testScheduledLogKeepsCompleteUTF8LinesAtCutoff() {
        let data = Data("首行中文\n保留行\n".utf8)
        let limit = Data("保留行\n".utf8).count
        XCTAssertEqual(String(data: ScheduledRun.recentLogLines(data, limit: limit), encoding: .utf8), "保留行\n")
        XCTAssertEqual(String(data: ScheduledRun.recentLogLines(data, limit: limit + 2), encoding: .utf8), "保留行\n")
        XCTAssertTrue(ScheduledRun.recentLogLines(Data("中文".utf8), limit: 2).isEmpty)
    }

    @MainActor
    func testRefreshRunsOnlyOnceAndFailureShowsRecovery() {
        let service = Service(status: .enabled, fails: true)
        let model = model(service: service, desired: true)
        model.refreshOnLaunch()
        model.refreshOnLaunch()
        XCTAssertEqual(service.calls, ["unregister", "register"])
        XCTAssertNotNil(model.refreshWarning)
    }

    @MainActor
    func testQuitCancelsChildAndPreventsStartingAnother() async {
        let child = Child()
        var starts = 0
        let (started, signal) = AsyncStream<Void>.makeStream()
        let model = model(start: { _, _, _, _ in
            starts += 1
            signal.yield()
            signal.finish()
            return child
        })
        let task = Task { await model.pick() }
        for await _ in started { break }
        XCTAssertEqual(model.state, .picking)
        await model.runNow()
        _ = await model.cancelForQuit()?.wait()
        await task.value
        XCTAssertTrue(child.cancelled)
        XCTAssertEqual(starts, 1)
    }

    @MainActor
    func testRunWithNoFriendsDoesNotLaunchAndReadFailureClearsCount() async {
        let current = ListFixture(FriendList(names: ["Fixture"], scheduled: true))
        let model = model(loadFriendList: { current.value })
        model.refreshFriendList()
        XCTAssertEqual(model.friendCount, 1)
        current.value = nil
        await model.runNow()
        XCTAssertEqual(model.friendCount, 0)
    }

    @MainActor
    func testEnabledScheduleDistinguishesManualAndMissingLists() {
        let service = Service(status: .enabled)
        let current = ListFixture(FriendList(names: ["Fixture"], scheduled: false))
        let model = model(service: service, loadFriendList: { current.value })
        model.refreshOnLaunch()
        model.refreshFriendList()
        XCTAssertTrue(model.scheduleNeedsListMode)
        current.value = FriendList(names: ["Fixture"], scheduled: true)
        model.refreshFriendList()
        XCTAssertFalse(model.scheduleNeedsListMode)
        current.value = nil
        model.refreshFriendList()
        XCTAssertFalse(model.scheduleNeedsListMode)
        XCTAssertTrue(model.scheduleMissingList)
    }

    @MainActor
    func testEmptyListPreventsRegistration() {
        let service = Service()
        let model = model(service: service, loadFriendList: { FriendList(names: [], scheduled: true) })
        model.setSchedule(true)
        XCTAssertEqual(service.calls, [])
        XCTAssertEqual(model.diagnostics?.title, "还没选好友")
    }

    @MainActor
    func testEachSendReplacesThePreviousResult() async {
        let outputs = [
            ["续火花: sent 4, skipped 0, failed 0"],
            ["今天已发过，跳过 4 个会话。", "续火花: sent 0, skipped 4, failed 0"],
            [],
        ]
        var run = 0
        let model = model(start: { _, _, _, _ in
            defer { run += 1 }
            return Child(finished: true, lines: outputs[run])
        })
        await model.runNow()
        XCTAssertEqual(model.lastResult?.sent, 4)
        await model.runNow()
        XCTAssertEqual(model.lastResult?.skipped, 4)
        XCTAssertEqual(model.lastRunMessage, "今天已发过，跳过 4 个会话。")
        await model.runNow()
        XCTAssertNil(model.lastResult)
        XCTAssertEqual(model.lastRunMessage, "本次没有发送")
    }

    @MainActor
    func testPendingSendShowsWarningAlongsideCurrentCounts() async {
        let model = model(start: { _, _, _, _ in
            Child(finished: true, lines: [
                "上次发送结果待核实，今天跳过：Fixture",
                "续火花: sent 0, skipped 1, failed 0",
            ], exitCode: 1)
        })
        await model.runNow()
        XCTAssertEqual(model.lastResult?.skipped, 1)
        XCTAssertEqual(model.diagnostics?.title, "上次发送结果待核实")
    }

    func testCountsParseFromCLIOutput() {
        let date = Date(timeIntervalSince1970: 100)
        let result = RunResult(output: "续火花: sent 4, skipped 48, failed 2, not tried 9 (aborted: no page focus)", date: date)
        XCTAssertEqual(result?.sent, 4)
        XCTAssertEqual(result?.skipped, 48)
        XCTAssertEqual(result?.failed, 2)
        XCTAssertEqual(result?.date, date)
        XCTAssertEqual(result?.summaryText, "已发送 4 · 跳过 48 · 失败 2")
        XCTAssertEqual(RunResult(output: "续火花: sent 4, skipped 0, failed 1", date: date)?.summaryText, "已发送 4 · 失败 1")
        XCTAssertNil(RunResult(output: "fatal: unavailable", date: date))
    }

    func testRunDetailsParseFromCLIOutput() {
        let valid = RunDetails(
            output: #"续火花详情: {"failed":[{"name":"A","reason":"open chat: title mismatch"}],"skipped":[{"name":"B","reason":"sent_today"}],"untried":["C"]}"#
        )
        XCTAssertEqual(
            valid,
            RunDetails(
                failed: [.init(name: "A", reason: "open chat: title mismatch")],
                skipped: [.init(name: "B", reason: "sent_today")],
                untried: ["C"]
            )
        )
        XCTAssertEqual(valid?.hasAny, true)

        let empty = RunDetails(output: #"续火花详情: {"failed":[],"skipped":[],"untried":[]}"#)
        XCTAssertEqual(empty, RunDetails())
        XCTAssertEqual(empty?.hasAny, false)

        XCTAssertNil(RunDetails(output: "续火花: sent 1, skipped 0, failed 0"))
        XCTAssertNil(RunDetails(output: ""))
        XCTAssertNil(RunDetails(output: "续火花详情: {not-json"))
        XCTAssertNil(RunDetails(output: "续火花详情: {}"))
    }

    func testRunDetailsReasonMapping() {
        XCTAssertEqual(
            RunDetails.localizedReason("open chat: page has no focus (Chrome in background, tab hidden or screen locked)"),
            "Chrome 不在前台"
        )
        XCTAssertEqual(RunDetails.localizedReason(#"open chat: opened chat title mismatch (title: "x")"#), "打开的会话对不上")
        XCTAssertEqual(RunDetails.localizedReason("open chat: not found in the chat list"), "列表里没找到")
        XCTAssertEqual(RunDetails.localizedReason("chat editor did not appear"), "聊天输入框没出现")
        XCTAssertEqual(RunDetails.localizedReason("sent_today"), "今天已发过")
        XCTAssertEqual(RunDetails.localizedReason("pending"), "上次结果待核实")
        XCTAssertEqual(RunDetails.localizedReason("duplicate"), "有同名会话")
        XCTAssertEqual(RunDetails.localizedReason("refresh_list"), "无法核对身份，请刷新会话")
        XCTAssertEqual(
            RunDetails.localizedReason("Saved conversation identity no longer matches; refresh the saved list"),
            "无法核对身份，请刷新会话"
        )
        XCTAssertEqual(
            RunDetails.localizedReason("Conversation name is ambiguous; refresh the saved list"),
            "无法核对身份，请刷新会话"
        )
        XCTAssertEqual(RunDetails.localizedReason("emoji item: NO_ITEM"), "emoji item: NO_ITEM")
    }

    @MainActor
    func testRunDetailsClearedOnNewSendAndIgnoreMalformedLine() async {
        let outputs: [[String]] = [
            [
                "续火花: sent 0, skipped 1, failed 1",
                #"续火花详情: {"failed":[{"name":"Alice","reason":"chat editor did not appear"}],"skipped":[{"name":"Bob","reason":"duplicate"}],"untried":[]}"#,
            ],
            ["续火花: sent 1, skipped 0, failed 0"],
            ["续火花: sent 1, skipped 0, failed 0", "续火花详情: {broken"],
        ]
        let pendingChild = Child(lines: outputs[1])
        let (started, signal) = AsyncStream<Void>.makeStream()
        var run = 0
        let model = model(start: { _, _, _, _ in
            defer { run += 1 }
            if run == 1 {
                signal.yield()
                signal.finish()
                return pendingChild
            }
            return Child(finished: true, lines: outputs[run])
        })

        await model.runNow()
        XCTAssertEqual(model.lastDetails?.failed, [.init(name: "Alice", reason: "chat editor did not appear")])
        XCTAssertEqual(model.lastDetails?.skipped, [.init(name: "Bob", reason: "duplicate")])

        let secondRun = Task { await model.runNow() }
        for await _ in started { break }
        XCTAssertNil(model.lastDetails)
        pendingChild.finish()
        await secondRun.value
        XCTAssertNil(model.lastDetails)

        await model.runNow()
        XCTAssertNotNil(model.lastResult)
        XCTAssertEqual(model.lastResult?.sent, 1)
        XCTAssertNil(model.lastDetails)
    }

    @MainActor
    private func model(
        installed: Bool = true, service: Service = Service(), desired: Bool = false,
        legacy: @escaping @MainActor () -> [URL] = { [] },
        loadFriendList: @escaping @MainActor () -> FriendList? = { FriendList(names: ["Fixture"], scheduled: true) },
        start: @escaping AppModel.StartProcess = { _, _, _, _ in XCTFail("Unexpected child process"); return Child(finished: true) }
    ) -> AppModel {
        AppModel(
            schedule: ScheduleController(service: service, store: Store(desired: desired), cdhashProvider: Hash()),
            paths: RuntimePaths(nodeURL: URL(fileURLWithPath: "/fixture/node"), coreDirectoryURL: URL(fileURLWithPath: "/fixture")),
            installLocationOK: { installed }, legacyPlists: legacy, loadFriendList: loadFriendList, startProcess: start
        )
    }
}

@MainActor
private final class ListFixture {
    var value: FriendList?
    init(_ value: FriendList?) { self.value = value }
}

private final class Service: AppServiceManaging {
    private let storage: OSAllocatedUnfairLock<(SMAppService.Status, [String])>
    private let fails: Bool

    init(status: SMAppService.Status = .notRegistered, fails: Bool = false) {
        storage = OSAllocatedUnfairLock(initialState: (status, []))
        self.fails = fails
    }

    var status: SMAppService.Status { storage.withLock { $0.0 } }
    var calls: [String] { storage.withLock { $0.1 } }

    func register() throws {
        try storage.withLock {
            $0.1.append("register")
            if fails { throw CocoaError(.fileWriteNoPermission) }
            $0.0 = .enabled
        }
    }

    func unregister() throws {
        storage.withLock { $0.1.append("unregister"); $0.0 = .notRegistered }
    }
}

private final class Store: ScheduleStateStore {
    private let storage: OSAllocatedUnfairLock<(Bool, String?)>
    init(desired: Bool) { storage = OSAllocatedUnfairLock(initialState: (desired, "previous")) }
    var scheduleDesired: Bool {
        get { storage.withLock { $0.0 } }
        set { storage.withLock { $0.0 = newValue } }
    }
    var lastRegisteredCDHash: String? {
        get { storage.withLock { $0.1 } }
        set { storage.withLock { $0.1 = newValue } }
    }
}

private struct Hash: CDHashProviding {
    func currentCDHash() -> String? { "current" }
}

private final class Child: AppChildProcess {
    let lines: AsyncStream<OutputLine>
    private let output: AsyncStream<OutputLine>.Continuation
    private let state = OSAllocatedUnfairLock(initialState: false)
    var cancelled: Bool { state.withLock { $0 } }
    private let exitCode: Int32
    init(finished: Bool = false, lines initialOutput: [String] = [], exitCode: Int32 = 0) {
        self.exitCode = exitCode
        (lines, output) = AsyncStream.makeStream()
        for text in initialOutput { output.yield(OutputLine(stream: .stdout, text: text)) }
        if finished { output.finish() }
    }
    func cancel() {
        state.withLock { $0 = true }
        output.finish()
    }
    func finish() {
        output.finish()
    }
    func wait() async -> ProcessResult {
        ProcessResult(exitCode: exitCode, terminationReason: .exit, wasCancelled: cancelled)
    }
}
