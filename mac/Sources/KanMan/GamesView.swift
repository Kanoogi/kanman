import SwiftUI
import AppKit

/// Each game with what its Production, Test and Preview tracks serve, and (when a kanoogi.json
/// names the game's repo) how far the repo has moved past each.
struct GamesView: View {
    @EnvironmentObject var model: AppModel
    let openReleases: (String) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                header
                if let e = model.gamesError {
                    ErrorBox(message: e)
                }
                if model.games.isEmpty && model.gamesLoading {
                    ProgressView("Reading your games…").frame(maxWidth: .infinity).padding(40)
                } else if model.games.isEmpty && model.gamesError == nil {
                    Text("This publisher has no games yet.").foregroundStyle(.secondary).padding(.top, 30)
                }
                let live = model.games.filter { !$0.tracks.isEmpty }
                let idle = model.games.filter { $0.tracks.isEmpty }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 380), spacing: 16, alignment: .top)], spacing: 16) {
                    ForEach(live) { g in
                        GameCard(game: g, openReleases: { openReleases(g.slug) })
                    }
                }
                if !idle.isEmpty {
                    IdleGames(games: idle, openReleases: openReleases)
                }
                ForEach(model.projectProblems, id: \.folder) { p in
                    // One broken game folder: its own warning, never the whole page.
                    Label("\((p.folder as NSString).lastPathComponent): \(p.message)", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                        .textSelection(.enabled)
                }
                ForEach(model.unknownProjects, id: \.path) { p in
                    Label("\(p.path) names \"\(p.game)\", which this publisher does not have.", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                }
                projectsFooter
            }
            .padding(20)
        }
        .navigationTitle("Games")
    }

    private var header: some View {
        HStack {
            Text(model.activeOrganization?.name ?? "Games").font(.title2.bold())
            Spacer()
            if let at = model.gamesFetchedAt {
                Text("Read \(When.short(ISO8601DateFormatter().string(from: at)))").foregroundStyle(.secondary).font(.callout)
            }
            Button {
                Task { await model.refreshGames() }
            } label: {
                if model.gamesLoading { ProgressView().controlSize(.small) } else { Label("Refresh", systemImage: "arrow.clockwise") }
            }
            .disabled(model.gamesLoading)
        }
    }

    private var projectsFooter: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Game folders").font(.headline).foregroundStyle(.secondary).padding(.top, 8)
            Text("Add a game's folder with a kanoogi.json naming its repo to see how many commits wait to ship on each track.")
                .font(.callout).foregroundStyle(.secondary)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 8) {
                ForEach(model.projects, id: \.self) { path in
                    HStack(spacing: 6) {
                        Image(systemName: "folder").foregroundStyle(.secondary)
                        Text((path as NSString).lastPathComponent).lineLimit(1)
                        Spacer(minLength: 4)
                        Button { Task { await model.removeProject(path) } } label: {
                            Image(systemName: "xmark").imageScale(.small).frame(width: 28, height: 28).contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(.secondary)
                        .help("Stop watching \((path as NSString).abbreviatingWithTildeInPath)")
                        .accessibilityLabel("Remove \((path as NSString).lastPathComponent)")
                    }
                    .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 4)
                    .frame(minHeight: 36)
                    .background(RoundedRectangle(cornerRadius: 8).fill(.background.secondary))
                    .help((path as NSString).abbreviatingWithTildeInPath)
                }
            }
            Button {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.prompt = "Add"
                panel.message = "Choose a game folder that has a kanoogi.json"
                if panel.runModal() == .OK, let url = panel.url { Task { await model.addProject(url) } }
            } label: {
                Label("Add Game Folder…", systemImage: "plus")
            }
        }
    }
}

struct GameCard: View {
    let game: Game
    let openReleases: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(game.name).font(.headline).lineLimit(1).help(game.slug)
                Spacer(minLength: 8)
                Button(action: openReleases) {
                    HStack(spacing: 2) { Text("Releases"); Image(systemName: "chevron.right").imageScale(.small) }
                }
                .buttonStyle(.borderless)
                .font(.callout)
            }
            if let repo = game.project?.repo {
                RepoLine(repo: repo, head: game.head)
            }
            if let p = game.repoProblem {
                Label(p, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(game.tracks.enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Divider().padding(.vertical, 8) }
                    TrackRow(track: t)
                }
            }
            if let d = game.desktop {
                Divider()
                DesktopSection(desktop: d)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(.background.secondary))
    }
}

/// The game's own desktop builds (receipts in its folder) and what each public download actually serves:
/// a build with a receipt, a file with none, or nothing.
struct DesktopSection: View {
    let desktop: Desktop
    private let shown = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Desktop builds").font(.subheadline.weight(.semibold))
            ForEach(desktop.downloads) { DownloadState(download: $0) }
            if desktop.builds.isEmpty {
                Text("No build receipts in the game folder.").font(.caption).foregroundStyle(.secondary)
            }
            ForEach(desktop.builds.prefix(shown)) { b in BuildRow(build: b, served: desktop.downloads.contains { $0.serving?.receipt == b.receipt }) }
            if desktop.builds.count > shown {
                Text("and \(desktop.builds.count - shown) older").font(.caption).foregroundStyle(.secondary)
            }
            ForEach(desktop.problems, id: \.self) { p in
                Label(p, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange)
            }
        }
    }
}

/// "Mac download serves 0.6.22", green; a file with no receipt, orange; nothing there, red.
struct DownloadState: View {
    let download: Desktop.Download
    var body: some View {
        let (symbol, color, words) = describe()
        Label { Text(words) } icon: { Image(systemName: symbol).foregroundStyle(color) }
            .font(.callout)
            .lineLimit(2)
            .help(tooltip)
    }
    private func describe() -> (String, Color, String) {
        let name = "\(download.platform.capitalized) download"
        if download.status != "ok" {
            return ("xmark.octagon", .red, download.status == "missing" ? "\(name): nothing there" : "\(name): could not check")
        }
        if let s = download.serving { return ("checkmark.circle", .green, "\(name) serves \(s.version)") }
        var bits = ["\(name) serves a file with no receipt", Bytes.text(download.bytes)]
        if let m = download.lastModified { bits.append("changed \(When.short(m))") }
        return ("exclamationmark.triangle", .orange, bits.filter { !$0.isEmpty }.joined(separator: " · "))
    }
    private var tooltip: String {
        var lines = [download.url]
        if let s = download.serving { lines.append("Matches \(s.receipt)\(s.proof == "size" ? " (by size only: the server gives no checksum)" : " (size and CRC-32C)")") }
        if let m = download.lastModified { lines.append("Last changed \(When.text(m))") }
        if let p = download.problem { lines.append(p) }
        return lines.joined(separator: "\n")
    }
}

/// "0.6.22 · built 2 hr ago · 0dd4681 · 45 MB · notarized · not uploaded"; the receipt's details in the tooltip.
struct BuildRow: View {
    let build: Desktop.Build
    let served: Bool
    var body: some View {
        var bits = [build.builtAt.map { "built \(When.short($0))" } ?? "", build.commit.map { String($0.prefix(7)) } ?? "", Bytes.text(build.file.bytes)]
        bits.append(build.notarization == nil ? "not notarized" : "notarized")
        bits.append(build.uploads.last.map { "uploaded \(When.short($0.at))" } ?? "not uploaded")
        return HStack(spacing: 6) {
            Image(systemName: PlatformBadges.symbol(build.platform.capitalized)).foregroundStyle(.secondary)
            Text(build.version).font(.callout.weight(.medium))
            Text(bits.filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            if served {
                Text("downloaded now").font(.caption.weight(.semibold)).foregroundStyle(.green)
            }
        }
        .help(tooltip)
    }
    private var tooltip: String {
        var lines = ["\(build.app ?? "Build") \(build.version) for \(build.platform)", build.receipt]
        if let c = build.commit { lines.append("Built from \(c)") }
        if let b = build.builtAt { lines.append("Built \(When.text(b))") }
        lines.append("\(build.file.name ?? "file"), \(Bytes.text(build.file.bytes)), sha256 \(build.file.sha256)")
        if let s = build.signedBy { lines.append("Signed by \(s)") }
        lines.append(build.notarization.map { "Notarized (\($0.id))\($0.stapled ? ", ticket stapled" : "")" } ?? "Not notarized")
        for u in build.uploads { lines.append("Uploaded \(When.text(u.at)) to \(u.url)") }
        if build.uploads.isEmpty { lines.append("Never uploaded: only on the machine that built it") }
        return lines.joined(separator: "\n")
    }
}

/// "DirtySniper · main · f938a4d", the full name and the last commit in its tooltip.
struct RepoLine: View {
    let repo: String
    let head: Head?
    var body: some View {
        let short = repo.split(separator: "/").last.map(String.init) ?? repo
        HStack(spacing: 5) {
            Image(systemName: "arrow.triangle.branch")
            Text(short)
            if let h = head {
                Text("·"); Text(h.branch)
                Text("·"); Text(String(h.sha.prefix(7))).monospaced()
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .help(head.map { "\(repo)@\($0.branch) \($0.sha.prefix(7)): \($0.subject)" } ?? repo)
    }
}

/// Games with nothing on Production or Test: one quiet list, not a card each.
struct IdleGames: View {
    let games: [Game]
    let openReleases: (String) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Nothing live yet").font(.headline).foregroundStyle(.secondary)
            FlowRow(games: games, openReleases: openReleases)
        }
        .padding(.top, 4)
    }
}

private struct FlowRow: View {
    let games: [Game]
    let openReleases: (String) -> Void
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 8) {
            ForEach(games) { g in
                Button { openReleases(g.slug) } label: {
                    HStack {
                        Text(g.name).lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").imageScale(.small).foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .frame(minHeight: 36)
                    .background(RoundedRectangle(cornerRadius: 8).fill(.background.secondary))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("\(g.slug): open its releases")
            }
        }
    }
}

struct TrackBadge: View {
    let track: String
    var color: Color {
        switch track {
        case "production": return .green
        case "test": return .orange
        default: return .gray
        }
    }
    var body: some View {
        Text(track.uppercased())
            .font(.caption2.bold())
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.18)))
            .foregroundStyle(color)
    }
}

/// Opens a published package's download in the browser (Kanoogi asks it for the sign-in).
struct DownloadLink: View {
    let download: ReleasesData.Download
    var body: some View {
        if let url = URL(string: download.url) {
            Link(destination: url) {
                Label(download.bytes == nil ? "Download for \(download.platform)" : "Download for \(download.platform) · \(Bytes.text(download.bytes))",
                      systemImage: "arrow.down.circle")
                    .lineLimit(1)
            }
            .font(.caption)
            .help("\(download.fileName ?? download.target)\n\(download.url)")
        }
    }
}

/// Where a release plays: "Web", "Mac", "Windows", "Linux".
struct PlatformBadges: View {
    let platforms: [String]
    var body: some View {
        HStack(spacing: 4) {
            ForEach(platforms, id: \.self) { p in
                Label(p, systemImage: Self.symbol(p)).labelStyle(.titleAndIcon)
                    .font(.caption2.bold())
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(Color.accentColor.opacity(0.15)))
                    .lineLimit(1).fixedSize()
            }
        }
        .fixedSize()
    }
    static func symbol(_ p: String) -> String {
        switch p {
        case "Web": return "globe"
        case "Mac": return "laptopcomputer"
        case "Windows": return "pc"
        case "Linux": return "terminal"
        default: return "shippingbox"
        }
    }
}

/// One track: what it serves and to whom on the first line; what needs attention under it.
struct TrackRow: View {
    let track: Track

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                TrackBadge(track: track.track).frame(minWidth: 84, alignment: .leading)
                Text(track.version).font(.body.monospacedDigit().weight(.semibold)).textSelection(.enabled)
                PlatformIcons(platforms: track.platforms ?? [])
                Spacer(minLength: 8)
                Text(meta).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    .help(help)
            }
            let notes = hasNotes
            if notes {
                HStack(spacing: 8) {
                    if let w = track.waiting, !w.isLevel { WaitingPill(waiting: w) }
                    if let d = track.deployment, d.status != "ready" {
                        Label(d.status + (d.reason.map { ": \($0)" } ?? ""), systemImage: "exclamationmark.triangle")
                            .font(.caption).foregroundStyle(.orange).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    ForEach(track.downloads ?? []) { d in DownloadLink(download: d) }
                }
                .padding(.leading, 92)
            }
        }
    }

    private var hasNotes: Bool {
        (track.waiting.map { !$0.isLevel } ?? false)
            || (track.deployment.map { $0.status != "ready" } ?? false)
            || !(track.downloads ?? []).isEmpty
    }

    /// "public · 2 wk. ago"
    private var meta: String {
        [track.audience, track.pinnedAt.map { When.short($0) }].compactMap { $0 }.joined(separator: " · ")
    }

    private var help: String {
        var lines: [String] = []
        if let p = track.pinnedAt { lines.append("On this track since \(When.text(p))") }
        lines.append(track.commit.map { "Built from \($0)" } ?? "Uploaded, not built from a repo (no commit recorded)")
        for p in track.packages ?? [] { lines.append("\(p.platform): \(p.fileName ?? p.target), \(p.size)") }
        if let w = track.waiting { lines.append(w.text) }
        return lines.joined(separator: "\n")
    }
}

/// "5 commits to ship", orange; "(by date)" moves to the tooltip.
struct WaitingPill: View {
    let waiting: Waiting
    var body: some View {
        let color: Color = waiting.isWaiting ? .orange : .secondary
        Text(waiting.shortText)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(color.opacity(0.15)))
            .foregroundStyle(color)
            .lineLimit(1)
            .fixedSize()
            .help(waiting.text)
    }
}

/// Where a release plays, as icons; the names are in the tooltip.
struct PlatformIcons: View {
    let platforms: [String]
    var body: some View {
        HStack(spacing: 4) {
            ForEach(platforms, id: \.self) { p in
                Image(systemName: PlatformBadges.symbol(p)).foregroundStyle(.secondary).help(p)
            }
        }
        .font(.caption)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Plays on " + platforms.joined(separator: ", "))
    }
}

struct ErrorBox: View {
    let message: String
    var body: some View {
        Label(message, systemImage: "exclamationmark.octagon")
            .foregroundStyle(.red)
            .textSelection(.enabled)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color.red.opacity(0.08)))
    }
}
