import Foundation

enum DailySendTime {
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 28_800) ?? .current
        return calendar
    }

    static var defaultValue: Date {
        calendar.date(from: DateComponents(year: 2000, month: 1, day: 1, hour: 21, minute: 0)) ?? .now
    }

    static func load(in directory: URL = FriendList.directory) -> Date? {
        guard let value = try? String(contentsOf: file(in: directory), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
              value.wholeMatch(of: /^([01][0-9]|2[0-3]):([0-5][0-9])$/) != nil
        else { return nil }
        let parts = value.split(separator: ":").compactMap { Int($0) }
        guard let hour = parts.first, let minute = parts.last else { return nil }
        return calendar.date(from: DateComponents(year: 2000, month: 1, day: 1, hour: hour, minute: minute))
    }

    static func save(_ date: Date?, in directory: URL = FriendList.directory) throws {
        let url = file(in: directory)
        guard let date else {
            do {
                try FileManager.default.removeItem(at: url)
            } catch let error as CocoaError where error.code == .fileNoSuchFile {
                return
            }
            return
        }
        let hour = calendar.component(.hour, from: date)
        let minute = calendar.component(.minute, from: date)
        let value = String(format: "%02d:%02d", hour, minute)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try value.write(to: url, atomically: true, encoding: .utf8)
    }

    private static func file(in directory: URL) -> URL {
        directory.appendingPathComponent("schedule-time", isDirectory: false)
    }
}
