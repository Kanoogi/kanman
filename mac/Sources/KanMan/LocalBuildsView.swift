import SwiftUI

struct LocalResults: Decodable {
    let builds: [Build]
    let rejected: Int
    var gameTests: [GameTest]? = nil

    struct GameTest: Decodable, Identifiable {
        struct Client: Decodable {
            let pid: Int
            let app: String
            let url: String?
            let exitCode: Int?
        }
        let id, game, title, owner, session, machine, location, display, state, mode: String
        let startedAt: TimeInterval
        let clients: [Client]
        var active: Bool { ["starting", "running", "retained"].contains(state) }
    }

    struct Build: Decodable, Identifiable {
        let game, repo, branch, recipe, target, status: String
        let updatedAt: TimeInterval
        let head: String?
        let jobs: [Job]
        var id: String { game }
    }

    struct Job: Decodable, Identifiable {
        let id: Int
        let sha, state: String
        let updatedAt: TimeInterval
        let counts: Counts?
        let gates: [String: String]?
        let checksum: String?
    }

    struct Counts: Decodable {
        let pass, fail, skipped, cancelled: Int
    }
}

@MainActor
final class LocalBuildRefresh: ObservableObject {
    @Published private(set) var results: LocalResults?
    @Published private(set) var problem: String?
    @Published private(set) var refreshing = false

    private let load: () async throws -> LocalResults

    init(load: @escaping () async throws -> LocalResults = {
        try await CLI.run(["builds", "status"], as: LocalResults.self).data
    }) {
        self.load = load
    }

    func watch(interval: Duration = .seconds(30)) async {
        while !Task.isCancelled {
            await refresh()
            do { try await Task.sleep(for: interval) } catch { return }
        }
    }

    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        do {
            results = try await load()
            problem = nil
        } catch {
            results = nil
            if let failure = error as? CLI.Failure, failure.code == "timeout" {
                problem = failure.message
            } else {
                problem = "Check the local CLI and build folder permissions. Retrying automatically."
            }
        }
    }
}

struct LocalBuildsView: View {
    @StateObject private var monitor = LocalBuildRefresh()

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Local Builds").font(.largeTitle.bold())
                    Text("Build reports on this Mac · All local projects").foregroundStyle(.secondary)
                }
                Spacer()
                Button { Task { await monitor.refresh() } } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }.disabled(monitor.refreshing)
            }
            if let problem = monitor.problem {
                ContentUnavailableView("Cannot read build reports", systemImage: "exclamationmark.triangle", description: Text(problem))
            } else if let results = monitor.results {
                if results.rejected > 0 {
                    Label("\(results.rejected) invalid or unreadable reports omitted", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                }
                let tests = results.gameTests ?? []
                if results.builds.isEmpty && tests.isEmpty {
                    ContentUnavailableView("No local builds", systemImage: "hammer",
                        description: Text("Connect a build controller by saving a status file in the CLI’s builds folder."))
                } else {
                    ScrollView {
                        LazyVStack(spacing: 18) {
                            ForEach(tests.filter { $0.active }) { test in
                                GameTestPanel(test: test)
                            }
                            ForEach(results.builds) { build in
                                BuildPanel(build: build)
                            }
                            ForEach(tests.filter { !$0.active }) { test in
                                GameTestPanel(test: test)
                            }
                        }
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(22)
        .task { await monitor.watch() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { await monitor.refresh() }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)) { _ in
            Task { await monitor.refresh() }
        }
    }
}

private struct GameTestPanel: View {
    let test: LocalResults.GameTest

    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 7) {
                HStack {
                    Text(test.title).font(.headline)
                    StatusLabel(state: test.state)
                    Spacer()
                    Label(test.mode, systemImage: test.mode == "silent" ? "speaker.slash" : "speaker.wave.2")
                }
                Text("Game test · \(test.game) · \(test.machine) · \(test.location) \(test.display)")
                HStack {
                    if let url = URL(string: test.session), url.scheme == "codex", url.host == "threads" {
                        Link(destination: url) { Label(test.owner, systemImage: "arrow.up.right.square") }
                            .help(test.session)
                    }
                    Text(Date(timeIntervalSince1970: test.startedAt).ISO8601Format())
                }
                ForEach(test.clients, id: \.pid) { client in
                    HStack {
                        Text("\(client.app) · PID \(String(client.pid))").monospaced()
                        if let code = client.exitCode { Text("Exited \(code)") }
                    }
                    if let url = client.url { Text(verbatim: url).font(.caption) }
                }
                Text(test.id).font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
            .padding(6)
        }
    }
}

private struct BuildPanel: View {
    let build: LocalResults.Build

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(build.repo).font(.title2.bold())
                StatusLabel(state: build.status)
                Spacer()
                Text(Date(timeIntervalSince1970: build.updatedAt), format: .dateTime.month().day().hour().minute())
                    .foregroundStyle(.secondary).help("Last controller update")
            }
            HStack {
                Label(build.branch, systemImage: "arrow.triangle.branch")
                Text(build.head.map { String($0.prefix(12)) } ?? "Unknown revision").monospaced()
                    .textSelection(.enabled).help(build.head ?? "")
                Spacer()
                Text("\(build.target)  /  \(build.recipe)").foregroundStyle(.secondary)
            }
            Divider()
            Text("Recent jobs").font(.headline)
            ForEach(build.jobs) { job in
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(job.sha).monospaced().textSelection(.enabled)
                        if let gates = job.gates {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 185), alignment: .leading)], alignment: .leading, spacing: 8) {
                                ForEach(gates.keys.sorted(), id: \.self) { name in
                                    StatusLabel(state: gates[name] ?? "unknown", title: name)
                                }
                            }
                        }
                        if let digest = job.checksum {
                            Text("Receipt SHA-256").foregroundStyle(.secondary)
                            Text(digest).font(.caption.monospaced()).textSelection(.enabled)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 10)
                } label: {
                    HStack {
                        Text("#\(job.id)").bold()
                        Text(String(job.sha.prefix(10))).monospaced()
                        StatusLabel(state: job.state)
                        Spacer()
                        Text(Date(timeIntervalSince1970: job.updatedAt), format: .dateTime.month().day().hour().minute())
                            .foregroundStyle(.secondary)
                    }
                    if let c = job.counts {
                        Text("\(c.pass) passed · \(c.fail) failed · \(c.skipped) skipped · \(c.cancelled) cancelled")
                            .monospacedDigit().foregroundStyle(.secondary)
                    }
                }
                Divider()
            }
        }
        .padding(18)
        .background(.background, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(.quaternary))
    }
}

private struct StatusLabel: View {
    let state: String
    var title: String? = nil

    private var appearance: (String, Color, String) {
        switch state {
        case "passed": return ("checkmark.circle.fill", .green, "Passed")
        case "failed": return ("xmark.circle.fill", .red, "Failed")
        case "building", "running": return ("gearshape.2.fill", .blue, "Running")
        case "retained": return ("pin", .blue, "Retained")
        case "finished": return ("stop.circle", .secondary, "Finished")
        case "review": return ("hand.raised.fill", .orange, "Review needed")
        case "pending", "queued": return ("clock", .blue, "Waiting")
        case "stale": return ("exclamationmark.triangle.fill", .orange, "Update overdue")
        default: return ("exclamationmark.circle", .orange, state.capitalized)
        }
    }

    var body: some View {
        Label(title ?? appearance.2, systemImage: appearance.0)
            .font(.callout.weight(.medium)).foregroundStyle(appearance.1)
            .help(appearance.2).accessibilityValue(appearance.2)
    }
}
