import Darwin
import Foundation

/// A single line of output emitted by a child process.
public struct OutputLine: Sendable, Equatable {
    public enum Stream: String, Sendable, Equatable {
        case stdout
        case stderr
    }

    public let stream: Stream
    public let text: String

    public init(stream: Stream, text: String) {
        self.stream = stream
        self.text = text
    }
}

/// Process exit reason mirrored as a `Sendable`, `Equatable` value.
public enum ProcessTerminationReason: Sendable, Equatable {
    case exit
    case uncaughtSignal
}

/// Final completion status of a subprocess run.
public struct ProcessResult: Sendable, Equatable {
    public let exitCode: Int32
    public let terminationReason: ProcessTerminationReason
    public let wasCancelled: Bool

    public init(exitCode: Int32, terminationReason: ProcessTerminationReason, wasCancelled: Bool) {
        self.exitCode = exitCode
        self.terminationReason = terminationReason
        self.wasCancelled = wasCancelled
    }
}

/// Handle to a running subprocess with streamed output lines, cancellation, and completion waiting.
public final class RunningProcess: Sendable {
    public let lines: AsyncStream<OutputLine>
    private let coordinator: ProcessCoordinator

    fileprivate init(lines: AsyncStream<OutputLine>, coordinator: ProcessCoordinator) {
        self.lines = lines
        self.coordinator = coordinator
    }

    /// Awaits process completion after all buffered output lines have been emitted.
    public func wait() async -> ProcessResult {
        await coordinator.wait()
    }

    /// Sends `SIGTERM`, escalating to `SIGKILL` after the configured grace period if still running.
    public func cancel() {
        Task {
            await coordinator.cancel()
        }
    }
}

/// Asynchronous `Process` wrapper that streams stdout/stderr lines without blocking the main thread.
public enum ProcessRunner {
    public static func start(
        executableURL: URL,
        arguments: [String] = [],
        workingDirectoryURL: URL? = nil,
        environment: [String: String]? = nil,
        terminationGracePeriod: Duration = .seconds(2)
    ) throws -> RunningProcess {
        let (lineStream, lineContinuation) = AsyncStream<OutputLine>.makeStream()
        let coordinator = try ProcessCoordinator(
            executableURL: executableURL,
            arguments: arguments,
            workingDirectoryURL: workingDirectoryURL,
            environment: environment,
            terminationGracePeriod: terminationGracePeriod,
            lineContinuation: lineContinuation
        )
        return RunningProcess(lines: lineStream, coordinator: coordinator)
    }

    /// Starts a process, collects all output lines, and awaits completion.
    public static func run(
        executableURL: URL,
        arguments: [String] = [],
        workingDirectoryURL: URL? = nil,
        environment: [String: String]? = nil,
        terminationGracePeriod: Duration = .seconds(2)
    ) async throws -> (result: ProcessResult, lines: [OutputLine]) {
        let running = try start(
            executableURL: executableURL,
            arguments: arguments,
            workingDirectoryURL: workingDirectoryURL,
            environment: environment,
            terminationGracePeriod: terminationGracePeriod
        )
        return await withTaskCancellationHandler {
            var collected: [OutputLine] = []
            for await line in running.lines {
                collected.append(line)
            }
            let result = await running.wait()
            return (result, collected)
        } onCancel: {
            running.cancel()
        }
    }
}

private enum ProcessEvent: Sendable {
    case chunk(OutputLine.Stream, Data)
    case eof(OutputLine.Stream)
    case terminated(Int32, ProcessTerminationReason)
    case drainTimeout
}

private actor ProcessCoordinator {
    // Allow brief draining after termination in case an orphaned child keeps a pipe fd open.
    private static let postTerminationDrainGrace: Duration = .milliseconds(200)

    private let process: Process
    private let stdoutHandle: FileHandle
    private let stderrHandle: FileHandle
    private let eventContinuation: AsyncStream<ProcessEvent>.Continuation
    private let lineContinuation: AsyncStream<OutputLine>.Continuation
    private let gracePeriod: Duration

    private var stdoutBuffer = Data()
    private var stderrBuffer = Data()
    private var stdoutEOF = false
    private var stderrEOF = false
    private var termination: (exitCode: Int32, reason: ProcessTerminationReason)?
    private var wasCancelled = false
    private var isFinished = false
    private var finishedResult: ProcessResult?
    private var waiters: [CheckedContinuation<ProcessResult, Never>] = []
    private var killTask: Task<Void, Never>?
    private var drainTask: Task<Void, Never>?

    init(
        executableURL: URL,
        arguments: [String],
        workingDirectoryURL: URL?,
        environment: [String: String]?,
        terminationGracePeriod: Duration,
        lineContinuation: AsyncStream<OutputLine>.Continuation
    ) throws {
        let (eventStream, eventContinuation) = AsyncStream<ProcessEvent>.makeStream()
        let process = Process()
        process.executableURL = executableURL
        process.arguments = arguments
        process.currentDirectoryURL = workingDirectoryURL
        if let environment {
            process.environment = environment
        }
        process.standardInput = FileHandle.nullDevice

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe

        self.process = process
        self.stdoutHandle = stdoutPipe.fileHandleForReading
        self.stderrHandle = stderrPipe.fileHandleForReading
        self.eventContinuation = eventContinuation
        self.lineContinuation = lineContinuation
        self.gracePeriod = terminationGracePeriod

        stdoutPipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                eventContinuation.yield(.eof(.stdout))
            } else {
                eventContinuation.yield(.chunk(.stdout, data))
            }
        }
        stderrPipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                eventContinuation.yield(.eof(.stderr))
            } else {
                eventContinuation.yield(.chunk(.stderr, data))
            }
        }
        process.terminationHandler = { terminatedProcess in
            let reason: ProcessTerminationReason = terminatedProcess.terminationReason == .uncaughtSignal
                ? .uncaughtSignal
                : .exit
            eventContinuation.yield(.terminated(terminatedProcess.terminationStatus, reason))
        }

        do {
            try process.run()
        } catch {
            stdoutPipe.fileHandleForReading.readabilityHandler = nil
            stderrPipe.fileHandleForReading.readabilityHandler = nil
            process.terminationHandler = nil
            eventContinuation.finish()
            lineContinuation.finish()
            throw error
        }

        Task {
            await self.pump(eventStream)
        }
    }

    func wait() async -> ProcessResult {
        if let finishedResult {
            return finishedResult
        }
        return await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }

    func cancel() {
        guard !wasCancelled else { return }
        wasCancelled = true
        guard !isFinished, termination == nil else { return }

        let pid = process.processIdentifier
        guard pid > 0 else { return }
        if process.isRunning {
            process.terminate()
        }

        let grace = gracePeriod
        killTask = Task { [weak self] in
            do {
                try await Task.sleep(for: grace)
            } catch {
                return
            }
            await self?.forceKillIfStillRunning(pid: pid)
        }
    }

    private func forceKillIfStillRunning(pid: pid_t) {
        guard !isFinished, termination == nil, process.isRunning, process.processIdentifier == pid else {
            return
        }
        _ = Darwin.kill(pid, SIGKILL)
    }

    private func pump(_ eventStream: AsyncStream<ProcessEvent>) async {
        for await event in eventStream {
            switch event {
            case let .chunk(stream, data):
                appendChunk(data, from: stream)
                if termination != nil {
                    scheduleDrainTimeout()
                }
            case let .eof(stream):
                markEOF(for: stream)
                if termination != nil, stdoutEOF, stderrEOF {
                    finish()
                }
            case let .terminated(exitCode, reason):
                termination = (exitCode, reason)
                killTask?.cancel()
                killTask = nil
                if stdoutEOF, stderrEOF {
                    finish()
                } else {
                    scheduleDrainTimeout()
                }
            case .drainTimeout:
                if termination != nil {
                    finish()
                }
            }
        }
        if !isFinished {
            finish()
        }
    }

    private func scheduleDrainTimeout() {
        drainTask?.cancel()
        let continuation = eventContinuation
        let delay = Self.postTerminationDrainGrace
        drainTask = Task {
            do {
                try await Task.sleep(for: delay)
            } catch {
                return
            }
            continuation.yield(.drainTimeout)
        }
    }

    private func appendChunk(_ data: Data, from stream: OutputLine.Stream) {
        switch stream {
        case .stdout:
            stdoutBuffer.append(data)
            emitCompleteLines(from: &stdoutBuffer, stream: .stdout)
        case .stderr:
            stderrBuffer.append(data)
            emitCompleteLines(from: &stderrBuffer, stream: .stderr)
        }
    }

    private func markEOF(for stream: OutputLine.Stream) {
        switch stream {
        case .stdout:
            stdoutEOF = true
            flushTrailingBuffer(&stdoutBuffer, stream: .stdout)
        case .stderr:
            stderrEOF = true
            flushTrailingBuffer(&stderrBuffer, stream: .stderr)
        }
    }

    private func emitCompleteLines(from buffer: inout Data, stream: OutputLine.Stream) {
        let newline: UInt8 = 0x0A
        let carriageReturn: UInt8 = 0x0D
        var searchStart = buffer.startIndex

        while let newlineIndex = buffer[searchStart...].firstIndex(of: newline) {
            var lineSlice = buffer[searchStart..<newlineIndex]
            if lineSlice.last == carriageReturn {
                lineSlice = lineSlice.dropLast()
            }
            let text = String(decoding: lineSlice, as: UTF8.self)
            lineContinuation.yield(OutputLine(stream: stream, text: text))
            searchStart = buffer.index(after: newlineIndex)
        }

        if searchStart > buffer.startIndex {
            buffer.removeSubrange(buffer.startIndex..<searchStart)
        }
    }

    private func flushTrailingBuffer(_ buffer: inout Data, stream: OutputLine.Stream) {
        guard !buffer.isEmpty else { return }
        let text = String(decoding: buffer, as: UTF8.self)
        lineContinuation.yield(OutputLine(stream: stream, text: text))
        buffer.removeAll(keepingCapacity: false)
    }

    private func finish() {
        guard !isFinished else { return }
        isFinished = true

        drainTask?.cancel()
        drainTask = nil
        killTask?.cancel()
        killTask = nil

        stdoutHandle.readabilityHandler = nil
        stderrHandle.readabilityHandler = nil

        flushTrailingBuffer(&stdoutBuffer, stream: .stdout)
        flushTrailingBuffer(&stderrBuffer, stream: .stderr)

        lineContinuation.finish()
        eventContinuation.finish()

        let term = termination ?? (-1, .exit)
        let result = ProcessResult(
            exitCode: term.exitCode,
            terminationReason: term.reason,
            wasCancelled: wasCancelled
        )
        finishedResult = result

        let pending = waiters
        waiters.removeAll()
        for waiter in pending {
            waiter.resume(returning: result)
        }
    }
}
