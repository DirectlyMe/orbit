import Foundation

@main struct ReceiptTests {
    @MainActor static func main() async throws {
        try checkThemes()
        let session = Session()
        let page = ResultPage(status: "ok", session: "session", title: "Test", folder: "/tmp",
                              messages: [], roles: [], attachments: true)
        var approval = page
        approval.command = "npm test"
        approval.generation = "generation"
        let file = MobileAttachment(mediaType: "text/plain", name: "fixture.txt", data: Data("contents".utf8))
        let draft = MobileDraft(text: "Check this", items: [.init(file: file, preview: nil)])
        session.thread.composer = draft
        let reply = PendingWrite(request: Request(action: "reply", id: "reply", session: page.session,
                                                  text: draft.text, images: draft.images),
                                 target: WriteTarget(page))
        try session.apply(page, mode: .home)
        session.pending = reply

        session.applyReceipt("missing", mode: .home)
        try session.apply(approval, mode: .home)
        precondition(session.pending == nil, "A missing reply must release the approval controls")
        precondition(session.composer === draft && session.composer.canSend)
        precondition(session.draft == "Check this" && session.composer.images?.first?.data == file.data)

        let decision = PendingWrite(request: Request(action: "allow", id: "decision", session: approval.session,
                                                     generation: approval.generation), target: WriteTarget(approval))
        session.pending = decision
        session.applyReceipt("missing", mode: .home)
        try session.apply(approval, mode: .home)
        precondition(session.pending?.request.id == decision.request.id && decision.matches(approval, mode: .home),
                     "A missing decision must still be retryable")

        session.pending = reply
        session.applyReceipt("unknown", mode: .home)
        session.applyReceipt("missing", mode: .home)
        precondition(session.pending?.request.id == reply.request.id && session.thread.replyOutcomeUnknown,
                     "An earlier unknown receipt must stay unconfirmed")
        precondition(session.composer === draft)
        try checkStartDraft(file)
        try checkHomeStacks()
        try await checkHomeLoading()
        print("Mobile theme, receipt, start draft, Home grouping and incremental loading checks passed")
    }

    @MainActor private static func checkThemes() throws {
        let device = Device()
        func resolved(_ choice: String = "") -> MobileTheme {
            .resolve(override: choice, mac: device.session.macTheme)
        }
        let choices = MobileTheme.builtIns
        precondition(choices.count == 16 && Set(choices.map(\.id)).count == choices.count)
        precondition(choices.allSatisfy { !$0.id.isEmpty && $0.label?.isEmpty == false },
                     "Only Follow Mac uses the empty selection, and every built-in theme needs a display label")
        precondition(resolved().id == "default", "Follow Mac must work before pairing")
        for theme in choices { precondition(resolved(theme.id) == theme) }

        let home = ResultPage(status: "ok", cards: [], projects: [], models: [], permissions: "Auto",
                              revision: "1", theme: MobileTheme(id: "light"))
        device.applyHome(try HomePage(home))
        precondition(resolved().scheme == .light && resolved().colors?["canvas"] == 0xffffffff)
        for theme in choices { precondition(resolved(theme.id) == theme) }
        let page = ResultPage(status: "ok", session: "one", title: "Test", folder: "/tmp",
                              messages: [], roles: [], theme: MobileTheme(id: "nord"))
        try device.session.apply(page, mode: .home, requestedSession: "one")
        precondition(resolved("light").id == "light" && resolved().id == "nord")
        precondition(resolved("removed") == resolved())
        let custom = MobileTheme(id: "file", light: false, colors: MobileTheme.builtIns[0].colors)
        device.session.macTheme = custom
        precondition(resolved() == custom)
        device.session.macTheme = MobileTheme(id: "unknown")
        precondition(resolved().id == "default")
        let legacy = try JSONDecoder().decode(ResultPage.self, from: Data(#"{"status":"ok"}"#.utf8))
        try device.session.apply(legacy, mode: .pilot)
        precondition(resolved().colors?["canvas"] == 0x181818ff && resolved().colors?["accent"] == 0x339cffff)
        precondition(resolved("light").scheme == .light, "Test pairings can still use the iPhone’s theme preference")
    }

    private static func checkHomeStacks() throws {
        var result = try JSONDecoder().decode(ResultPage.self, from: Data("""
            {
              "status": "ok", "projects": [], "models": [], "permissions": "Auto", "revision": "v1",
              "cards": [
                {"session":"review","parent":"parent","parentTitle":"Release","group":"Named","sideSession":true,"title":"Review auth","folder":"Orbit","section":"Needs you","detail":"Approval","pinned":true},
                {"session":"working","parent":"parent","parentTitle":"Release","group":"Named","sideSession":true,"differentFolder":true,"title":"Review errors","folder":"Worktree","section":"Working","detail":"","pinned":true},
                {"session":"named","title":"Release","group":"Named","folder":"Orbit","section":"Working","detail":"","pinned":false},
                {"session":"unavailable","title":"Review docs","sideSession":true,"folder":"Orbit","section":"Working","detail":"","pinned":false},
                {"session":"other-child","parent":"other-parent","parentTitle":"Release","group":"Named","title":"Review tests","folder":"Orbit","section":"Working","detail":"","pinned":false},
                {"session":"parent","title":"Release","group":"Named","folder":"Orbit","section":"Recent · Idle","detail":"","pinned":false}
              ]
            }
            """.utf8))
        let page = try HomePage(result)
        let stacks = page.stacks()
        precondition(stacks.map(\.primary?.session) == ["parent", "named", "unavailable", nil])
        let family = stacks[0]
        precondition(family.section == "Needs you" && family.needsYouSummary == "1 needs you")
        precondition(family.children.map(\.section) == ["Needs you", "Working"])
        precondition(stacks[1].children.isEmpty, "A named group and a matching title do not make a side session")
        precondition(stacks[2].primary?.sideSession == true && stacks[2].children.isEmpty)
        precondition(stacks[3].children.map(\.session) == ["other-child"])

        precondition(family.childDraftStatuses { $0.session == "review" ? .draft : .checkDelivery } == [.checkDelivery, .draft])
        precondition(family.childDraftStatuses { _ in .draft } == [.draft])
        precondition(family.childDraftStatuses { _ in nil }.isEmpty)
        precondition(family.children[0].folderLabel(relativeTo: family.primary?.folder) == nil)
        precondition(family.children[1].folderLabel(relativeTo: family.primary?.folder) == "Worktree")
        precondition(family.children[1].folderLabel(relativeTo: "Worktree") == "Worktree",
                     "Different folders can have the same display label")

        let search = page.stacks(query: "errors")
        precondition(search.map(\.primary?.session) == ["parent"])
        precondition(search[0].section == "Working" && search[0].children.map(\.session) == ["working"])
        precondition(page.stacks(query: "Release")[0].children.map(\.session) == ["review", "working"])

        result.cards?.removeLast()
        let offPage = try HomePage(result)
        let siblings = offPage.stacks()[0]
        precondition(siblings.primary == nil && siblings.id == family.id)
        precondition(siblings.children.map(\.id) == family.children.map(\.id), "Draft identity must survive a change in grouping")
        precondition(siblings.children.map { $0.folderLabel(relativeTo: nil) } == ["Orbit", "Worktree"])
        let offPageSearch = offPage.stacks(query: "Release")
        precondition(offPageSearch[0].primary == nil && offPageSearch[0].children.map(\.session) == ["review", "working"])
        precondition(offPageSearch.last?.children.map(\.session) == ["other-child"], "Only the parent ID joins siblings")
    }

    @MainActor private static func checkHomeLoading() async throws {
        func batch(_ ids: [String], digest: String? = "original", more: Bool = false, theme: String = "default") throws -> HomePage {
            let cards = ids.map { id in
                HomeCard(session: id, title: id, folder: "Orbit", section: "Working", detail: "", pinned: false,
                         group: nil, parent: id == "child" ? "parent" : nil, parentTitle: nil,
                         sideSession: id == "child", differentFolder: nil)
            }
            return try HomePage(ResultPage(status: "ok", cards: cards, projects: [], models: [], permissions: "Auto",
                                           revision: "options", more: more, boardDigest: digest, theme: MobileTheme(id: theme)))
        }

        let first = try batch(["child", "first"], more: true)
        let device = Device()
        device.applyHome(first)
        let draft = device.startDraft!
        draft.message.text = "Keep this draft while loading"
        let familyID = first.stacks()[0].id
        let loaded = try await first.loadingMore { offset in
            precondition(offset == 2)
            return try batch(["parent", "needle"], more: true)
        }
        device.applyHome(loaded)
        precondition(device.startDraft === draft && draft.message.text == "Keep this draft while loading")
        precondition(loaded.nextOffset == 4 && loaded.cards.map(\.session) == ["child", "first", "parent", "needle"])
        precondition(loaded.stacks(query: "needle").map(\.primary?.session) == ["needle"])
        let family = loaded.stacks(query: "parent")[0]
        precondition(family.id == familyID && family.primary?.session == "parent" && family.children.map(\.session) == ["child"])

        let same = try await batch(["child", "first"], more: true, theme: "light").restoring(loaded) { _ in
            preconditionFailure("An unchanged board must not reread loaded batches")
        }
        precondition(same.nextOffset == 4 && same.cards.map(\.id) == loaded.cards.map(\.id) && same.theme?.id == "light")

        let changed = try await batch(["new", "child"], digest: "changed", more: true).restoring(loaded) { offset in
            precondition(offset == 2)
            return try batch(["parent"], digest: "changed")
        }
        precondition(changed.nextOffset == nil && changed.cards.map(\.session) == ["new", "child", "parent"])
        precondition(changed.stacks().first(where: { $0.id == familyID })?.children.map(\.session) == ["child"])

        let replacement = try batch(["new", "child"], digest: "changed", more: true)
        do {
            _ = try await replacement.restoring(loaded) { _ in try batch(["parent"], digest: "changed again") }
            preconditionFailure("A refresh must not combine batches from different board revisions")
        } catch {}
        do {
            _ = try await replacement.restoring(loaded) { _ in throw CancellationError() }
            preconditionFailure("A canceled refresh must propagate cancellation")
        } catch is CancellationError {}

        var reads: [Int] = []
        let rebased = try await first.loadingMore { offset in
            reads.append(offset)
            return try offset == 0
                ? batch(["new", "child"], digest: "changed", more: true)
                : batch(["parent", "last"], digest: "changed")
        }
        precondition(reads == [2, 0, 2] && rebased.cards.map(\.session) == ["new", "child", "parent", "last"])

        let legacy = try await batch(["first", "second"], digest: nil, more: true).loadingMore { offset in
            precondition(offset == 2)
            return try batch(["second", "third"], digest: nil, more: true)
        }
        precondition(legacy.cards.map(\.session) == ["first", "second", "third"] && legacy.nextOffset == 4,
                     "Overlap must not repeat a card or move the next offset backward")
        let ended = try await legacy.loadingMore { offset in
            if offset == 0 { return try batch(["first", "second", "third"], digest: nil) }
            precondition(offset == 4)
            return try batch([], digest: nil, more: true)
        }
        precondition(ended.nextOffset == nil && ended.cards.map(\.id) == legacy.cards.map(\.id))
        _ = try await ended.loadingMore { _ in preconditionFailure("An empty batch ends the feed") }

        let olderMac = try batch(["first", "second"], digest: nil, more: true)
        let afterRemoval = try await olderMac.loadingMore { offset in
            precondition(offset == 0 || offset == 2)
            return try batch(offset == 0 ? ["second", "needle"] : [], digest: nil)
        }
        precondition(afterRemoval.stacks(query: "needle").first?.primary?.session == "needle")

        let verified = try await olderMac.restoring(loaded) { offset in
            precondition(offset == 1)
            return try batch(["second", "needle"], digest: nil)
        }
        precondition(verified.cards.map(\.session) == ["first", "second", "needle"] && verified.nextOffset == nil)
        do {
            _ = try await olderMac.restoring(loaded) { offset in
                precondition(offset == 1)
                return try batch(["needle", "last"], digest: nil)
            }
            preconditionFailure("A shifted boundary cannot be trusted as a complete legacy search")
        } catch {}

        do {
            _ = try await first.loadingMore { _ in throw PilotError.missingResponse }
            preconditionFailure("A failed load must surface the error for retry")
        } catch PilotError.missingResponse {}
        let retried = try await first.loadingMore { offset in
            precondition(offset == 2)
            return try batch(["parent"])
        }
        precondition(retried.nextOffset == nil && retried.cards.map(\.session) == ["child", "first", "parent"])
    }

    @MainActor private static func checkStartDraft(_ file: MobileAttachment) throws {
        let device = Device()
        let scratch = HomeProject(id: "scratch", label: "Scratch")
        let project = HomeProject(id: "orbit", label: "~/Projects/Orbit")
        let model = HomeModel(id: "model", label: "Sonnet", efforts: ["low", "high"], effort: "low")
        var board = ResultPage(status: "ok", attachments: true, cards: [], projects: [scratch, project],
                               models: [model], permissions: "Auto", revision: "v1")
        let original = try HomePage(board).startOptions
        let idle = StartDraft(original)
        let customized = StartDraft(original)
        customized.selectProject(project.id)
        let typing = StartDraft(original)
        typing.message.text = "Stay here"
        let other = HomeModel(id: "other", label: "Opus", efforts: ["high"], effort: "high")
        var updated = board
        updated.projects = [project, scratch]
        updated.models = [other, model]
        updated.revision = "new"
        let defaults = try HomePage(updated).startOptions
        for draft in [idle, customized, typing] { draft.updateChoices(defaults) }
        precondition(idle.selectedProject == project && idle.selectedModel == other && idle.effort == "high")
        precondition(typing.selectedProject == scratch && typing.selectedModel == model)
        customized.updateChoices(original)
        precondition(customized.selectedProject == project && customized.selectedModel == model)

        device.applyHome(try HomePage(board))
        let draft = device.startDraft!
        precondition(draft.selectedProject == scratch && draft.selectedModel == model && draft.effort == "low")
        draft.selectProject(project.id)
        draft.selectEffort("high")
        draft.message.text = "Review the mobile composer"

        board.more = true
        board.cards = [
            HomeCard(session: "a", title: "A session", folder: "Orbit", section: "Working",
                     detail: "", pinned: false, group: nil, parent: nil, parentTitle: nil, sideSession: nil, differentFolder: nil),
        ]
        device.applyHome(try HomePage(board))
        precondition(device.startDraft === draft, "A board refresh must preserve the inline draft")
        let submission = draft.submission(revision: "v1")!
        let request = submission.request
        precondition(request.project == project.id && request.model == model.id && request.effort == "high")
        precondition(request.text == "Review the mobile composer" && draft.matches(request))

        // The project list can change independently of the model revision.
        board.projects = [scratch]
        device.applyHome(try HomePage(board))
        precondition(draft.project == nil && !draft.matches(request))
        precondition(draft.message.text == request.text && draft.submission(revision: "v1") == nil,
                     "An invalid destination must keep the draft without silently switching to Scratch")
        draft.selectProject(scratch.id)

        board.revision = "v2"
        board.models = [HomeModel(id: model.id, label: "Renamed model", efforts: ["low"], effort: "low")]
        board.permissions = "Updated Auto notice"
        device.applyHome(try HomePage(board))
        precondition(draft.effort == nil && draft.submission(revision: "v2") == nil)
        precondition(submission.project == project.label && submission.model == model.label &&
                     submission.effort == "high" && submission.permissions == "Auto",
                     "Recovery must display the target and permissions of the request that was sent")
        draft.selectEffort("low")
        precondition(draft.submission(revision: "v1") == nil && draft.submission(revision: "v2") != nil,
                     "A stale send tap must not use the replacement options")

        let attachmentOnly = StartDraft(try HomePage(board).startOptions,
                                        message: MobileDraft(items: [.init(file: file, preview: nil)]))
        let upload = attachmentOnly.submission(revision: "v2")!.request
        precondition(upload.text == "" && upload.images?.first?.data == file.data)
        board.attachments = false
        attachmentOnly.updateChoices(try HomePage(board).startOptions)
        precondition(!attachmentOnly.matches(upload) && attachmentOnly.submission(revision: "v2") == nil)
        precondition(attachmentOnly.message.items.count == 1, "Capability changes must preserve attached files")
    }
}
