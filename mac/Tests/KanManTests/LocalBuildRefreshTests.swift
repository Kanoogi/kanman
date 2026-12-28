import Foundation
import XCTest
@testable import KanMan

final class LocalBuildRefreshTests: XCTestCase {
    func testClientIdentityWithoutBuildsOrAccount() throws {
        let json = """
        {"builds":[],"rejected":0,"gameTests":[{
          "id":"cccccccccccccccccccccccccccccccc","game":"sample","title":"Input test","owner":"QA",
          "session":"codex://threads/12345678-1234-1234-1234-123456789abc","machine":"local","location":"window",
          "display":"Game","state":"retained","mode":"silent","startedAt":1700000000,"clients":[{"pid":123,"app":"Sample"},{"pid":124,"app":"Browser","url":"https://example.org/game","exitCode":0}]
        }]}
        """
        let results = try JSONDecoder().decode(LocalResults.self, from: Data(json.utf8))
        let job = try XCTUnwrap(results.gameTests?.first)
        XCTAssertTrue(job.active)
        XCTAssertEqual(job.clients.first?.pid, 123)
        XCTAssertEqual(job.clients.last?.url, "https://example.org/game")
        XCTAssertEqual(job.clients.last?.exitCode, 0)
        XCTAssertNil(job.clients.first?.exitCode)
        XCTAssertEqual(job.mode, "silent")
        XCTAssertEqual(job.display, "Game")
        XCTAssertEqual(job.owner, "QA")
    }

    func testEOFDoesNotWaitForProcessExit() async throws {
        // The answer is complete even if the exit notification is delayed.
        let start = ContinuousClock.now
        let data = try await CLI.launch("/bin/sh",
            ["-c", "printf 'answer'; exec 1>&-; exec /bin/sleep 3"], timeout: 1)
        XCTAssertEqual(String(decoding: data, as: UTF8.self), "answer")
        XCTAssertLessThan(start.duration(to: .now), .seconds(2))
    }

    func testDrainsLargeResponseAndDoesNotBlockOnStderr() async throws {
        let data = try await CLI.launch("/bin/sh",
            ["-c", "head -c 200000 /dev/zero >&2; head -c 300000 /dev/zero"], timeout: 4)
        XCTAssertEqual(data, Data(count: 300000))
    }

    func testRepeatedFastExits() async throws {
        for n in 1...60 {
            let data = try await CLI.launch("/bin/echo", [String(n)], timeout: 2)
            XCTAssertEqual(String(decoding: data, as: UTF8.self), "\(n)\n")
        }
    }

    @MainActor
    func testStalledReadHidesOldPassAndNextPollRecovers() async throws {
        var reads = 0
        let monitor = LocalBuildRefresh {
            reads += 1
            if reads == 2 {
                _ = try await CLI.launch("/bin/sh", ["-c", "printf partial; exec /bin/sleep 5"], timeout: 0.2)
                XCTFail("A partial response must time out")
            }
            return LocalResults(builds: [], rejected: reads)
        }
        await monitor.refresh()
        XCTAssertNotNil(monitor.results)
        let poll = Task { await monitor.watch(interval: .milliseconds(100)) }
        defer { poll.cancel() }
        try await eventually { monitor.refreshing }
        await monitor.refresh()
        XCTAssertEqual(reads, 2, "manual refresh must not overlap the current read")
        try await eventually { monitor.problem != nil }
        XCTAssertNil(monitor.results)
        XCTAssertFalse(monitor.refreshing)
        XCTAssertTrue(monitor.problem?.contains("timed out") == true)
        try await eventually { (monitor.results?.rejected ?? 0) >= 3 }
        XCTAssertNil(monitor.problem)
        XCTAssertFalse(monitor.refreshing)
        poll.cancel()
        await poll.value
        let endCount = reads
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(reads, endCount)
    }

    @MainActor
    func testCompletionOnNextAutomaticPoll() async throws {
        var finished = false
        let monitor = LocalBuildRefresh {
            let state = finished ? "passed" : "running"
            let job = LocalResults.Job(id: 1, sha: "sample", state: state, updatedAt: 1,
                                       counts: nil, gates: nil, checksum: nil)
            return LocalResults(builds: [.init(game: "demo", repo: "studio/demo", branch: "main",
                recipe: "full", target: "linux", status: state, updatedAt: 1, head: "sample", jobs: [job])], rejected: 0)
        }
        let poll = Task { await monitor.watch(interval: .milliseconds(40)) }
        defer { poll.cancel() }
        try await eventually { monitor.results?.builds.first?.jobs.first?.state == "running" }
        finished = true
        try await eventually { monitor.results?.builds.first?.jobs.first?.state == "passed" }
        XCTAssertFalse(monitor.refreshing)
    }

    @MainActor
    private func eventually(_ predicate: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while !predicate() {
            if ContinuousClock.now >= deadline { XCTFail("Timed out waiting for the monitor"); return }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}
