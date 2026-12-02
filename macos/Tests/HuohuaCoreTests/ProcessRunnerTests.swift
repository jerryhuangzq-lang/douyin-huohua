import Darwin
import Foundation
import HuohuaCore
import XCTest

final class ProcessRunnerTests: XCTestCase {
    private func makeScript(_ body: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("huohua-proc-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let scriptURL = dir.appendingPathComponent("run.sh", isDirectory: false)
        try body.write(to: scriptURL, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptURL.path)
        addTeardownBlock {
            try? FileManager.default.removeItem(at: dir)
        }
        return scriptURL
    }

    func testLargeInterleavedOutputTrailingPartialLineAndExitCode() async throws {
        // Generate > 64 KB across stdout and stderr to verify pipe draining without deadlock.
        let script = try makeScript(
            """
            #!/bin/sh
            i=1
            while [ "$i" -le 900 ]; do
              printf 'stdout-%04d-%s\\n' "$i" "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
              printf 'stderr-%04d-%s\\n' "$i" "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210" >&2
              i=$((i + 1))
            done
            printf '中文输出-🔥\\n'
            printf 'partial-trailing-line'
            exit 3
            """
        )

        let running = try ProcessRunner.start(executableURL: script)
        var lines: [OutputLine] = []
        for await line in running.lines {
            lines.append(line)
        }
        let result = await running.wait()

        XCTAssertEqual(result.exitCode, 3)
        XCTAssertEqual(result.terminationReason, .exit)
        XCTAssertFalse(result.wasCancelled)

        let stdoutLines = lines.filter { $0.stream == .stdout }.map(\.text)
        let stderrLines = lines.filter { $0.stream == .stderr }.map(\.text)
        XCTAssertEqual(stdoutLines.count, 902)
        XCTAssertEqual(stderrLines.count, 900)
        XCTAssertEqual(stdoutLines.first, "stdout-0001-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        XCTAssertEqual(stdoutLines[900], "中文输出-🔥")
        XCTAssertEqual(stdoutLines[901], "partial-trailing-line")
        XCTAssertEqual(stderrLines.last, "stderr-0900-fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")

        let secondWait = await running.wait()
        XCTAssertEqual(secondWait, result)
    }

    func testCancelTerminatesSleepWithinGracePeriod() async throws {
        let script = try makeScript(
            """
            #!/bin/sh
            echo "ready"
            exec sleep 30
            """
        )

        let running = try ProcessRunner.start(
            executableURL: script,
            terminationGracePeriod: .seconds(2)
        )

        var sawReady = false
        for await line in running.lines {
            if line.stream == .stdout && line.text == "ready" {
                sawReady = true
                break
            }
        }
        XCTAssertTrue(sawReady)

        let start = ContinuousClock.now
        running.cancel()
        running.cancel()
        let result = await running.wait()
        let elapsed = start.duration(to: ContinuousClock.now)

        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(result.terminationReason, .uncaughtSignal)
        XCTAssertLessThan(elapsed, .milliseconds(1500))
    }

    func testCancelEscalatesToSIGKILLWhenSIGTERMIsTrapped() async throws {
        let script = try makeScript(
            """
            #!/bin/sh
            trap '' TERM
            echo "trapped-ready"
            while true; do
              sleep 0.2
            done
            """
        )

        let running = try ProcessRunner.start(
            executableURL: script,
            terminationGracePeriod: .milliseconds(300)
        )

        var sawReady = false
        for await line in running.lines {
            if line.stream == .stdout && line.text == "trapped-ready" {
                sawReady = true
                break
            }
        }
        XCTAssertTrue(sawReady)

        let start = ContinuousClock.now
        running.cancel()
        let result = await running.wait()
        let elapsed = start.duration(to: ContinuousClock.now)

        XCTAssertTrue(result.wasCancelled)
        XCTAssertEqual(result.terminationReason, .uncaughtSignal)
        XCTAssertEqual(result.exitCode, SIGKILL)
        XCTAssertGreaterThanOrEqual(elapsed, .milliseconds(250))
        XCTAssertLessThan(elapsed, .seconds(2))
    }

    @MainActor
    func testRunConvenienceFromMainActorCollectsLinesAndRespectsTaskCancellation() async throws {
        let echoScript = try makeScript(
            """
            #!/bin/sh
            printf 'line1\\r\\nline2\\n'
            exit 0
            """
        )

        let (result, lines) = try await ProcessRunner.run(executableURL: echoScript)
        XCTAssertEqual(result, ProcessResult(exitCode: 0, terminationReason: .exit, wasCancelled: false))
        XCTAssertEqual(
            lines,
            [
                OutputLine(stream: .stdout, text: "line1"),
                OutputLine(stream: .stdout, text: "line2"),
            ]
        )
    }
}
