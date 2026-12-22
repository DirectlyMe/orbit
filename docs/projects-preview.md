# Projects preview

Run `node docs/site-tools/serve.mjs "$PWD" 5199` from the repository root after installing dependencies. Open the [sample board](http://127.0.0.1:5199/?claudeProjects=ready) in a browser. The Fixture data badge identifies this isolated renderer. Stop the server with Ctrl+C.

1. Open **Ship the billing page** on Home. Check the project chat, earlier messages and artifacts.
2. Search for **invoice** in the side panel. Open **Pick the invoice PDF layout** and check the breadcrumb. Clear the search.
3. Open **Wire the Stripe webhook**, choose **Open the session**, then use Back to return to the thread. Check the history menu and Forward.
4. Return to Home and open **Refresh the help center**. Its conversation and search should start independently.
5. Try the [error fixture](http://127.0.0.1:5199/?claudeProjects=error) to see the warning and retry action. Open the [ordinary fixture](http://127.0.0.1:5199/) to check Home without project cards.

## Integration boundary

The renderer uses the optional `OrbitBridge.claudeProjects` interface. Only the fixture bridge supplies it. Messages, thread changes and model picks in the preview are simulated. The desktop preload exposes no project operations. A restored project route without the bridge returns to Home.

The preview reuses the board's card grouping, visit history, breadcrumbs and subagent conversation components. Project-specific selection and local session links live in `ProjectView`. Remote markdown can open web links only. Delivery reconciliation requires a confirmed message ID. Matching text alone leaves the uncertain send available for review.

Live discovery, transcripts, artifacts, sending, thread changes and session settings are excluded until a supported authorization path covers each operation. The port contains no Claude Code credential reader or project network client. Before enabling any real adapter, verify account isolation, cancellation during sign-out, retry safety and incomplete reads. This preview models Claude Projects. It does not define a cross-provider project store.
