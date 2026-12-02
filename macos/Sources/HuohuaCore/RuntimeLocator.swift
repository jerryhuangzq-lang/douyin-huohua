import Foundation

/// Resolved filesystem paths for the embedded Node binary and JS core files.
public struct RuntimePaths: Sendable, Equatable {
    public let nodeURL: URL
    public let coreDirectoryURL: URL
    public let scriptURL: URL
    public let configURL: URL

    public init(nodeURL: URL, coreDirectoryURL: URL) {
        self.nodeURL = nodeURL.standardizedFileURL
        self.coreDirectoryURL = coreDirectoryURL.standardizedFileURL
        self.scriptURL = self.coreDirectoryURL
            .appendingPathComponent("scripts/huohua.js", isDirectory: false)
            .standardizedFileURL
        self.configURL = self.coreDirectoryURL
            .appendingPathComponent("config.json", isDirectory: false)
            .standardizedFileURL
    }
}

/// Resolves bundled runtime paths and validates the app bundle install location.
public enum RuntimeLocator {
    public static let nodeOverrideEnvKey = "HUOHUA_NODE"
    public static let coreOverrideEnvKey = "HUOHUA_CORE"

    public static func resolve(
        bundleURL: URL = Bundle.main.bundleURL,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> RuntimePaths {
        let baseBundle = bundleURL.standardizedFileURL
        let defaultNode = baseBundle.appendingPathComponent("Contents/Helpers/node", isDirectory: false)
        let defaultCore = baseBundle.appendingPathComponent("Contents/Resources/core", isDirectory: true)

        let nodeURL = overrideURL(from: environment[nodeOverrideEnvKey], isDirectory: false) ?? defaultNode
        let coreURL = overrideURL(from: environment[coreOverrideEnvKey], isDirectory: true) ?? defaultCore

        return RuntimePaths(nodeURL: nodeURL, coreDirectoryURL: coreURL)
    }

    /// Returns `true` only when `bundleURL` lives under `/Applications` or `~/Applications`
    /// and is not running from an App Translocation path.
    public static func installLocationOK(
        bundleURL: URL,
        homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> Bool {
        let standardizedBundle = bundleURL.standardizedFileURL
        let resolvedBundle = bundleURL.resolvingSymlinksInPath().standardizedFileURL

        if containsAppTranslocation(standardizedBundle) || containsAppTranslocation(resolvedBundle) {
            return false
        }

        let systemApplications = URL(fileURLWithPath: "/Applications", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        let userApplications = homeDirectory
            .appendingPathComponent("Applications", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL

        return isDescendant(resolvedBundle, of: systemApplications)
            || isDescendant(resolvedBundle, of: userApplications)
    }

    private static func overrideURL(from rawValue: String?, isDirectory: Bool) -> URL? {
        guard let trimmed = rawValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty
        else {
            return nil
        }
        let expanded = (trimmed as NSString).expandingTildeInPath
        return URL(fileURLWithPath: expanded, isDirectory: isDirectory).standardizedFileURL
    }

    private static func containsAppTranslocation(_ url: URL) -> Bool {
        url.pathComponents.contains { $0.caseInsensitiveCompare("AppTranslocation") == .orderedSame }
    }

    private static func isDescendant(_ candidate: URL, of directory: URL) -> Bool {
        let candidateComponents = candidate.pathComponents
        let directoryComponents = directory.pathComponents
        guard candidateComponents.count > directoryComponents.count else {
            return false
        }
        return Array(candidateComponents.prefix(directoryComponents.count)) == directoryComponents
    }
}
