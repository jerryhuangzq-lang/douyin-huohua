import Darwin
import Foundation

struct AutomaticRunResult: Codable, Equatable {
    let startedAt: Date
    let summary: String?
    let exitCode: Int32
    let reason: String?
    let hint: String?
    let details: RunDetails?
    let needsAutomationPermission: Bool?

    init?(
        startedAt: Date, exitCode: Int32, result: RunResult?, details: RunDetails?,
        reason: String?, hint: String? = nil, needsAutomationPermission: Bool = false
    ) {
        guard exitCode != 0 || result != nil else { return nil }
        if exitCode == 0, let result, result.sent == 0, result.failed == 0,
           details?.untried.isEmpty != false,
           result.skipped == 0 || (details?.skipped.count == result.skipped &&
               details?.skipped.allSatisfy({ $0.reason == "sent_today" }) == true) {
            return nil
        }
        self.startedAt = startedAt
        self.exitCode = exitCode
        if let result {
            let untried = details?.untried.count ?? 0
            summary = untried > 0 ? "\(result.summaryText) · 未处理 \(untried)" : result.summaryText
        } else {
            summary = nil
        }
        self.reason = reason ?? (details?.skipped.contains { $0.reason == "pending" } == true
            ? "上次发送结果待核实"
            : nil)
        self.hint = hint
        self.details = details
        self.needsAutomationPermission = needsAutomationPermission
    }

    static func load(in directory: URL) -> Self? {
        let url = directory.appendingPathComponent("automatic-result.json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    func save(in directory: URL) throws {
        if let current = Self.load(in: directory), current.startedAt > startedAt { return }
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        let url = directory.appendingPathComponent("automatic-result.json")
        let temporary = directory.appendingPathComponent(UUID().uuidString)
        let data = try JSONEncoder().encode(self)
        guard FileManager.default.createFile(atPath: temporary.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard rename(temporary.path, url.path) == 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
    }
}

struct AutomaticStatus {
    struct Ledger: Decodable {
        let date: String
        let done: Bool?
        let pending: [String]?
        let sent: [String: String]?

        func covers(_ names: [String]) -> Bool {
            let sentNames = Set((sent ?? [:]).keys.compactMap { key in
                key.lastIndex(of: "|").map { key[..<$0].trimmingCharacters(in: .whitespacesAndNewlines) }
            })
            return names.allSatisfy { sentNames.contains($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
    }

    let result: AutomaticRunResult?
    let ledger: Ledger?
    let taskInProgress: Bool

    init(result: AutomaticRunResult?, ledger: Ledger?, taskInProgress: Bool = false) {
        self.result = result
        self.ledger = ledger
        self.taskInProgress = taskInProgress
    }

    static func load(in directory: URL = FriendList.directory) -> Self {
        let taskInProgress = runLockHeld(in: directory)
        let history = try? Data(contentsOf: directory.appendingPathComponent("last-run.json"))
        return Self(
            result: AutomaticRunResult.load(in: directory),
            ledger: history.flatMap { try? JSONDecoder().decode(Ledger.self, from: $0) },
            taskInProgress: taskInProgress
        )
    }

    private static func runLockHeld(in directory: URL) -> Bool {
        let descriptor = open(directory.appendingPathComponent("run.lock").path, O_RDONLY | O_CLOEXEC)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        // Node uses lockf, which takes a POSIX record lock on this same file.
        var query = flock()
        query.l_type = Int16(F_WRLCK)
        query.l_whence = Int16(SEEK_SET)
        return fcntl(descriptor, F_GETLK, &query) == 0 && query.l_type != Int16(F_UNLCK)
    }

    func message(at now: Date, time: Date?, list: FriendList?, enabled: Bool, approval: Bool) -> String {
        guard enabled else { return "自动续火花已关闭" }
        if approval { return "等待系统批准" }
        guard let list, !list.names.isEmpty else { return "名单缺失或为空，已暂停" }
        guard list.scheduled == true else { return "名单设为手动，已暂停" }

        let calendar = DailySendTime.calendar
        let todayResult = result.flatMap { calendar.isDate($0.startedAt, inSameDayAs: now) ? $0 : nil }
        let todayLedger = ledger.flatMap { $0.date == Self.format(now, as: "yyyy-MM-dd") ? $0 : nil }
        if taskInProgress { return "续火花任务正在运行" }
        if let todayLedger {
            let pendingInList = todayLedger.pending?.contains(where: { list.names.contains($0) }) == true
            if todayLedger.done == true && pendingInList {
                return "有会话待核实，今天已停止自动发送"
            }
            if todayLedger.done == true, todayResult?.exitCode == 0 { return "今天已完成自动检查" }
            if !pendingInList && todayLedger.covers(list.names) { return "今日发送已结束" }
            if todayLedger.done == true { return "今天已停止自动发送" }
        }

        if let time {
            let threshold = Self.format(time, as: "HH:mm")
            if Self.format(now, as: "HH:mm") < threshold {
                return "北京时间 \(threshold) 后检查"
            }
        }
        if let todayResult, todayResult.exitCode != 0 {
            return "\(todayResult.reason ?? "上次自动检查未完成")，下次检查会重试"
        }
        return time == nil ? "按后台检查间隔运行" : "等待后台检查"
    }

    static func format(_ date: Date, as format: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = DailySendTime.calendar
        formatter.timeZone = DailySendTime.calendar.timeZone
        formatter.dateFormat = format
        return formatter.string(from: date)
    }
}
