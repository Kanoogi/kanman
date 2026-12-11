import SwiftUI

/// Loads one CLI answer when shown (and on Refresh), with its own loading and error state.
struct Loaded<T, Content: View>: View {
    let key: String
    let load: () async throws -> T
    @ViewBuilder let content: (T, @escaping () -> Void) -> Content
    @State private var value: T?
    @State private var error: String?
    @State private var loading = false

    var body: some View {
        Group {
            if let value {
                content(value, { Task { await reload() } })
            } else if let error {
                VStack(alignment: .leading) { ErrorBox(message: error); Button("Try Again") { Task { await reload() } } }.padding(20)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: key) { value = nil; await reload() }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        do { value = try await load(); error = nil } catch { self.error = error.localizedDescription }
    }
}

struct GamePicker: View {
    @EnvironmentObject var model: AppModel
    @Binding var selected: String?
    var body: some View {
        Picker("Game", selection: $selected) {
            Text("Choose a game").tag(String?.none)
            ForEach(model.games) { g in Text(g.name).tag(String?.some(g.slug)) }
        }
        .frame(maxWidth: 320)
    }
}

// MARK: - Releases

struct ReleasesView: View {
    @EnvironmentObject var model: AppModel
    @Binding var selected: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack { GamePicker(selected: $selected); Spacer() }.padding(14)
            Divider()
            if let slug = selected {
                Loaded(key: "\(model.activeOrganization?.id ?? "")/\(slug)", load: { try await model.releases(slug) }) { data, reload in
                    ReleasesBody(data: data, reload: reload)
                }
            } else {
                Text("Choose a game to see its releases.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle("Releases")
        .onAppear { if selected == nil { selected = model.games.first?.slug } }
    }
}

struct ReleasesBody: View {
    let data: ReleasesData
    let reload: () -> Void
    @State private var selection: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                if data.tracks.isEmpty {
                    Text("Nothing on Production or Test.").foregroundStyle(.secondary)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(data.tracks) { t in TrackRow(track: t) }
                    }
                    .frame(maxWidth: 640)
                }
                Spacer()
                Button(action: reload) { Label("Refresh", systemImage: "arrow.clockwise") }
            }
            if let s = data.submission {
                Label("In review: \(s.version ?? "?") (\(s.status ?? "?"))", systemImage: "hourglass").foregroundStyle(.orange)
            }
            Table(data.releases, selection: $selection) {
                TableColumn("Version") { r in Text(r.version).font(.body.monospacedDigit()) }.width(min: 70, ideal: 90)
                TableColumn("On") { r in HStack(spacing: 4) { ForEach(r.tracks, id: \.self) { TrackBadge(track: $0) } } }.width(min: 60, ideal: 150)
                TableColumn("Status") { r in Text(r.status) }.width(min: 70, ideal: 90)
                TableColumn("Made") { r in Text(When.short(r.createdAt)).help(When.text(r.createdAt)) }.width(min: 80, ideal: 110)
                TableColumn("Commit") { r in Text(r.commit.map { String($0.prefix(7)) } ?? "").font(.caption.monospaced()) }.width(min: 60, ideal: 80)
                TableColumn("Plays on") { r in PlatformBadges(platforms: r.platforms ?? []) }.width(min: 70, ideal: 130)
                TableColumn("Release") { r in Text(r.releaseId).font(.caption.monospaced()).textSelection(.enabled).lineLimit(1).truncationMode(.middle) }
            }
            if let r = data.releases.first(where: { $0.releaseId == selection }) ?? data.releases.first {
                ReleaseContents(release: r)
            }
            if !data.deployments.isEmpty {
                Text("Deployments").font(.headline)
                ForEach(data.deployments, id: \.self) { d in
                    HStack {
                        TrackBadge(track: d.track)
                        Text(d.version ?? String(d.releaseId.prefix(14))).monospacedDigit()
                        Text(d.status).foregroundStyle(d.status == "ready" ? Color.secondary : Color.orange)
                        if let r = d.reason { Text(r).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                        Spacer()
                        Text(When.short(d.updatedAt)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(16)
    }
}

/// What one release ships: its desktop packages and its web client's files.
struct ReleaseContents: View {
    let release: ReleasesData.Release

    var body: some View {
        let packages = release.packages ?? []
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Contents of \(release.version)").font(.headline)
                PlatformBadges(platforms: release.platforms ?? [])
                Spacer()
                Text("Select a release above to see another.").font(.caption).foregroundStyle(.secondary)
            }
            if let downloads = release.downloads, !downloads.isEmpty {
                HStack(spacing: 14) {
                    ForEach(downloads) { d in DownloadLink(download: d) }
                    Text("Opens in your browser, which needs your Kanoogi sign-in.").font(.caption).foregroundStyle(.secondary)
                }
            }
            if packages.isEmpty && release.client == nil {
                Text("This release lists no packages and no web client files.").foregroundStyle(.secondary)
            }
            ScrollView {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                    ForEach(packages) { p in
                        GridRow {
                            Label(p.platform, systemImage: "shippingbox")
                            Text(p.fileName ?? p.target).font(.callout.monospaced()).textSelection(.enabled)
                            Text(p.size).foregroundStyle(.secondary).monospacedDigit()
                            Digest(value: p.digest)
                        }
                    }
                    if let c = release.client {
                        ForEach(c.files, id: \.name) { f in
                            GridRow {
                                Label(f.name == c.entry ? "Web (entry)" : "Web", systemImage: "globe")
                                Text(f.name).font(.callout.monospaced()).textSelection(.enabled)
                                Text(Bytes.text(f.bytes)).foregroundStyle(.secondary).monospacedDigit()
                                Digest(value: f.digest)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxHeight: 220)
        }
    }
}

struct Digest: View {
    let value: String?
    var body: some View {
        Text(value ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
            .lineLimit(1).truncationMode(.middle).frame(maxWidth: 240, alignment: .leading).textSelection(.enabled)
    }
}

// MARK: - Servers

struct ServersView: View {
    @EnvironmentObject var model: AppModel
    @State private var tab = 0
    @State private var game: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Picker("", selection: $tab) {
                Text("Dedicated servers").tag(0)
                Text("Health and logs").tag(1)
            }
            .pickerStyle(.segmented).labelsHidden().frame(maxWidth: 360).padding(14)
            Divider()
            if tab == 0 {
                Loaded(key: "sessions/\(model.activeOrganization?.id ?? "")", load: { try await model.sessions() }) { data, reload in
                    SessionsBody(data: data, reload: reload)
                }
            } else {
                HStack { GamePicker(selected: $game); Spacer() }.padding(14)
                if let slug = game {
                    HealthAndLogs(slug: slug).id(slug)
                } else {
                    Text("Choose a game.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .navigationTitle("Servers")
    }
}

struct SessionsBody: View {
    @EnvironmentObject var model: AppModel
    let data: JSONValue
    let reload: () -> Void
    /// Set when the list is one game's: rows then lead with the version and room, not the game.
    var game: String? = nil
    @State private var openLogs: String?

    var body: some View {
        let sessions = data["sessions"]?.array ?? []
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    if game != nil {
                        Text("Server sessions").font(.headline)
                    } else if let c = data["yourCredits"]?.string {
                        Text("Your credits: \(c)").font(.headline)
                    }
                    Spacer()
                    Button(action: reload) { Label("Refresh", systemImage: "arrow.clockwise") }
                }
                if game != nil {
                    Text("This game runs on Kanoogi dedicated servers, not a platform-managed service, so its logs are kept per session. Open a session's logs to read what it printed.")
                        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if sessions.isEmpty {
                    Text(game == nil ? "No dedicated server sessions." : "This game has no server sessions yet. One appears here when a player or a preview starts its server.")
                        .foregroundStyle(.secondary)
                }
                ForEach(Array(sessions.enumerated()), id: \.offset) { _, s in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            if game == nil {
                                Text(s["slug"]?.string ?? "?").font(.headline)
                            } else {
                                Text(s["version"]?.string ?? "?").font(.headline.monospacedDigit())
                                if let room = s["room"]?.string { Text(room).foregroundStyle(.secondary) }
                                if let mode = s["mode"]?.string { Text(mode).font(.caption).foregroundStyle(.secondary) }
                            }
                            Text(s["status"]?.string ?? "").foregroundStyle(s["status"]?.string == "running" ? .green : .secondary)
                            Spacer()
                            Text(When.short(s["startedAt"]?.string ?? s["createdAt"]?.string)).font(.caption).foregroundStyle(.secondary)
                            if let id = s["sessionId"]?.string {
                                Button(openLogs == id ? "Hide Logs" : "Logs") { openLogs = openLogs == id ? nil : id }.controlSize(.small)
                            }
                        }
                        Text(s["sessionId"]?.string ?? "").font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                        if let id = s["sessionId"]?.string, openLogs == id {
                            Loaded(key: id, load: { try await model.sessionLogs(id) }) { logs, _ in LogLines(data: logs) }
                                .frame(minHeight: 160)
                        }
                    }
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 8).fill(.background.secondary))
                }
                if game == nil, let time = data["serverTime"] {
                    DisclosureGroup("Server time, last 30 days") { JSONTree(value: time) }
                }
            }
            .padding(16)
        }
    }
}

struct HealthAndLogs: View {
    @EnvironmentObject var model: AppModel
    let slug: String

    var body: some View {
        // Health decides what follows: service logs for a platform-managed game, the game's own
        // server sessions for a game on dedicated servers (it has no service logs to ask for).
        Loaded(key: "health/\(slug)", load: { try await model.health(slug) }) { data, reload in
            if data["health"]?["managed"]?.string == "no" {
                DedicatedGame(slug: slug, health: data, reload: reload)
            } else {
                ManagedGame(slug: slug, health: data, reload: reload)
            }
        }
    }
}

struct ManagedGame: View {
    @EnvironmentObject var model: AppModel
    let slug: String
    let health: JSONValue
    let reload: () -> Void
    @State private var track = "production"
    @State private var minutes = 60
    @State private var severity = "DEFAULT"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HealthBody(data: health, reload: reload, track: $track)
                Divider()
                HStack {
                    Text("Logs").font(.headline)
                    Text(track).font(.caption.monospaced())
                    Picker("Last", selection: $minutes) {
                        Text("15 min").tag(15); Text("1 hour").tag(60); Text("6 hours").tag(360); Text("24 hours").tag(1440)
                    }.frame(maxWidth: 160)
                    Picker("At least", selection: $severity) {
                        ForEach(["DEFAULT", "INFO", "WARNING", "ERROR"], id: \.self) { Text($0.capitalized).tag($0) }
                    }.frame(maxWidth: 180)
                }
                Loaded(key: "logs/\(slug)/\(track)/\(minutes)/\(severity)", load: { try await model.logs(slug, track: track, minutes: minutes, severity: severity) }) { data, _ in
                    LogLines(data: data)
                }
                .frame(minHeight: 200)
            }
            .padding(16)
        }
    }
}

struct DedicatedGame: View {
    @EnvironmentObject var model: AppModel
    let slug: String
    let health: JSONValue
    let reload: () -> Void

    var body: some View {
        Loaded(key: "sessions/\(model.activeOrganization?.id ?? "")/\(slug)", load: { try await model.sessions(slug) }) { data, reloadSessions in
            SessionsBody(data: data, reload: reloadSessions, game: slug)
        }
    }
}

struct HealthBody: View {
    let data: JSONValue
    let reload: () -> Void
    @Binding var track: String

    var body: some View {
        let health = data["health"] ?? .null
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Health").font(.headline)
                if health["managed"]?.string == "no" { Text("not a managed game").foregroundStyle(.secondary) }
                Spacer()
                Button(action: reload) { Label("Refresh", systemImage: "arrow.clockwise") }
            }
            let tracks = health["tracks"]?.array ?? []
            if tracks.isEmpty { Text("No tracks are serving.").foregroundStyle(.secondary) }
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 5) {
                ForEach(Array(tracks.enumerated()), id: \.offset) { _, t in
                    let name = t["track"]?.string ?? "?"
                    let rev = t["revisions"]?.array.first
                    GridRow {
                        Button(name) { track = name }.buttonStyle(.link).font(.callout.monospaced())
                        Text(rev?["version"]?.string ?? "").monospacedDigit()
                        Text(rev?["ready"]?.string == "yes" ? "ready" : "not ready").foregroundStyle(rev?["ready"]?.string == "yes" ? Color.secondary : Color.orange)
                        Text("\(rev?["percent"]?.string ?? "0")% of traffic").foregroundStyle(.secondary)
                        Text("since \(When.short(rev?["since"]?.string))").foregroundStyle(.secondary)
                    }
                }
            }
            if let usage = data["testUsage"], usage["unavailable"] == nil {
                DisclosureGroup("Test usage") { JSONTree(value: usage) }
            }
            DisclosureGroup("Everything the server said") { JSONTree(value: health) }
        }
    }
}

struct LogLines: View {
    let data: JSONValue
    var body: some View {
        let entries = data["entries"]?.array ?? data["lines"]?.array ?? []
        VStack(alignment: .leading, spacing: 2) {
            if entries.isEmpty {
                if data["sessionId"] != nil {
                    Text(data["available"]?.string == "no"
                         ? "The server no longer has this session's lines. It keeps only the most recent sessions, and none across a restart."
                         : "This session printed nothing.").foregroundStyle(.secondary)
                } else if data["available"]?.string == "no" {
                    Text("Logs are not available for this game.").foregroundStyle(.secondary)
                } else {
                    Text("No log lines in this window.").foregroundStyle(.secondary)
                }
            }
            ForEach(Array(entries.enumerated()), id: \.offset) { _, e in
                if let line = e.string {
                    Text(line).font(.caption.monospaced()).textSelection(.enabled)
                } else {
                    HStack(alignment: .top, spacing: 8) {
                        Text(e["timestamp"]?.string.map { When.short($0) } ?? "").font(.caption.monospaced()).foregroundStyle(.secondary).frame(width: 90, alignment: .leading)
                        Text(e["severity"]?.string ?? "").font(.caption.monospaced()).foregroundStyle(["ERROR", "CRITICAL", "ALERT", "EMERGENCY"].contains(e["severity"]?.string ?? "") ? .red : .secondary).frame(width: 64, alignment: .leading)
                        Text(e["text"]?.string ?? e["message"]?.string ?? e.description).font(.caption.monospaced()).textSelection(.enabled)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Support

struct SupportView: View {
    @EnvironmentObject var model: AppModel
    @State private var selected: String?

    var body: some View {
        Loaded(key: "support/\(model.activeOrganization?.id ?? "")", load: { try await model.supportList() }) { data, reload in
            let items = data["items"]?.array ?? data["tickets"]?.array ?? []
            HSplitView {
                List(selection: $selected) {
                    if items.isEmpty { Text("No support tickets.").foregroundStyle(.secondary) }
                    ForEach(Array(items.enumerated()), id: \.offset) { _, t in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(t["reference"]?.string ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
                                Text(t["status"]?.string?.replacingOccurrences(of: "_", with: " ") ?? "").font(.caption)
                                Spacer()
                                Text(When.short(t["updatedAt"]?.string)).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(t["title"]?.string ?? "").lineLimit(2)
                        }
                        .tag(t["ticketId"]?.string ?? "")
                    }
                }
                .frame(minWidth: 280, idealWidth: 340)
                Group {
                    if let id = selected, !id.isEmpty {
                        Loaded(key: id, load: { try await model.supportGet(id) }) { t, _ in TicketBody(data: t) }
                    } else {
                        Text("Choose a ticket.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
                .frame(minWidth: 360)
            }
            .toolbar { ToolbarItem { Button(action: reload) { Label("Refresh", systemImage: "arrow.clockwise") } } }
        }
        .navigationTitle("Support")
    }
}

struct TicketBody: View {
    let data: JSONValue
    var body: some View {
        let t = data["ticket"] ?? .null
        let messages = data["messages"]?["items"]?.array ?? data["messages"]?["messages"]?.array ?? []
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text(t["title"]?.string ?? "").font(.title3.bold()).textSelection(.enabled)
                HStack {
                    Text(t["label"]?.string ?? t["reference"]?.string ?? "")
                    if let impact = t["impact"]?.string { Text("impact: \(impact)").foregroundStyle(impact == "blocked" ? .orange : .secondary) }
                    if let actor = t["nextAction"]?["actor"]?.string { Text("waiting on \(actor)").foregroundStyle(.secondary) }
                }
                .font(.callout)
                Text(t["description"]?.string ?? "").textSelection(.enabled)
                if !messages.isEmpty {
                    Divider()
                    ForEach(Array(messages.enumerated()), id: \.offset) { _, m in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(m["author"]?["kind"]?.string ?? m["authorKind"]?.string ?? m["from"]?.string ?? "message").font(.caption.bold())
                                Spacer()
                                Text(When.text(m["createdAt"]?.string)).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(m["body"]?.string ?? m["text"]?.string ?? m.description).textSelection(.enabled)
                        }
                        .padding(8)
                        .background(RoundedRectangle(cornerRadius: 6).fill(.background.secondary))
                    }
                }
                DisclosureGroup("Everything the server said") { JSONTree(value: data) }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - Any JSON

struct JSONTree: View {
    let value: JSONValue
    var label: String? = nil

    var body: some View {
        switch value {
        case .object(let pairs):
            node(count: pairs.count, kind: "fields") {
                ForEach(pairs, id: \.0) { k, v in JSONTree(value: v, label: k) }
            }
        case .array(let items):
            node(count: items.count, kind: "items") {
                ForEach(Array(items.enumerated()), id: \.offset) { i, v in JSONTree(value: v, label: "[\(i)]") }
            }
        default:
            HStack(alignment: .top) {
                if let label { Text(label).font(.caption.monospaced()).foregroundStyle(.secondary) }
                Text(value.description).font(.caption.monospaced()).textSelection(.enabled)
            }
        }
    }

    @ViewBuilder
    private func node<C: View>(count: Int, kind: String, @ViewBuilder _ makeChildren: () -> C) -> some View {
        let children = makeChildren()
        if let label {
            DisclosureGroup {
                VStack(alignment: .leading, spacing: 2) { children }.padding(.leading, 6)
            } label: {
                Text("\(label)  ").font(.caption.monospaced()) + Text("\(count) \(kind)").font(.caption).foregroundColor(.secondary)
            }
        } else {
            VStack(alignment: .leading, spacing: 2) { children }
        }
    }
}
