import Foundation

struct FriendList: Decodable, Equatable {
    let names: [String]
    let scheduled: Bool?

    static var directory: URL {
        let override = ProcessInfo.processInfo.environment["HUOHUA_HOME"]
        return if let override, !override.isEmpty {
            URL(fileURLWithPath: override, isDirectory: true)
        } else {
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".douyin-huohua", isDirectory: true)
        }
    }

    static func load() -> Self? {
        read(at: directory.appendingPathComponent("list.json"))
    }

    static func read(at url: URL) -> Self? {
        guard let data = try? Data(contentsOf: url),
              let list = try? JSONDecoder().decode(Self.self, from: data),
              list.names.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        else { return nil }
        return list
    }
}

struct RunResult: Equatable {
    let sent: Int
    let skipped: Int
    let failed: Int
    let date: Date

    var summaryText: String {
        if skipped > 0 {
            "已发送 \(sent) · 跳过 \(skipped) · 失败 \(failed)"
        } else {
            "已发送 \(sent) · 失败 \(failed)"
        }
    }

    init?(output: String, date: Date = .now) {
        guard let match = output.prefixMatch(of: /^续火花: sent ([0-9]+), skipped ([0-9]+), failed ([0-9]+)/),
              let sent = Int(match.1), let skipped = Int(match.2), let failed = Int(match.3)
        else { return nil }
        self.sent = sent
        self.skipped = skipped
        self.failed = failed
        self.date = date
    }
}

struct RunDetails: Codable, Equatable, Sendable {
    struct Entry: Codable, Equatable, Sendable {
        let name: String
        let reason: String
    }

    let failed: [Entry]
    let skipped: [Entry]
    let untried: [String]

    var hasAny: Bool {
        !failed.isEmpty || !skipped.isEmpty || !untried.isEmpty
    }

    init(failed: [Entry] = [], skipped: [Entry] = [], untried: [String] = []) {
        self.failed = failed
        self.skipped = skipped
        self.untried = untried
    }

    init?(output: String) {
        let prefix = "续火花详情: "
        guard output.hasPrefix(prefix),
              let data = String(output.dropFirst(prefix.count)).data(using: .utf8),
              let decoded = try? JSONDecoder().decode(Self.self, from: data)
        else { return nil }
        self = decoded
    }

    static func localizedReason(_ raw: String) -> String {
        switch raw {
        case "sent_today": "今天已发过"
        case "pending": "上次结果待核实"
        case "duplicate": "有同名会话"
        case "refresh_list": "无法核对身份，请刷新会话"
        default:
            if raw.contains("refresh the saved list") { "无法核对身份，请刷新会话" }
            else if raw.contains("page has no focus") { "Chrome 不在前台" }
            else if raw.contains("title mismatch") { "打开的会话对不上" }
            else if raw.contains("not found in the chat list") { "列表里没找到" }
            else if raw.contains("chat editor did not appear") { "聊天输入框没出现" }
            else { raw }
        }
    }
}
