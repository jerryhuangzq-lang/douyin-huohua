import Foundation

struct FriendList: Decodable, Equatable {
    let names: [String]
    let scheduled: Bool?

    static func load() -> Self? {
        let override = ProcessInfo.processInfo.environment["HUOHUA_HOME"]
        let directory = if let override, !override.isEmpty {
            URL(fileURLWithPath: override, isDirectory: true)
        } else {
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".douyin-huohua", isDirectory: true)
        }
        return read(at: directory.appendingPathComponent("list.json"))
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
