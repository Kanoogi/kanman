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
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 420), spacing: 14, alignment: .top)], spacing: 14) {
                    ForEach(model.games) { g in
                        GameCard(game: g, openReleases: { openReleases(g.slug) })
                    }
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
            Divider().padding(.vertical, 6)
            Text("Game folders").font(.headline)
            Text("Add a game's folder with a kanoogi.json naming its repo to see how many commits wait to ship on each track.")
                .font(.callout).foregroundStyle(.secondary)
            ForEach(model.projects, id: \.self) { path in
                HStack {
                    Image(systemName: "folder")
                    Text(path).font(.callout.monospaced()).textSelection(.enabled)
                    Spacer()
                    Button("Remove") { Task { await model.removeProject(path) } }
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

    private var tint: Color {
        let w = game.tracks.compactMap(\.waiting)
        if w.contains(where: { $0.isWaiting }) { return .orange }
        if !w.isEmpty && w.count == game.tracks.count && w.allSatisfy(\.isLevel) { return .green }
        return .gray
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(game.name).font(.headline)
                    Text(game.slug).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                }
                Spacer()
                Button("Releases", action: openReleases).controlSize(.small)
            }
            if let repo = game.project?.repo {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.left.forwardslash.chevron.right").foregroundStyle(.secondary)
                    if let h = game.head {
                        Text("\(repo)@\(h.branch)").font(.caption.monospaced())
                        Text(String(h.sha.prefix(7))).font(.caption.monospaced()).foregroundStyle(.secondary)
                        Text(h.subject).font(.caption).lineLimit(1).foregroundStyle(.secondary)
                    } else {
                        Text(repo).font(.caption.monospaced())
                    }
                }
            }
            if let p = game.repoProblem {
                Label(p, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange)
            }
            if game.tracks.isEmpty {
                Text("Nothing on Production or Test.").foregroundStyle(.secondary).font(.callout)
            } else {
                Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 6) {
                    ForEach(game.tracks) { t in TrackRow(track: t) }
                }
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 10).fill(.background.secondary))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: 10, bottomLeadingRadius: 10).fill(tint).frame(width: 4)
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
                Label("Download for \(download.platform)", systemImage: "arrow.down.circle")
            }
            .font(.caption)
            .help(download.url)
        }
    }
}

/// Where a release plays: "Web", "Mac", "Windows", "Linux".
struct PlatformBadges: View {
    let platforms: [String]
    var body: some View {
        HStack(spacing: 4) {
            ForEach(platforms, id: \.self) { p in
                Label(p, systemImage: symbol(p)).labelStyle(.titleAndIcon)
                    .font(.caption2.bold())
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(Color.accentColor.opacity(0.15)))
                    .lineLimit(1).fixedSize()
            }
        }
        .fixedSize()
    }
    private func symbol(_ p: String) -> String {
        switch p {
        case "Web": return "globe"
        case "Mac": return "laptopcomputer"
        case "Windows": return "pc"
        case "Linux": return "terminal"
        default: return "shippingbox"
        }
    }
}

struct TrackRow: View {
    let track: Track

    var body: some View {
        GridRow {
            TrackBadge(track: track.track)
            Text(track.version).font(.body.monospacedDigit().bold()).textSelection(.enabled)
            PlatformBadges(platforms: track.platforms ?? [])
            Text(track.shortCommit ?? "no commit").font(.caption.monospaced())
                .foregroundStyle(track.commit == nil ? .tertiary : .secondary)
                .help(track.commit ?? "This release records no commit (uploaded, not built from a repo)")
            VStack(alignment: .leading, spacing: 1) {
                if let a = track.audience { Text(a).font(.caption) }
                if let p = track.pinnedAt { Text("since \(When.short(p))").font(.caption).foregroundStyle(.secondary).help(When.text(p)) }
                if let d = track.deployment {
                    Text(d.status + (d.reason.map { ": \($0)" } ?? ""))
                        .font(.caption)
                        .foregroundStyle(d.status == "ready" ? Color.secondary : Color.orange)
                        .lineLimit(2)
                }
                ForEach(track.packages ?? []) { p in
                    Text("\(p.platform): \(p.fileName ?? p.target), \(p.size)").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(track.downloads ?? []) { d in DownloadLink(download: d) }
                if let w = track.waiting {
                    Text(w.text).font(.caption.bold()).foregroundStyle(w.isWaiting ? .orange : w.isLevel ? .green : .secondary)
                }
            }
        }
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
