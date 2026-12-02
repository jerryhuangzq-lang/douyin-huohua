import Foundation
import HuohuaCore
import XCTest

final class RuntimeLocatorTests: XCTestCase {
    func testResolvesBundlePathsByDefault() {
        let bundleURL = URL(fileURLWithPath: "/Applications/DouyinHuohua.app", isDirectory: true)
        let paths = RuntimeLocator.resolve(bundleURL: bundleURL, environment: [:])

        XCTAssertEqual(paths.nodeURL.path, "/Applications/DouyinHuohua.app/Contents/Helpers/node")
        XCTAssertEqual(paths.coreDirectoryURL.path, "/Applications/DouyinHuohua.app/Contents/Resources/core")
        XCTAssertEqual(paths.scriptURL.path, "/Applications/DouyinHuohua.app/Contents/Resources/core/scripts/huohua.js")
        XCTAssertEqual(paths.configURL.path, "/Applications/DouyinHuohua.app/Contents/Resources/core/config.json")
    }

    func testEnvironmentOverridesTakePrecedence() {
        let bundleURL = URL(fileURLWithPath: "/Applications/DouyinHuohua.app", isDirectory: true)
        let paths = RuntimeLocator.resolve(
            bundleURL: bundleURL,
            environment: [
                "HUOHUA_NODE": "/opt/homebrew/bin/node",
                "HUOHUA_CORE": "/tmp/custom-core/",
            ]
        )

        XCTAssertEqual(paths.nodeURL.path, "/opt/homebrew/bin/node")
        XCTAssertEqual(paths.coreDirectoryURL.path, "/tmp/custom-core")
        XCTAssertEqual(paths.scriptURL.path, "/tmp/custom-core/scripts/huohua.js")
        XCTAssertEqual(paths.configURL.path, "/tmp/custom-core/config.json")
    }

    func testEmptyEnvironmentOverridesAreIgnored() {
        let bundleURL = URL(fileURLWithPath: "/Applications/DouyinHuohua.app", isDirectory: true)
        let paths = RuntimeLocator.resolve(
            bundleURL: bundleURL,
            environment: [
                "HUOHUA_NODE": "   ",
                "HUOHUA_CORE": "",
            ]
        )

        XCTAssertEqual(paths.nodeURL.path, "/Applications/DouyinHuohua.app/Contents/Helpers/node")
        XCTAssertEqual(paths.coreDirectoryURL.path, "/Applications/DouyinHuohua.app/Contents/Resources/core")
    }

    func testInstallLocationAcceptsSystemAndUserApplications() {
        let home = URL(fileURLWithPath: "/Users/tester", isDirectory: true)

        XCTAssertTrue(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Applications/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )
        XCTAssertTrue(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Applications/Tools/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )
        XCTAssertTrue(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Users/tester/Applications/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )
    }

    func testInstallLocationRejectsDownloadsPrefixTrickAndTranslocation() throws {
        let home = URL(fileURLWithPath: "/Users/tester", isDirectory: true)

        XCTAssertFalse(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Users/tester/Downloads/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )
        XCTAssertFalse(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Applications", isDirectory: true),
                homeDirectory: home
            )
        )
        XCTAssertFalse(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/ApplicationsExtra/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )
        XCTAssertFalse(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(
                    fileURLWithPath: "/private/var/folders/ab/cd/T/AppTranslocation/1234-ABCD/d/DouyinHuohua.app",
                    isDirectory: true
                ),
                homeDirectory: home
            )
        )
        XCTAssertFalse(
            RuntimeLocator.installLocationOK(
                bundleURL: URL(fileURLWithPath: "/Applications/AppTranslocation/DouyinHuohua.app", isDirectory: true),
                homeDirectory: home
            )
        )

        let tempHome = FileManager.default.temporaryDirectory
            .appendingPathComponent("huohua-locator-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempHome) }

        let appsDir = tempHome.appendingPathComponent("Applications", isDirectory: true)
        let downloadsApp = tempHome.appendingPathComponent("Downloads/DouyinHuohua.app", isDirectory: true)
        try FileManager.default.createDirectory(at: appsDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: downloadsApp, withIntermediateDirectories: true)
        let symlinkApp = appsDir.appendingPathComponent("DouyinHuohua.app", isDirectory: true)
        try FileManager.default.createSymbolicLink(at: symlinkApp, withDestinationURL: downloadsApp)

        XCTAssertFalse(RuntimeLocator.installLocationOK(bundleURL: symlinkApp, homeDirectory: tempHome))
    }
}
