import Foundation
import HuohuaCore
import os
import ServiceManagement
import XCTest

private final class MockAppService: AppServiceManaging {
    enum Call: Equatable, Sendable {
        case register
        case unregister
    }

    private struct State: Sendable {
        var status: SMAppService.Status
        var registerError: Error?
        var unregisterError: Error?
        var calls: [Call] = []
    }

    private let state: OSAllocatedUnfairLock<State>

    init(
        status: SMAppService.Status,
        registerError: Error? = nil,
        unregisterError: Error? = nil
    ) {
        self.state = OSAllocatedUnfairLock(
            initialState: State(
                status: status,
                registerError: registerError,
                unregisterError: unregisterError
            )
        )
    }

    var calls: [Call] {
        state.withLock { $0.calls }
    }

    var status: SMAppService.Status {
        state.withLock { $0.status }
    }

    func register() throws {
        try state.withLock { s in
            s.calls.append(.register)
            if let error = s.registerError {
                throw error
            }
        }
    }

    func unregister() throws {
        try state.withLock { s in
            s.calls.append(.unregister)
            if let error = s.unregisterError {
                throw error
            }
        }
    }
}

private final class InMemoryScheduleStore: ScheduleStateStore {
    private struct State: Sendable {
        var scheduleDesired: Bool
        var lastRegisteredCDHash: String?
    }

    private let state: OSAllocatedUnfairLock<State>

    init(scheduleDesired: Bool, lastRegisteredCDHash: String?) {
        self.state = OSAllocatedUnfairLock(
            initialState: State(
                scheduleDesired: scheduleDesired,
                lastRegisteredCDHash: lastRegisteredCDHash
            )
        )
    }

    var scheduleDesired: Bool {
        get { state.withLock { $0.scheduleDesired } }
        set { state.withLock { $0.scheduleDesired = newValue } }
    }

    var lastRegisteredCDHash: String? {
        get { state.withLock { $0.lastRegisteredCDHash } }
        set { state.withLock { $0.lastRegisteredCDHash = newValue } }
    }
}

private struct FakeCDHashProvider: CDHashProviding {
    let hash: String?

    func currentCDHash() -> String? {
        hash
    }
}

private struct TestServiceError: Error {}

final class ScheduleControllerTests: XCTestCase {
    func testRefreshNoOpWhenCDHashUnchanged() throws {
        let service = MockAppService(status: .enabled)
        let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v1")
        )

        let outcome = try controller.refreshIfNeeded(currentCDHash: "hash-v1")

        XCTAssertEqual(outcome, .skipped)
        XCTAssertEqual(service.calls, [])
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v1")
    }

    func testRefreshReRegistersAndUpdatesStoreWhenCDHashChangedAndEnabled() throws {
        let service = MockAppService(status: .enabled)
        let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
        )

        let outcome = try controller.refreshIfNeeded(currentCDHash: "hash-v2")

        XCTAssertEqual(outcome, .refreshed)
        XCTAssertEqual(service.calls, [.unregister, .register])
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v2")
    }

    func testRefreshNoOpWhenScheduleDesiredIsFalse() throws {
        let service = MockAppService(status: .enabled)
        let store = InMemoryScheduleStore(scheduleDesired: false, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
        )

        let outcome = try controller.refreshIfNeeded(currentCDHash: "hash-v2")

        XCTAssertEqual(outcome, .skipped)
        XCTAssertEqual(service.calls, [])
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v1")
    }

    func testRefreshDoesNotUpdateRecordWhenRegisterThrows() {
        let service = MockAppService(status: .enabled, registerError: TestServiceError())
        let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
        )

        XCTAssertThrowsError(try controller.refreshIfNeeded(currentCDHash: "hash-v2"))
        XCTAssertEqual(service.calls, [.unregister, .register])
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v1")
    }

    func testRefreshNoOpWhenRequiresApprovalOrNotRegistered() throws {
        for status in [SMAppService.Status.requiresApproval, .notRegistered, .notFound] {
            let service = MockAppService(status: status)
            let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
            let controller = ScheduleController(
                service: service,
                store: store,
                cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
            )

            let outcome = try controller.refreshIfNeeded(currentCDHash: "hash-v2")

            XCTAssertEqual(outcome, .skipped)
            XCTAssertEqual(service.calls, [])
            XCTAssertEqual(store.lastRegisteredCDHash, "hash-v1")
        }
    }

    func testRefreshIgnoresUnregisterFailureIfRegisterSucceeds() throws {
        let service = MockAppService(status: .enabled, unregisterError: TestServiceError())
        let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
        )

        let outcome = try controller.refreshIfNeeded(currentCDHash: "hash-v2")

        XCTAssertEqual(outcome, .refreshed)
        XCTAssertEqual(service.calls, [.unregister, .register])
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v2")
    }

    func testLegacyCLIPlistDetectionInTempDirectory() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("huohua-launchagents-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let names = [
            "com.jerryhuang.douyin-huohua.plist",
            "com.alice.douyin-huohua.plist",
            "com.jerryhuang.douyin-huohua.app.plist",
            "com..douyin-huohua.plist",
            "com.other.agent.plist",
        ]
        for name in names {
            try Data().write(to: tempDir.appendingPathComponent(name))
        }
        let fakeDir = tempDir.appendingPathComponent("com.dir.douyin-huohua.plist", isDirectory: true)
        try FileManager.default.createDirectory(at: fakeDir, withIntermediateDirectories: true)

        let controller = ScheduleController(
            service: MockAppService(status: .notRegistered),
            store: InMemoryScheduleStore(scheduleDesired: false, lastRegisteredCDHash: nil),
            cdhashProvider: FakeCDHashProvider(hash: nil),
            launchAgentsDirectory: tempDir
        )

        let found = controller.legacyCLIPlists().map(\.lastPathComponent)
        XCTAssertEqual(found, ["com.alice.douyin-huohua.plist", "com.jerryhuang.douyin-huohua.plist"])

        let missingController = ScheduleController(
            service: MockAppService(status: .notRegistered),
            store: InMemoryScheduleStore(scheduleDesired: false, lastRegisteredCDHash: nil),
            cdhashProvider: FakeCDHashProvider(hash: nil),
            launchAgentsDirectory: tempDir.appendingPathComponent("nonexistent", isDirectory: true)
        )
        XCTAssertEqual(missingController.legacyCLIPlists(), [])
    }

    func testSecurityCDHashProviderReturnsValidHexIfSigned() {
        if let cdhash = SecurityCDHashProvider().currentCDHash() {
            XCTAssertFalse(cdhash.isEmpty)
            XCTAssertEqual(cdhash.count % 2, 0)
            let isLowerHex = cdhash.unicodeScalars.allSatisfy { scalar in
                ("0"..."9").contains(scalar) || ("a"..."f").contains(scalar)
            }
            XCTAssertTrue(isLowerHex, "Unexpected CDHash format: \(cdhash)")
        }
    }

    func testEnableDisableAndUserDefaultsStoreRoundTrip() throws {
        let suiteName = "com.jerryhuang.douyin-huohua.tests.\(UUID().uuidString)"
        let store = UserDefaultsScheduleStore(suiteName: suiteName)
        defer { UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName) }

        let service = MockAppService(status: .enabled)
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-init")
        )

        XCTAssertFalse(controller.scheduleDesired)
        let statusAfterEnable = try controller.enable()
        XCTAssertEqual(statusAfterEnable, .enabled)
        XCTAssertTrue(store.scheduleDesired)
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-init")

        try controller.disable()
        XCTAssertFalse(store.scheduleDesired)
        XCTAssertNil(store.lastRegisteredCDHash)
        XCTAssertEqual(service.calls, [.register, .unregister])
    }

    func testEnableLeavesScheduleDesiredFalseWhenRegisterThrows() {
        let service = MockAppService(status: .notRegistered, registerError: TestServiceError())
        let store = InMemoryScheduleStore(scheduleDesired: false, lastRegisteredCDHash: nil)
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-init")
        )

        XCTAssertThrowsError(try controller.enable())
        XCTAssertEqual(service.calls, [.register])
        XCTAssertFalse(store.scheduleDesired)
        XCTAssertNil(store.lastRegisteredCDHash)
    }

    func testEnableLeavesExistingStateUnchangedWhenRegisterThrows() {
        let service = MockAppService(status: .enabled, registerError: TestServiceError())
        let store = InMemoryScheduleStore(scheduleDesired: true, lastRegisteredCDHash: "hash-v1")
        let controller = ScheduleController(
            service: service,
            store: store,
            cdhashProvider: FakeCDHashProvider(hash: "hash-v2")
        )

        XCTAssertThrowsError(try controller.enable(currentCDHash: "hash-v2"))
        XCTAssertEqual(service.calls, [.register])
        XCTAssertTrue(store.scheduleDesired)
        XCTAssertEqual(store.lastRegisteredCDHash, "hash-v1")
    }
}
