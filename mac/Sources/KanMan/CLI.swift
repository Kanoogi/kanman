import Foundation
import Darwin

/// KanMan does nothing itself: every answer comes from the `kanoogi` CLI, run with `--json`.
/// The app depends only on the CLI's documented schema (cli/SCHEMA.md, `kanoogi.cli/1`).
enum CLI {
    static let schema = "kanoogi.cli/1"

    struct Failure: Error, LocalizedError, Equatable {
        let code: String
        let message: String
        var errorDescription: String? { message }
        /// Exit 3 / not_signed_in / signin_expired: show the sign-in screen.
        var needsSignIn: Bool { ["not_signed_in", "signin_expired"].contains(code) }
    }

    /// How to start the CLI: an executable and the arguments that come before the command.
    /// KANMAN_CLI (a dist/kanoogi.mjs you are working on, run with Node) wins; otherwise the
    /// single-file binary inside the app (Contents/MacOS/kanoogi, Node built in), so a user needs
    /// no Node. An older build that carries only Resources/kanoogi.mjs still runs with Node.
    static let launcher: (exe: String, prefix: [String])? = {
        let env = ProcessInfo.processInfo.environment
        let fm = FileManager.default
        if let dev = env["KANMAN_CLI"], fm.fileExists(atPath: dev) {
            if dev.hasSuffix(".mjs") || dev.hasSuffix(".js") { return node.map { ($0, [dev]) } }
            return fm.isExecutableFile(atPath: dev) ? (dev, []) : nil
        }
        if let bin = Bundle.main.path(forAuxiliaryExecutable: "kanoogi"), fm.isExecutableFile(atPath: bin) { return (bin, []) }
        if let mjs = Bundle.main.path(forResource: "kanoogi", ofType: "mjs") { return node.map { ($0, [mjs]) } }
        return nil
    }()

    /// Node 20 or newer, only for KANMAN_CLI=<.mjs> (development). KANMAN_NODE picks one.
    static let node: String? = {
        let fm = FileManager.default
        if let env = ProcessInfo.processInfo.environment["KANMAN_NODE"], fm.isExecutableFile(atPath: env) { return env }
        var candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
        let nvm = (NSHomeDirectory() as NSString).appendingPathComponent(".nvm/versions/node")
        if let versions = try? fm.contentsOfDirectory(atPath: nvm) {
            let sorted = versions.sorted { $0.compare($1, options: .numeric) == .orderedDescending }
            candidates += sorted.map { "\(nvm)/\($0)/bin/node" }
        }
        return candidates.first(where: { fm.isExecutableFile(atPath: $0) })
    }()

    /// Run `kanoogi <args> --json` and decode `data` as T.
    static func run<T: Decodable>(_ args: [String], as type: T.Type = T.self) async throws -> Envelope<T> {
        guard let launcher else { throw Failure(code: "no_cli", message: "The kanoogi CLI is missing from KanMan.app. Reinstall KanMan from its Kanoogi store page.") }
        let data = try await launch(launcher.exe, launcher.prefix + args + ["--json"],
                                    timeout: args == ["builds", "status"] ? 10 : nil)
        let decoder = JSONDecoder()
        if let failed = try? decoder.decode(FailedEnvelope.self, from: data), failed.ok == false {
            throw Failure(code: failed.error.code, message: failed.error.message)
        }
        do {
            let env = try decoder.decode(Envelope<T>.self, from: data)
            guard env.schema == schema else { throw Failure(code: "schema", message: "The kanoogi CLI speaks \(env.schema); this KanMan expects \(schema).") }
            return env
        } catch let f as Failure {
            throw f
        } catch {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw Failure(code: "bad_answer", message: "Could not read the CLI's answer (\(error.localizedDescription)): \(text.prefix(300))")
        }
    }

    // The JSON envelope on stdout carries success and failure. Waiting for a
    // second Foundation exit notification after EOF could stall the next poll.
    static func launch(_ exe: String, _ args: [String], timeout: TimeInterval? = nil) async throws -> Data {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
            DispatchQueue.global(qos: .userInitiated).async {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: exe)
                p.arguments = args
                var env = ProcessInfo.processInfo.environment
                env["NO_COLOR"] = "1"
                env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
                p.environment = env
                let out = Pipe()
                p.standardOutput = out
                p.standardError = FileHandle.nullDevice
                do { try p.run() } catch {
                    cont.resume(throwing: Failure(code: "launch", message: "Could not run the kanoogi CLI: \(error.localizedDescription)"))
                    return
                }
                do {
                    let data = try readResponse(out.fileHandleForReading, timeout: timeout)
                    cont.resume(returning: data)
                } catch {
                    if p.isRunning { p.terminate() }
                    cont.resume(throwing: error)
                }
            }
        }
    }

    // A local status command never needs to wait for a user or network.
    // Bound the entire read, including a stalled partial response. Other
    // commands (e.g. interactive sign-in) retain their normal time limits.
    private static func readResponse(_ handle: FileHandle, timeout: TimeInterval?) throws -> Data {
        defer { try? handle.close() }
        guard let timeout else { return try handle.readToEnd() ?? Data() }
        let deadline = ContinuousClock.now.advanced(by: .seconds(timeout))
        var fd = pollfd(fd: handle.fileDescriptor, events: Int16(POLLIN), revents: 0)
        var buffer = [UInt8](repeating: 0, count: 16384)
        var data = Data()
        while true {
            let left = ContinuousClock.now.duration(to: deadline).components
            let ms = left.seconds * 1000 + left.attoseconds / 1_000_000_000_000_000
            let result = ms > 0 ? Darwin.poll(&fd, 1, Int32(clamping: ms)) : 0
            if result == 0 {
                throw Failure(code: "timeout", message: "Local build status timed out. Retrying automatically.")
            }
            if result < 0 && errno == EINTR { continue }
            guard result > 0 else { throw POSIXError(.EIO) }
            let n = buffer.withUnsafeMutableBytes { Darwin.read(fd.fd, $0.baseAddress, $0.count) }
            if n < 0 && errno == EINTR { continue }
            guard n >= 0 else { throw POSIXError(.EIO) }
            if n == 0 { return data }
            data.append(contentsOf: buffer.prefix(n))
        }
    }
}
struct Envelope<T: Decodable>: Decodable {
    let schema: String
    let command: String
    let ok: Bool
    let api: String?
    let organization: Organization?
    let data: T
}

struct FailedEnvelope: Decodable {
    struct E: Decodable { let code: String; let message: String }
    let ok: Bool
    let error: E
}
