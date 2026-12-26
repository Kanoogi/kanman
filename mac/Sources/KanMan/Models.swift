import Foundation

// The `data` of each CLI answer KanMan reads. Field names are the CLI's (cli/SCHEMA.md).

struct Organization: Codable, Hashable, Identifiable {
    let id: String
    let slug: String
    let name: String
}

struct WhoamiData: Decodable {
    struct Org: Decodable, Hashable { let id: String; let slug: String; let name: String; let roles: [String]; let owner: Bool; let permissions: [String] }
    let api: String
    let source: String
    let store: String?
    let subject: String
    let scopes: [String]
    let readOnly: Bool
    let signedInAt: String?
    let activeOrganization: Organization?
    let organizations: [Org]
}

struct LoginData: Decodable {
    let signedIn: Bool
    let api: String
    let store: String
    let scopes: [String]
}

struct LogoutData: Decodable { let hadSignin: Bool; let revoked: Bool }

enum Waiting: Decodable, Equatable {
    case commits(count: Int, capped: Bool, byDate: Bool)
    case diverged(ahead: Int)
    case repoBehind(count: Int)
    case unknown(String)

    private enum K: String, CodingKey { case kind, count, capped, byDate, ahead, reason }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "commits": self = .commits(count: try c.decode(Int.self, forKey: .count), capped: try c.decode(Bool.self, forKey: .capped), byDate: try c.decode(Bool.self, forKey: .byDate))
        case "diverged": self = .diverged(ahead: try c.decode(Int.self, forKey: .ahead))
        case "repo_behind": self = .repoBehind(count: try c.decode(Int.self, forKey: .count))
        default: self = .unknown((try? c.decode(String.self, forKey: .reason)) ?? "unknown")
        }
    }

    var text: String {
        switch self {
        case .commits(let n, let capped, let byDate):
            if n == 0 { return "level with the repo" }
            return "\(n)\(capped ? "+" : "") commit\(n == 1 ? "" : "s") to ship\(byDate ? " (by date)" : "")"
        case .diverged(let a): return "built off the branch; \(a) on the branch not in it"
        case .repoBehind(let n): return "the repo is \(n) behind this release"
        case .unknown(let r): return "drift unknown: \(r)"
        }
    }
    /// The pill's words: the same as `text`, without "(by date)".
    var shortText: String {
        if case .commits(let n, let capped, _) = self, n > 0 { return "\(n)\(capped ? "+" : "") commit\(n == 1 ? "" : "s") to ship" }
        return text
    }
    var isWaiting: Bool {
        switch self {
        case .commits(let n, _, _): return n > 0
        case .diverged(let a): return a > 0
        default: return false
        }
    }
    var isLevel: Bool { if case .commits(0, _, _) = self { return true }; return false }
}

struct Track: Decodable, Identifiable, Hashable {
    struct Deployment: Decodable, Hashable { let status: String; let reason: String?; let updatedAt: String? }
    let track: String
    let version: String
    let releaseId: String
    let commit: String?
    let madeAt: String?
    let pinnedAt: String?
    let audience: String?
    let deployment: Deployment?
    let platforms: [String]?
    let packages: [ReleasesData.Package]?
    let downloads: [ReleasesData.Download]?
    let waiting: Waiting?

    var id: String { track }
    var shortCommit: String? { commit.map { String($0.prefix(7)) } }

    static func == (a: Track, b: Track) -> Bool { a.track == b.track && a.releaseId == b.releaseId }
    func hash(into h: inout Hasher) { h.combine(track); h.combine(releaseId) }
}

struct Head: Decodable, Hashable { let branch: String; let sha: String; let date: String?; let subject: String }

struct Game: Decodable, Identifiable, Hashable {
    struct ProjectRef: Decodable, Hashable { let path: String; let repo: String?; let branch: String? }
    let id: String
    let slug: String
    let name: String
    let environments: [String]
    let tracks: [Track]
    let project: ProjectRef?
    let head: Head?
    let repoProblem: String?
    /// Desktop builds the game makes itself and what its public downloads serve (CLI 0.1.5+; absent before).
    let desktop: Desktop?

    static func == (a: Game, b: Game) -> Bool { a.id == b.id && a.tracks == b.tracks && a.desktop == b.desktop }
    func hash(into h: inout Hasher) { h.combine(id) }
}

/// A game's own desktop builds, from the receipts in its folder, and what each public download serves (SCHEMA.md, "Desktop").
struct Desktop: Decodable, Hashable {
    struct Build: Decodable, Hashable, Identifiable {
        struct File: Decodable, Hashable { let name: String?; let bytes: Double; let sha256: String; let crc32c: String? }
        struct Notarization: Decodable, Hashable { let id: String; let stapled: Bool }
        struct Upload: Decodable, Hashable { let url: String; let at: String? }
        let platform: String
        let app: String?
        let version: String
        let commit: String?
        let builtAt: String?
        let file: File
        let signedBy: String?
        let notarization: Notarization?
        let uploads: [Upload]
        let receipt: String
        var id: String { receipt }
    }
    struct Download: Decodable, Hashable, Identifiable {
        struct Serving: Decodable, Hashable { let version: String; let receipt: String; let proof: String }
        let platform: String
        let url: String
        let status: String
        let bytes: Double?
        let lastModified: String?
        let crc32c: String?
        let serving: Serving?
        let problem: String?
        var id: String { url }
    }
    let builds: [Build]
    let downloads: [Download]
    let problems: [String]
}

struct GamesData: Decodable {
    struct Unknown: Decodable, Hashable { let path: String; let game: String }
    /// A game folder whose kanoogi.json cannot be read (CLI 0.1.4+; absent from older CLIs).
    struct Problem: Decodable, Hashable { let folder: String; let code: String; let message: String }
    let games: [Game]
    let unknownProjects: [Unknown]
    let projectProblems: [Problem]?
}

struct ReleasesData: Decodable {
    struct Release: Decodable, Identifiable, Hashable {
        let releaseId: String
        let version: String
        let status: String
        let environmentId: String?
        let createdAt: String?
        let updatedAt: String?
        let commit: String?
        let tracks: [String]
        let profiles: [String]?
        let platforms: [String]?
        let packages: [Package]?
        let downloads: [Download]?
        let client: Client?
        var id: String { releaseId }
    }
    /// A published package's download link: a browser signed in to Kanoogi gets the file.
    struct Download: Decodable, Hashable, Identifiable {
        let target: String
        let platform: String
        let fileName: String?
        let bytes: Double?
        let url: String
        let primary: Bool
        var id: String { target }
    }
    struct Client: Decodable, Hashable {
        struct File: Decodable, Hashable { let name: String; let bytes: Double?; let digest: String? }
        let entry: String?
        let totalBytes: Double?
        let files: [File]
    }
    struct Package: Decodable, Hashable, Identifiable {
        let target: String
        let platform: String
        let fileName: String?
        let bytes: Double?
        let digest: String?
        var id: String { target }
        var size: String { Bytes.text(bytes) }
    }
    struct Submission: Decodable { let releaseId: String?; let version: String?; let status: String?; let submittedAt: String?; let updatedAt: String? }
    struct Deployment: Decodable, Hashable { let track: String; let releaseId: String; let version: String?; let status: String; let reason: String?; let updatedAt: String? }
    let game: String
    let tracks: [Track]
    let releases: [Release]
    let nextCursor: String?
    let submission: Submission?
    let deployments: [Deployment]
}

/// Any JSON: the server's own answers (sessions, health, logs, support) are shown as they come.
indirect enum JSONValue: Decodable, Hashable {
    case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([(String, JSONValue)])

    init(from decoder: Decoder) throws {
        if let c = try? decoder.container(keyedBy: AnyKey.self) {
            var pairs: [(String, JSONValue)] = []
            for k in c.allKeys { pairs.append((k.stringValue, try c.decode(JSONValue.self, forKey: k))) }
            self = .object(pairs.sorted { $0.0 < $1.0 })
            return
        }
        if var a = try? decoder.unkeyedContainer() {
            var items: [JSONValue] = []
            while !a.isAtEnd { items.append(try a.decode(JSONValue.self)) }
            self = .array(items)
            return
        }
        let s = try decoder.singleValueContainer()
        if s.decodeNil() { self = .null }
        else if let b = try? s.decode(Bool.self) { self = .bool(b) }
        else if let n = try? s.decode(Double.self) { self = .number(n) }
        else { self = .string(try s.decode(String.self)) }
    }

    static func == (a: JSONValue, b: JSONValue) -> Bool { a.description == b.description }
    func hash(into h: inout Hasher) { h.combine(description) }

    subscript(_ key: String) -> JSONValue? {
        if case .object(let pairs) = self { return pairs.first { $0.0 == key }?.1 }
        return nil
    }
    var array: [JSONValue] { if case .array(let a) = self { return a }; return [] }
    var string: String? {
        switch self {
        case .string(let s): return s
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .bool(let b): return b ? "yes" : "no"
        default: return nil
        }
    }
    var description: String {
        switch self {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number: return string ?? ""
        case .string(let s): return s
        case .array(let a): return "[" + a.map(\.description).joined(separator: ", ") + "]"
        case .object(let p): return "{" + p.map { "\($0.0): \($0.1.description)" }.joined(separator: ", ") + "}"
        }
    }
}

struct AnyKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

enum When {
    private static let iso: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static let isoPlain = ISO8601DateFormatter()
    private static let rel: RelativeDateTimeFormatter = { let f = RelativeDateTimeFormatter(); f.unitsStyle = .short; return f }()
    private static let absolute: DateFormatter = { let f = DateFormatter(); f.dateStyle = .medium; f.timeStyle = .short; return f }()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return iso.date(from: s) ?? isoPlain.date(from: s)
    }
    /// "Dec 8, 2026 at 10:00 (yesterday)"
    static func text(_ s: String?) -> String {
        guard let d = date(s) else { return s ?? "" }
        return "\(Self.absolute.string(from: d)) (\(rel.localizedString(for: d, relativeTo: Date())))"
    }
    static func short(_ s: String?) -> String {
        guard let d = date(s) else { return s ?? "" }
        if abs(d.timeIntervalSinceNow) < 60 { return "just now" }
        return rel.localizedString(for: d, relativeTo: Date())
    }
}

enum Bytes {
    static func text(_ bytes: Double?) -> String { bytes.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? "" }
}
