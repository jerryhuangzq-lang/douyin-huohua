import Foundation
import os
import Security
import ServiceManagement

/// Protocol abstraction over `SMAppService` for offline unit testing.
public protocol AppServiceManaging: Sendable {
    var status: SMAppService.Status { get }
    func register() throws
    func unregister() throws
}

/// Real `SMAppService.agent(plistName:)` wrapper storing only the plist name (`Sendable`).
public struct SystemAppService: AppServiceManaging {
    public static let defaultPlistName = "com.jerryhuang.douyin-huohua.app.plist"

    public let plistName: String

    public init(plistName: String = defaultPlistName) {
        self.plistName = plistName
    }

    public var status: SMAppService.Status {
        SMAppService.agent(plistName: plistName).status
    }

    public func register() throws {
        try SMAppService.agent(plistName: plistName).register()
    }

    public func unregister() throws {
        try SMAppService.agent(plistName: plistName).unregister()
    }
}

/// Persistent preference and last-registered CDHash state used by `ScheduleController`.
public protocol ScheduleStateStore: AnyObject, Sendable {
    var scheduleDesired: Bool { get set }
    var lastRegisteredCDHash: String? { get set }
}

/// Thread-safe `UserDefaults`-backed `ScheduleStateStore`.
public final class UserDefaultsScheduleStore: ScheduleStateStore {
    private let suiteName: String?
    private let scheduleDesiredKey: String
    private let lastRegisteredCDHashKey: String

    public init(
        suiteName: String? = nil,
        keyPrefix: String = "com.jerryhuang.douyin-huohua."
    ) {
        self.suiteName = suiteName
        self.scheduleDesiredKey = keyPrefix + "scheduleDesired"
        self.lastRegisteredCDHashKey = keyPrefix + "lastRegisteredCDHash"
    }

    private var defaults: UserDefaults {
        if let suiteName {
            return UserDefaults(suiteName: suiteName) ?? .standard
        }
        return .standard
    }

    public var scheduleDesired: Bool {
        get { defaults.bool(forKey: scheduleDesiredKey) }
        set { defaults.set(newValue, forKey: scheduleDesiredKey) }
    }

    public var lastRegisteredCDHash: String? {
        get { defaults.string(forKey: lastRegisteredCDHashKey) }
        set { defaults.set(newValue, forKey: lastRegisteredCDHashKey) }
    }
}

/// Provides the current bundle/process CDHash hex string.
public protocol CDHashProviding: Sendable {
    func currentCDHash() -> String?
}

/// Reads the live process's whole-bundle CDHash via `SecCodeCopySelf` and `SecCodeCopySigningInformation`.
public struct SecurityCDHashProvider: CDHashProviding {
    public init() {}

    public func currentCDHash() -> String? {
        var code: SecCode?
        guard SecCodeCopySelf(SecCSFlags(), &code) == errSecSuccess, let code else {
            return nil
        }

        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, SecCSFlags(), &staticCode) == errSecSuccess, let staticCode else {
            return nil
        }

        var infoCF: CFDictionary?
        guard SecCodeCopySigningInformation(staticCode, SecCSFlags(), &infoCF) == errSecSuccess,
              let info = infoCF as? [String: Any],
              let uniqueData = info[kSecCodeInfoUnique as String] as? Data
        else {
            return nil
        }

        return uniqueData.map { String(format: "%02x", $0) }.joined()
    }
}

/// Result of `ScheduleController.refreshIfNeeded(currentCDHash:)`.
public enum ScheduleRefreshResult: Sendable, Equatable {
    case skipped
    case refreshed
}

/// Coordinates `SMAppService` registration, ad-hoc CDHash LWCR refresh, and legacy CLI plist detection.
public struct ScheduleController: Sendable {
    private let service: any AppServiceManaging
    private let store: any ScheduleStateStore
    private let cdhashProvider: any CDHashProviding
    private let launchAgentsDirectory: URL

    public init(
        service: any AppServiceManaging = SystemAppService(),
        store: any ScheduleStateStore = UserDefaultsScheduleStore(),
        cdhashProvider: any CDHashProviding = SecurityCDHashProvider(),
        launchAgentsDirectory: URL? = nil
    ) {
        self.service = service
        self.store = store
        self.cdhashProvider = cdhashProvider
        self.launchAgentsDirectory = (
            launchAgentsDirectory
                ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        ).standardizedFileURL
    }

    public var status: SMAppService.Status {
        service.status
    }

    public var scheduleDesired: Bool {
        store.scheduleDesired
    }

    public func enable(currentCDHash: String? = nil) throws -> SMAppService.Status {
        try service.register()
        store.scheduleDesired = true
        store.lastRegisteredCDHash = resolvedCDHash(explicit: currentCDHash)
        return service.status
    }

    public func disable() throws {
        store.scheduleDesired = false
        store.lastRegisteredCDHash = nil
        try service.unregister()
    }

    /// Re-registers the agent when the app bundle's CDHash changes while scheduling is active,
    /// avoiding macOS LWCR launch constraint violations after ad-hoc overwrite updates.
    @discardableResult
    public func refreshIfNeeded(currentCDHash: String? = nil) throws -> ScheduleRefreshResult {
        guard store.scheduleDesired else {
            return .skipped
        }
        guard let hash = resolvedCDHash(explicit: currentCDHash) else {
            return .skipped
        }
        guard store.lastRegisteredCDHash != hash else {
            return .skipped
        }
        guard service.status == .enabled else {
            return .skipped
        }

        try? service.unregister()
        try service.register()
        store.lastRegisteredCDHash = hash
        return .refreshed
    }

    /// Finds legacy CLI LaunchAgent plists matching `com.*.douyin-huohua.plist`.
    public func legacyCLIPlists() -> [URL] {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(
            at: launchAgentsDirectory,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }

        return entries
            .filter { url in
                let name = url.lastPathComponent
                guard name.hasPrefix("com."),
                      name.hasSuffix(".douyin-huohua.plist"),
                      name.count > "com..douyin-huohua.plist".count
                else {
                    return false
                }
                let values = try? url.resourceValues(forKeys: [.isDirectoryKey])
                return values?.isDirectory != true
            }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private func resolvedCDHash(explicit: String?) -> String? {
        guard let candidate = explicit ?? cdhashProvider.currentCDHash(), !candidate.isEmpty else {
            return nil
        }
        return candidate
    }
}
