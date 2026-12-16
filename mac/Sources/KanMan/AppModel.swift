import Foundation
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable { case checking, signedOut(String?), signingIn, ready }

    @Published var phase: Phase = .checking
    @Published var whoami: WhoamiData?
    @Published var organization: String? {   // slug; nil = the one chosen at sign-in
        didSet { UserDefaults.standard.set(organization, forKey: "organization") }
    }
    @Published var projects: [String] {      // game folders holding a kanoogi.json
        didSet { UserDefaults.standard.set(projects, forKey: "projects") }
    }

    @Published var games: [Game] = []
    @Published var unknownProjects: [GamesData.Unknown] = []
    @Published var projectProblems: [GamesData.Problem] = []
    @Published var gamesError: String?
    @Published var gamesLoading = false
    @Published var gamesFetchedAt: Date?

    init() {
        organization = UserDefaults.standard.string(forKey: "organization")
        projects = UserDefaults.standard.stringArray(forKey: "projects") ?? []
    }

    var orgArgs: [String] { organization.map { ["--org", $0] } ?? [] }
    var activeOrganization: Organization? { whoami?.activeOrganization }

    /// Ask the CLI who is signed in; on success load the games.
    func start() async {
        phase = .checking
        do {
            let env = try await CLI.run(["whoami"] + orgArgs, as: WhoamiData.self)
            whoami = env.data
            phase = .ready
            await refreshGames()
        } catch let f as CLI.Failure where f.needsSignIn {
            phase = .signedOut(nil)
        } catch let f as CLI.Failure where f.code == "unknown_org" {
            // The saved organization is not one this sign-in belongs to any more.
            organization = nil
            await start()
        } catch {
            phase = .signedOut(error.localizedDescription)
        }
    }

    func signIn() async {
        phase = .signingIn
        do {
            _ = try await CLI.run(["login"], as: LoginData.self)
            organization = nil
            await start()
        } catch {
            phase = .signedOut(error.localizedDescription)
        }
    }

    func signOut() async {
        _ = try? await CLI.run(["logout"], as: LogoutData.self)
        whoami = nil
        games = []
        phase = .signedOut(nil)
    }

    func choose(organization slug: String) async {
        organization = slug
        games = []
        await start()
    }

    func refreshGames() async {
        gamesLoading = true
        defer { gamesLoading = false }
        do {
            let env = try await CLI.run(["games"] + orgArgs + projects.flatMap { ["--project", $0] }, as: GamesData.self)
            games = env.data.games
            unknownProjects = env.data.unknownProjects
            projectProblems = env.data.projectProblems ?? []
            gamesError = nil
            gamesFetchedAt = Date()
        } catch let f as CLI.Failure where f.needsSignIn {
            phase = .signedOut("The sign-in has expired. Sign in again.")
        } catch {
            gamesError = error.localizedDescription
        }
    }

    func addProject(_ url: URL) async {
        let path = url.path
        if !projects.contains(path) { projects.append(path) }
        await refreshGames()
    }

    func removeProject(_ path: String) async {
        projects.removeAll { $0 == path }
        await refreshGames()
    }

    // Reads each page asks for when it shows.
    func releases(_ slug: String) async throws -> ReleasesData {
        try await CLI.run(["releases", slug, "--all"] + orgArgs, as: ReleasesData.self).data
    }
    func sessions(_ slug: String? = nil) async throws -> JSONValue {
        try await CLI.run(["sessions"] + (slug.map { [$0] } ?? []) + orgArgs, as: JSONValue.self).data
    }
    func health(_ slug: String) async throws -> JSONValue {
        try await CLI.run(["health", slug] + orgArgs, as: JSONValue.self).data
    }
    func logs(_ slug: String, track: String, minutes: Int, severity: String) async throws -> JSONValue {
        try await CLI.run(["logs", slug, "--track", track, "--minutes", String(minutes), "--limit", "200", "--severity", severity] + orgArgs, as: JSONValue.self).data
    }
    func sessionLogs(_ id: String) async throws -> JSONValue {
        try await CLI.run(["logs", "--session", id, "--limit", "300"] + orgArgs, as: JSONValue.self).data
    }
    func supportList() async throws -> JSONValue {
        try await CLI.run(["support", "list", "--limit", "100"] + orgArgs, as: JSONValue.self).data
    }
    func supportGet(_ id: String) async throws -> JSONValue {
        try await CLI.run(["support", "get", id] + orgArgs, as: JSONValue.self).data
    }
}
