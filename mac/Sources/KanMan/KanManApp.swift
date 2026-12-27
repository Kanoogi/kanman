import SwiftUI
import Sparkle

@main
struct KanManApp: App {
    @StateObject private var model = AppModel()
    /// Sparkle: checks the feed named in Info.plist (SUFeedURL) once a day and on demand, and offers
    /// a newer KanMan. A build with no feed (a local ./build_app.sh) never checks.
    private let updater = SPUStandardUpdaterController(
        startingUpdater: Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil,
        updaterDelegate: nil, userDriverDelegate: nil)

    var body: some Scene {
        WindowGroup("KanMan") {
            Group {
                if Bundle.main.object(forInfoDictionaryKey: "KanManLocalBuildsOnly") as? Bool == true {
                    LocalBuildsView()
                } else {
                    RootView().environmentObject(model).task { await model.start() }
                }
            }.frame(minWidth: 880, minHeight: 560)
        }
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Check for Updates…") { updater.checkForUpdates(nil) }
                    .disabled(Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") == nil)
            }
            CommandGroup(after: .newItem) {
                Button("Refresh") { Task { await model.refreshGames() } }
                    .keyboardShortcut("r")
                    .disabled(model.phase != .ready)
            }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        switch model.phase {
        case .checking:
            ProgressView("Checking your Kanoogi sign-in…").frame(maxWidth: .infinity, maxHeight: .infinity)
        case .signedOut(let message):
            SignInView(message: message)
        case .signingIn:
            VStack(spacing: 14) {
                ProgressView()
                Text("Finish signing in in your browser.").font(.title3)
                Text("Choose your publisher on the Kanoogi page and press Allow. KanMan continues on its own.")
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .ready:
            MainView()
        }
    }
}

struct SignInView: View {
    @EnvironmentObject var model: AppModel
    let message: String?

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "gamecontroller.fill").font(.system(size: 56)).foregroundStyle(.tint)
            Text("KanMan").font(.largeTitle.bold())
            Text("Your games on Kanoogi: what Production and Test are serving, your servers, and your support tickets.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .frame(maxWidth: 420)
            Button {
                Task { await model.signIn() }
            } label: {
                Text("Sign in with Kanoogi").frame(minWidth: 220, minHeight: 32)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            Text("KanMan asks only to read: your games and releases, their health and logs, and your support tickets.")
                .font(.caption)
                .foregroundStyle(.secondary)
            if let message {
                Text(message).foregroundStyle(.red).textSelection(.enabled).frame(maxWidth: 480)
            }
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

enum Page: String, CaseIterable, Identifiable {
    case games = "Games", builds = "Local Builds", releases = "Releases", servers = "Servers", support = "Support"
    var id: String { rawValue }
    var symbol: String {
        switch self {
        case .builds: return "hammer"
        case .games: return "square.grid.2x2"
        case .releases: return "shippingbox"
        case .servers: return "server.rack"
        case .support: return "lifepreserver"
        }
    }
}

struct MainView: View {
    @EnvironmentObject var model: AppModel
    @State private var page: Page? = .games
    @State private var releasesGame: String?

    var body: some View {
        NavigationSplitView {
            List(Page.allCases, selection: $page) { p in
                Label(p.rawValue, systemImage: p.symbol).tag(p)
            }
            .navigationSplitViewColumnWidth(min: 160, ideal: 180)
        } detail: {
            switch page ?? .games {
            case .builds: LocalBuildsView()
            case .games: GamesView(openReleases: { slug in releasesGame = slug; page = .releases })
            case .releases: ReleasesView(selected: $releasesGame)
            case .servers: ServersView()
            case .support: SupportView()
            }
        }
        .toolbar {
            ToolbarItem(placement: .navigation) { OrganizationPicker() }
            ToolbarItem(placement: .primaryAction) { AccountMenu() }
        }
    }
}

struct OrganizationPicker: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let orgs = model.whoami?.organizations ?? []
        Menu {
            ForEach(orgs, id: \.id) { o in
                Button {
                    Task { await model.choose(organization: o.slug) }
                } label: {
                    if o.id == model.activeOrganization?.id { Label(o.name, systemImage: "checkmark") } else { Text(o.name) }
                }
            }
        } label: {
            Label(model.activeOrganization?.name ?? "No publisher", systemImage: "building.2")
                .labelStyle(.titleAndIcon)
        }
        .fixedSize()
        .help("Which publisher KanMan shows")
    }
}

struct AccountMenu: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Menu {
            if let w = model.whoami {
                Text("Account \(w.subject)")
                Text("Signed in \(When.short(w.signedInAt)) · \(w.store ?? w.source)")
                Text("Permissions: \(w.scopes.joined(separator: " "))")
                Divider()
            }
            Button("Sign Out") { Task { await model.signOut() } }
        } label: {
            Label("Account", systemImage: "person.crop.circle")
        }
    }
}
