// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "KanMan",
    platforms: [.macOS(.v14)],
    dependencies: [
        // The standard macOS updater: it checks a feed signed with KanMan's EdDSA key and replaces
        // the app in place. Package.resolved is committed, so the updater's revision is pinned.
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0")
    ],
    targets: [
        .executableTarget(
            name: "KanMan",
            dependencies: [.product(name: "Sparkle", package: "Sparkle")],
            path: "Sources/KanMan"
        ),
        .testTarget(name: "KanManTests", dependencies: ["KanMan"])
    ]
)
