# Projects preview

Run `node docs/site-tools/serve.mjs "$PWD" 5199` from the repository root after installing dependencies. Open the [sample board](http://127.0.0.1:5199/?claudeProjects=ready) in a browser. The Fixture data badge identifies this isolated renderer. Stop the server with Ctrl+C.

1. Open **Ship the billing page** on Home. Check the project chat, earlier messages and artifacts.
2. Search for **invoice** in the side panel. Open **Pick the invoice PDF layout** and check the breadcrumb. Clear the search.
3. Open **Wire the Stripe webhook**, choose **Open the session**, then use Back to return to the thread. Try Back (⌥⌘[) and Forward (⌥⌘]) with the keyboard.
4. Return to Home and open **Refresh the help center**. Its conversation and search should start independently.
5. Try the [error fixture](http://127.0.0.1:5199/?claudeProjects=error) to see the warning and retry action. Open the [ordinary fixture](http://127.0.0.1:5199/) to check Home without project cards.
6. In the [partial failure fixture](http://127.0.0.1:5199/?claudeProjects=partial), open **Ship the billing page**. Its last known threads are read-only. Choose **Retry threads** to refresh that project. **Refresh the help center** remains writable throughout.
7. Open the [rate limit fixture](http://127.0.0.1:5199/?claudeProjects=limited). The first billing thread read reports a simulated 429. Open **Ship the billing page** and check the retry countdown. After 30 seconds choose **Retry threads**. The cached rows become writable again.

## Integration boundary

The renderer uses the optional `OrbitBridge.claudeProjects` interface. Only the fixture bridge supplies it. Messages, thread changes and model picks in the preview are simulated. The desktop preload exposes no project operations. A restored project route without the bridge returns to Home.

The preview reuses the board's card grouping, visit history, breadcrumbs and subagent conversation components. Project-specific selection and local session links live in `ProjectView`. Remote markdown can open web links only. Delivery reconciliation requires a confirmed message ID. Matching text alone leaves the uncertain send available for review.

Live discovery, transcripts, artifacts, sending, thread changes and session settings are excluded until a supported authorization path covers each operation. The port contains no Claude Code credential reader or project network client. Before enabling any real adapter, verify account isolation, cancellation during sign-out, retry safety and incomplete reads. This preview models Claude Projects. It does not define a cross-provider project store.

## Actions and recovery

The preview needs no account or provider permissions. Open the linked project thread from the local card, or choose **Open the session** from a thread that runs locally. Local pins, plugin actions and completion controls stay with the local session. Marking the family done skips Project threads. Use **Resolve** or **Reopen** in the project panel for those threads. Orbit checks a fresh thread list after a change and only offers **Undo** when the response includes that action and the new state is confirmed. If the list is unavailable, **Try again** reloads it without repeating the change. Before undoing, Orbit checks that the same session still has the expected thread status.

**Send** posts to the open synthetic conversation. Model and effort picks affect its simulated settings. When a reply is missing or ambiguous, Orbit reads the settings again. An unconfirmed change needs a check before you repeat it. A refusal is shown immediately. If delivery is uncertain, check the transcript before choosing **Send again**. An explicit retry reuses the original message ID. **Dismiss** removes the pending row. Neither choice runs automatically. Archived or unavailable conversations cannot send.

**Try again** refreshes the project list. Cached conversations are read-only during a listing failure. **Retry artifacts** refreshes only the open project's artifacts. A failed read keeps the last successful list with a warning. With no previous result, the panel reports that artifacts are unavailable.

## Listing failures

The rate limit fixture reads at most four lists at once. Overlapping requests for the same list share one read. After a failure each list waits 15, 30, 60 and then 120 seconds between attempts. A longer delay from a simulated 429 takes precedence. A successful read clears that list’s delay. The visible board refreshes the fixture once a minute. Hiding the window or opening Settings pauses scheduled refreshes.

A valid empty list clears its rows. An unreadable list keeps the last known rows read-only and reports a failure. A partial list shows the usable rows with a warning. Losing access removes the affected project and its threads. A denial for the whole listing clears every project and resets local drafts and pending replies.

## Data and verification

Project data stays in memory in the browser fixture. No Projects request goes to a provider endpoint. The preview does not use the desktop data root, Keychain or a live account. External links point to the provider or GitHub and are separate from the fixture. Use the provider's own app to work with real projects or view real artifacts.

A visible conversation normally polls every 60 seconds. A failed poll retries after 15 seconds. After a send, the interval can drop to 2 seconds for up to 120 seconds. These reads use the in-memory bridge. Covering the view with Settings or hiding the document pauses scheduled polling.

Back and Forward restore earlier pages by reading them again. History holds the page count and scroll position. If an earlier page fails, use **Show earlier messages** to retry. A change in access resets the saved position.

Unsent drafts, pending replies and read markers survive navigation. Disabling Projects or removing a conversation from a successful listing discards its local state. A late send result cannot restore it. Reloading the fixture starts a new in-memory session.

Tests simulate account and organization changes during a delayed read or write. A synthetic 401 allows one renewal before dispatch for the same account and organization. If access changes, the preview discards the pending action and clears local state. There is no live sign-in, account switching or persistent message history in this preview.

Run `node --run test -- tests/shared/projectReadQueue.test.ts tests/renderer/projectListing.test.tsx tests/renderer/projectAccess.test.tsx tests/renderer/ProjectIntegration.test.tsx tests/renderer/ProjectBreadcrumb.test.tsx tests/renderer/ProjectPanel.test.tsx tests/renderer/RemoteThreadView.test.tsx` to exercise delivery, access changes, navigation and read failures offline.
