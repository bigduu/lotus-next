# Lotus Next

[Get the desktop app](https://github.com/bigduu/Bodhi-AI/releases/latest) · [Kanban](#kanban) · [Interactive answers](#interactive-answers) · [Task tracking](#track-a-blocked-task) · [Run from source](#try-it-from-source) · [简体中文](README.zh-CN.md)

Lotus Next is the interface for [Bamboo](https://github.com/bigduu/Bamboo-agent) agents in your browser and the Bodhi desktop app. Ask a question, explore the answer with interactive charts, then follow the agent's work and review approvals in the same conversation.

**Already using Bodhi?** Open a chat. If you're running Bamboo with its bundled frontend, open [localhost:9562](http://127.0.0.1:9562). Bamboo runs the agent and connects to your models and tools. Available features depend on your client and server versions.

## Personal Bot

Open **Personal Bot → Briefs & follow-ups**. In a conversation with history, open the menu beside the title. You can schedule a morning or evening agenda, set quiet hours or ask “Watch the Windows acceptance ticket and tell me when it’s ready for review.” Review the source and choose **Allow and start** to activate a proposal.

Each check uses a summary of your open personal items, a single Work ticket or updates you provide. Your configured model can wait, report a change or finish monitoring. Reports stay in this panel. The assistant cannot read your email, send a message or approve a release through these checks.

Quitting Bamboo stops checks. After you reopen it, choose **Resume checks**. Missed briefs are skipped. Closing a browser tab leaves a separately running server active. This feature requires owner access and a compatible Bamboo server.

## Project Manager

With owner access on a compatible server, open **Project goal** in a Project Manager conversation or on the project's board. Set an objective and acceptance criteria. Enter ticket IDs, one per line, to limit the scope. A blank field covers current and future board tickets and includes read-only checks of Worker status. You can also review a proposal made in chat.

Start with monitoring only. If the host supports ticket dispatch, select **Allow automatic dispatch** to authorize it. During the grant of up to 30 days, Bamboo may start eligible Ready tickets in scope, including rework, under normal Work rules. It cannot approve or accept tickets for you. Accept each ticket and review current progress before confirming that the goal is complete.

Check the blocker and next review first. Compare the manager’s plan with the acceptance criteria and Bamboo’s snapshot. The bar shows the share of accepted tickets in that snapshot. An empty board has no bar. While waiting for a ticket or run to change, Bamboo keeps the grant and makes no model calls.

Open **Personal Bot → Project reports** to see updates across projects. Choose **Unread** to work through new reports. Marking a report as read leaves the filter in place. Choose **All** to see it again. Only the unread count is fetched before you open the list.

Quitting Bamboo stops project checks. Choose **Resume project** after restarting to resume eligible goals, previously enabled scans and automatic Worker wake-ups. Individually paused goals and scans stay paused. Pausing the project or ending a goal leaves Workers already running in place.

## Kanban

In a root chat with tasks, choose `/ui` and ask “Show progress and a Kanban board for this session.” Expand the blocked test card to see why it’s waiting for the build. As each step finishes, the board moves the cards and updates progress from 25% to 100%.

![Inspect a blocked test and watch all four tasks finish.](docs/demos/kanban-en.gif)

### Follow two subagents

In a regular chat, turn on **Team** to the left of the model picker to prioritize parallel work. You can keep reasoning low or turn it off. Team may increase usage. In an existing conversation the change applies with your next message. Turning Team off returns to on-demand collaboration and leaves current members running. Older Bamboo versions keep the Ultra option.

**Is the website ready to launch?** Two subagents check the design and the build in parallel. All 24 tests pass. Open the design review and you’ll see what the tests missed — the mobile page has no cover image.

![Two subagents finish their checks. Open the design review beside the main chat.](docs/demos/delegation-en.gif)

[Interactive tour](https://bigduu.github.io/Pavilion/tour/?lang=en) · Dispatch two subagents, add the missing cover and decide whether to allow `npm test`. The interactive example runs locally in your browser.

**Follow a branch.** Open **Subagents** in the workbench. The tree initially shows all levels. Select a title to read that member’s messages. Use the chevrons or left and right arrow keys to fold and open branches. A folded row counts hidden members and shows how many are running. The workbench remembers your folds for this session. Search and filter changes are temporary.

In **Inspector**, expand **Agent structure**. With more than four subagents you can search by title or ID and filter by status. Matches keep their path back to the root. Clear the search and filters to restore your folds.

**File changes** starts collapsed when more than five files have changed. Expand it to browse five files at a time or search by file name, path or a subagent whose changes have loaded. Select a file to see its changes in **Review**. With more than eight files, use **Switch file** to reopen the list. Each file shows up to ten edits per page. If the totals are partial, expand the section for details or load the remaining subagent changes.

**Compare contributions.** Expand **Team usage & contributions** to see current board entries such as findings and evidence beside the corresponding titles. A completed session alone does not confirm a result. The usage summary covers matching sessions among the latest 256 metrics records and excludes missing records from coverage.

*Recorded in the Lotus Next web interface with simulated Bamboo events. The sample results and animation speed are illustrative.*

<details>
<summary>Switch between board and list, then open the mobile layout ticket to check the evidence at 390 and 768 px</summary>

![Switch between board and list, then open the mobile layout ticket to check the evidence at 390 and 768 px](docs/demos/project-en.gif)

</details>

<details>
<summary>Review npm test and allow it once</summary>

![Review npm test and allow it once](docs/demos/approval-en.gif)

</details>

<details>
<summary>Compare the retry change from 1 to 3 side by side and expand the five passing tests</summary>

![Compare the retry change from 1 to 3 side by side and expand the five passing tests](docs/demos/review-en.gif)

</details>

## Interactive answers

In ordinary chat, Lotus tells the model it can include interactive views. Try asking “Which day sold best? We sold 12, 18 and 15 units Monday through Wednesday.” The model can choose a chart. Rendering depends on the layout it returns. Turn off **Interactive answers** under **Enhancement switches** in prompt settings to omit this guidance. You can still use `/ui` to specify a layout.

Try “Give me a counter starting at 7, with buttons to add one and set it to zero.” [Lotus UI v5](#lotus-ui-v5) runs interactive JSX locally in QuickJS. Expand the layout to inspect the code. Reloading resets local choices. Task changes, retries and approvals continue to use native Bamboo controls.

How many packs of cups should a café order for Saturday? Select `/ui`, add this request to the draft, review it and send.

> We sold 36 espressos and 44 lattes on Friday, 52 and 68 on Saturday, and 40 and 60 on Sunday. Let me pick a day on a stacked bar chart and set a reserve from 0 to 50%. Round up the number of cups and show how many packs of 25 to buy.

![Select Saturday and increase the reserve. The order changes from six packs to seven.](docs/demos/coffee-en.gif)

Saturday’s sales totaled 120 cups. Raising the reserve from 10% to 30% changes the order from **132 cups (6 packs)** to **156 cups (7 packs)**. Lotus recalculates locally. Open **Show layout** to check the inputs and formula.

### Lotus UI v5

<details>
<summary>Authoring and runtime limits</summary>

Ask for an interactive calculation in ordinary chat, or use `/ui` to include the editable component reference. Turning off automatic interactive answers omits the guidance. The renderer can still display explicit requests and history.

### Writing an answer

Only a closed, unindented, top-level `lotus-jsx` fence in assistant chat text opts in. Write the body of a synchronous function. Plain `jsx` samples, quotes, tool output and unfinished code stay inert.

```lotus-jsx
const [n, setN] = useValue("cups", 2)
return <Stack>
  <Slider label="Cups" min={1} max={10} value={n} onChange={setN} />
  <Row>
    <Button onClick={() => setN(v => Math.min(10, v + 1))}>Add one</Button>
    <Button onClick={() => setN(1)}>Minimum</Button>
  </Row>
</Stack>
```

Use another region in the same prose segment to show the result.

```lotus-jsx
const [n] = useValue("cups", 2)
return <Metric label="Total" value={25*n} unit="CNY" />
```

- Use `useState(initial)` for local state and `useValue(key, initial)` for shared state. Give controls a stable key when their labels change or repeat. Keep hook order stable and values JSON serializable. Rendering must be deterministic. A fresh QuickJS context rebuilds callbacks for each interaction. Setters accept a value or updater function.
- Layout supports fragments, function components, Stack, Row, Grid (cols 2–4), Box, Heading, Text and Badge. Use accent or warm tones. Metric takes label, value and an optional unit.
- Slider, Tabs and Checkbox send a number, selected option or boolean to `onChange`. Tabs takes options and value. Checkbox takes checked. Button uses `onClick`. Callbacks receive no browser event.
- Chart takes title, kind and points. Table takes title, columns and rows. Both reuse native data validation. Simple SVG geometry supports g, rect, circle, ellipse, line, polygon, polyline, path and text. URLs, arbitrary HTML, styles and imports are unsupported.
- Closed regions can be used as the rest of the reply streams. State transfers to matching history in the same viewport. Reopening the session starts from the model's initial values.

### Native evidence and approvals

Keep existing `lotus-ui` JSON v1–v4. It can appear alongside JSX. For example, use this separate fence for recorded file changes.

```lotus-ui
{"version":4,"blocks":[{"type":"diff","source":"turn.fileChanges"}]}
```

Session tasks, changes, retries and approvals use the existing native components and Bamboo policy. Generated controls have no connection to task APIs, the user's filesystem, the DOM or network. Inspect generated calculations before relying on them.

### Runtime limits

The worker loads Sucrase and the QuickJS asm.js build on demand under Bamboo's existing script policy. The guest receives only its sources, serialized local state and local events. The client validates the returned tree before mapping nodes to components. No model script runs in the browser's JavaScript realm.

Each prose segment admits four regions of up to 12,000 UTF-16 code units each. The group shares a 12 MiB guest heap limit, 384 KiB stack limit, 80 ms deadline after four initial interpreter polls (128 polls maximum), 65,536 code unit result limit, 320 nodes and 14 levels. An outer worker watchdog covers compilation and unresponsive jobs. If a region fails, the group shows source. Native panels remain separate.

Run `npm run test:run -- src/solid/markdown/library/v5` and `npm run test:e2e -- e2e/library.spec.ts -g JSX` to check the interpreter and browser integration.

</details>

## Track a blocked task

In a root chat with tasks, choose `/ui` and ask for a dependency graph. Select a step to see its status, prerequisites and notes.

![Follow the website launch back to two prerequisites. The copy is ready, but the mobile cover image is missing.](docs/demos/dependencies-en.gif)

Why is the website launch on hold? The copy is ready, but **Prepare images** shows the mobile cover is missing. A task graph reads live session state, so earlier answers can reflect later changes.

*The chart and graph were recorded in the web client with sample responses and tasks. No model or live project was involved. [Related browser tests](e2e/library.spec.ts)*

<details>
<summary>Task approvals, retries, data tables and session controls</summary>

- **Compare data in web chat.** Select `/visual`, add your request and data to the editable draft, then send it. A compatible `lotus-ui` reply offers local sorting and optional filters and bars. Check the source against your data. Reopening the chat resets the controls. Unsupported replies remain readable as Markdown.
- **Follow Agent tasks in a root session.** Select `/taskview`, add a request such as “show the blocked count, then progress and the task list”, and send. The model describes a `lotus-ui` v2 layout. Lotus reads the current session’s tasks and keeps earlier replies up to date. Filter by status or expand a task to inspect prerequisites, blockers and evidence. When Bamboo requests permission, select **Review operation** to inspect the session’s operation and resource. You can allow or deny once if supported. Closing the dialog leaves the request pending. The button appears on earlier task views too. It always refers to the live session request, never an individual task or a past approval. The layout cannot create tasks or grant permissions. Child and local text sessions have no task source.
- **Edit or retry a task.** In an idle ordinary root session, choose **Edit task** for the approach, priority or phase of a pending or blocked step. **Retry task** is available on blocked leaf steps with completed prerequisites. Choose **Review request** to inspect the one-time approval from Bamboo, then allow or deny. Allowing an edit updates the plan directly. Allowing a retry starts an Agent turn and can repeat earlier work. Tool calls still follow session permissions. Closing the preview sends no decision. Your draft stays intact. These actions require a Bamboo server with task approvals.
- **Follow a task as it happens.** Read streaming responses, reasoning and tool activity, and respond to approval or question dialogs.
- **Keep project conversations organized.** Switch sessions, preserve drafts and export a conversation as Markdown or PDF. A desktop split view supports a second interactive chat pane.
- **Transfer one draft between Web and Native (development builds).** In an authorized local chat, choose **Transfer draft → Export JSON**. Save the unencrypted file privately (Native uses Downloads). In an empty chat draft on the other client, choose **Transfer draft → Choose draft file**, review it and select **Fill empty draft**. This never sends. Unconfirmed deliveries are read-only. Web shows text attachments as editable `[File]` blocks. The file limit is 2 MiB. Each PNG or JPEG is limited to 1 MiB and 4096 pixels per side, with 8 megapixels across all images. Keep secrets out and delete the file when finished. In older desktop builds, check the conversation first, copy only text you know is unsent and reselect attachments manually.
- **Resize the ticket board** by dragging the divider between chat and the board. Lotus remembers the width on this device. Double-click the divider to restore automatic sizing.
- **Configure the tools behind the conversation.** Open settings for providers, MCP servers, plugins, skills and permissions, plus runtime features such as workflows and schedules where supported by the connected Bamboo version.
- **Work at different screen sizes.** Use responsive desktop/mobile layouts, light/dark/system themes and a graphics-safe mode for constrained environments.

</details>

<details>
<summary>Interactive answer formats and linked controls</summary>

For example, ask `/ui Show progress and the task board, then this reply’s changes and test report`. A model can return this layout as part of its answer.

```lotus-ui
{"version":4,"blocks":[
  {"type":"progress","source":"session.tasks"},
  {"type":"kanban","source":"session.tasks"},
  {"type":"diff","source":"turn.fileChanges","mode":"split"},
  {"type":"testReport","source":"turn.testResults"}
]}
```

- **Current session** views show task counts, status lanes, the dependency graph, live command output and pending Bamboo approvals. Earlier replies follow the current state.
- **Recorded views** show the reply’s changed files, unified and split patches, Git snapshots, tool images, command output, recognized test summaries, timeline and available usage. Ask for the layout in the same turn as the work. Empty views mean the required evidence is unavailable.
- **Model content** includes suggested patches, static phone or desktop previews, charts, searchable tables, comparisons and forms. Forms and rerun controls can prepare an editable draft. Review it before sending. Keep secrets out of generated forms. Static previews disable scripts, navigation and external resources.

### Linked controls and results

Enter `/ui` and ask for a daily sales chart with an adjustable reserve. Review the expanded prompt before sending. This layout reproduces the cup and pack calculation above.

```lotus-ui
{"version":4,"blocks":[
  {"type":"heading","text":"Plan the weekend coffee order"},
  {"type":"bars","id":"cups","label":"Daily sales","series":["Espresso","Latte"],"selected":0,"points":[["Friday",36,44],["Saturday",52,68],["Sunday",40,60]]},
  {"type":"slider","id":"extra","label":"Reserve","min":0,"max":50,"step":5,"value":10,"unit":"%"},
  {"type":"grid","columns":2,"children":[
    {"type":"value","id":"order","label":"Order quantity","expr":["ceil",["/",["*","cups",["+",100,"extra"]],100]],"unit":" cups"},
    {"type":"value","label":"Packs of 25","expr":["ceil",["/","order",25]],"unit":" packs"}
  ]}
]}
```

- Use headings and text for conclusions, a row or responsive grid for related values, a box for a callout and a badge, icon or divider for emphasis. Recorded single-line edits can show word changes with the full patch available.
- Expressions can refer to earlier numeric controls and computed values by ID. Bars, segmented controls and charts expose the chosen number. Two-series bars expose the sum. Tables and comparisons can expose a numeric column, forms one numeric field. A dash means the value could not be computed. Check the model's data and formula under **Show layout**.
- Use version before blocks for streaming. Completed top-level blocks appear as they arrive. Host views wait for a closed fence. Numeric choices carry through to the matching saved message, then reset on reload. Text fields remain local to the mounted view. No model scripts run. Earlier versions remain supported.
- The v4 decoder accepts up to 32 nodes, four levels and 32,768 characters. Each expression allows 64 nodes and eight levels. Unsupported layouts fall back to code.

For development see the [Solid entry point](src/solid/markdown/library/index.ts), [authoring examples](src/solid/markdown/library/prompt.ts) and [browser cases](e2e/library.spec.ts). Use a validated layout keyed by the parsed fence. Host contexts supply scoped session and reply data. Invalid declarations remain readable as code.

</details>

<details>
<summary>Create a project and start a chat · browser demo</summary>

Open **Manage projects**, enter a name and select a folder on the Bamboo host. Choose **Create**, then **Start chat in this Project**. Check the project directory above the message box before sending.

![Create the Harbor project, choose its folder and begin an unsent draft in the new workspace.](docs/demos/project-workspace-en.gif)

*Recorded in the web client with a [simulated project API](e2e/project-creation.spec.ts). The demo leaves the message in the composer.*

</details>

<details>
<summary>Browse with your agent</summary>

Open **Side panel → Browser** in a chat. On a CEF-enabled macOS Bodhi build connected to its local Bamboo sidecar, both shared and clean tabs display the same Chromium page the agent controls. The tab strip and address bar stay in Lotus. Standalone web clients and remote servers use Bamboo's frame stream when available.

- From **Browser account mode → Import cookies…**, choose a JSON array for the exact current HTTPS host or a loopback test page. Check the host in Bodhi's confirmation. Importing can replace a sign-in for every chat and agent using this shared account.
- From **Browser tools → Load unpacked extension…**, choose a trusted Manifest V3 folder with explicit site permissions. Use the trash button to remove an extension. Restart Bodhi to apply changes.

These controls appear on native shared pages. Bodhi handles files and confirmation locally. Lotus sends only the requested action and identifiers through the desktop bridge.

</details>

<details>
<summary>Follow a local Magpie model</summary>

Select a model in Magpie’s Bamboo plugin on the computer running Bamboo. Open **Settings → Provider → Review Magpie selection**, check the gateway and protocol, and apply. Leaving the default checkbox clear saves a provider without changing your chat default.

When Bamboo offers **Set as the chat default and follow model changes in Magpie**, checking it also lets Bamboo switch the default for new chats when you select another compatible model. Existing chats keep their models. Change the default manually or choose **Stop following Magpie** in Provider settings to stop. Older hosts apply a single selection.

</details>

## Try it from source

Requirements: Node.js **22.12+**, npm, and a compatible Bamboo server. Start Bamboo separately using its [setup instructions](https://github.com/bigduu/Bamboo-agent#readme), with the API listening on `127.0.0.1:9562`. Then, in this directory:

```bash
npm ci
npm run dev -- --host 127.0.0.1
```

Open **http://127.0.0.1:9563**. On a fresh backend, finish `bamboo init` first; the initial setup gate directs you to backend/desktop configuration. Open **Settings → Provider** to configure a provider if your Bamboo instance does not already have one. Start with a small task in a sample workspace, then follow the tool activity and any approval prompts.

The explicit host option keeps this development server on loopback; the repository's unqualified `npm run dev` listens on the network. Vite proxies `/api` and `/v2` to Bamboo on port `9562`. An unavailable backend cannot execute tasks or provide server-backed settings.

<details>
<summary>Production build, package versions and localization</summary>

### Production build

```bash
npm run build
# In a separate shell with Bamboo installed:
bamboo serve --static-dir /absolute/path/to/lotus-next/dist --port 9562
```

Open **http://127.0.0.1:9562** when Bamboo is ready. This uses the frontend you just built. The npm package supplies frontend assets for Bamboo to serve.

## Source, npm package and desktop release

Bamboo and Bodhi use Lotus Next by default and retain the previous Lotus frontend for rollback.

The source manifest uses `0.0.0`. For published versions and packaged consumers, see the [npm package](https://www.npmjs.com/package/@bigduu/lotus-next) and [Bodhi releases](https://github.com/bigduu/Bodhi-AI/releases).

## Runtime and localization

For a separately hosted frontend, set `VITE_BACKEND_BASE_URL` to the Bamboo endpoint.
[Runtime endpoint rules](src/runtime/runtimeConfig.ts) · [Available languages](src/shared/i18n/runtime.ts)

</details>

<details>
<summary>macOS native preview and component galleries</summary>

### macOS native preview

**Bamboo desktop** uses the same Lotus Kit interface and a bundled, API-only Bamboo engine. On Apple Silicon, `python3 native/package-macos.py --bamboo --version 2026.12.1 --build 1 /tmp/Bamboo.app` prepares the client input for the [desktop assembler](https://github.com/bigduu/Bodhi-AI/tree/dev/native-macos). Complete assembly before launch. It uses its own app identifier and storage. Keep your existing Bodhi installation and history.

On the first launch with a [handoff-capable host](https://github.com/bigduu/Bodhi-AI/blob/dev/docs/releasing.md#native-profile-handoff), choose a separate profile or review a copy of local history. Quit Bodhi AI, resolve pending sends and save drafts before copying. Use a preview pinned to the exact active Bamboo and Lotus releases. Review the chats, projects, session attachment files (including older files) and exclusions. Set up your model and sign in again in the preview. Keep both builds and leave the original history unchanged.

Check the side chat count in both previews. A compatible host can copy stopped side chats along with their original conversations. Review any omissions and save what you need separately, including side chats absent from the list on earlier hosts. Side chats keep their original model identity. Changing the model in the main conversation does not change it in the side chat. Finish the return with the same preview build before upgrading.

If a chat is replaced, use **Copy old drafts** to keep unsent text. Check whether a side question arrived before sending it again. Automatic text recovery checks both the session identity and the creation time. When a backup lacks the current creation time, the preview keeps it out of the editor. In an imported profile you can inspect saved text during the return review. Save any text you need elsewhere before quitting.

To take new history back, open **Settings → General**, finish tasks and save your drafts, then choose **Create return copy**. Wait for side chats to finish, including those in closed panels. Review any unconfirmed question before sending an edit. The preview checks for active side chats before stopping its engine. If the check fails, return to the preview and try again once the work is finished. After shutdown, the host checks the source again. After approval it creates a separate `BodhiReturn` profile. The space estimate includes a working tree, a snapshot and the verified public components for offline startup. Allow additional room for indexes. Quit both clients and use the command shown in the preview every time you open that copy. The ordinary Bodhi AI icon still opens the original. An existing native profile cannot receive a merge. Updates are held while using an imported profile.

In a managed browser tab, click an editable field and type directly. With Pinyin selected in macOS, choose a candidate to commit text. The native editor follows the page caret where Chromium can report it. Use Command-A to select all, Shift with arrows to extend a selection, Command-C to copy and Command-V to paste plain text. Copy is scoped to the current HTTP(S) tab and excludes password fields and selections above 16 KiB.

In a managed shared tab, open **Browser tools** on an HTTPS site or a loopback fixture. Choose host-only cookies in JSON or a trusted unpacked Manifest V3 folder, then review the native confirmation. All chats sharing the account can use the imported sign-in. Restart the browser to apply extension changes. Clean tabs and connections to other servers cannot manage this profile.

For signed builds, supply `--update-url` and `--update-public-key` together. Settings shows the NSH update status, download progress and install choices. Installation waits for local service shutdown. Builds without a feed remain manual.

Lotus Native uses NSH 0.11.1 and AppKit. It runs without Node, npm packages, a frontend server or a WebView. Keep `native` and `src` in the checkout, install [NSH and its matching macOS runtime](https://github.com/longbridge/nsh/releases/tag/v0.11.1), then run `nsh run --target macos` from `native/lotus`. Choose **设置服务地址** to connect to your separately running Bamboo server. Use localhost, 127.0.0.1 or a trusted HTTPS server. Passwords and device tokens stay in memory.

After an assistant reply finishes, Native can render up to four top-level `lotus-ui` and `lotus-jsx` blocks in one message (up to 98,304 UTF-16 code units). It reuses the Web validation rules and supports comparison tables, charts, read-only model patches, local forms and calculations. Task views show data from the current session and offer a manual refresh. Board and graph views show dependencies as a list. Static JSX supports local scalar `useState`, shared `useValue`, simple arithmetic and predefined controls such as sliders and buttons. Interactions never run model-provided JavaScript, edit drafts or send messages. Choose **View source** to see the original block.

Each JSON block can use up to 32,768 UTF-16 code units and each JSX block up to 12,000. Native also bounds nesting, the number of controls and chart count. Unsupported or oversized content stays as source code. This includes arbitrary JavaScript, HTML, tool evidence, approvals and command controls. Regular Markdown links and images retain their existing confirmation steps.

The preview includes streamed conversations, native menus and dialogs, image attachments, existing-session Ultra switching, tool activity and approvals, side chat, search, split views, projects, worktrees, discussions and a workbench. The project board and list support Sprint and backlog views. On compatible hosts, choose a sort order, priority or overdue filter across all pages. Text search and the status selector apply to loaded tickets. The seven settings groups contain the same 18 destinations as Lotus. Changes to providers, permissions, MCP, plugins or configuration sharing can modify the connected server. Enabling draft prediction lets Bamboo send draft text and session context to its Fast model.

When Bamboo offers a ticket plan, open **Project goal** and review **Proposed tickets** in dependency order. Check each objective and its acceptance criteria before you confirm creation or choose **Decline and pause**. Ready tickets may start under an existing dispatch grant. If a decision is unconfirmed, refresh to check the result. **Created tickets** opens existing cards on the project board.

Run `nsh check`, `nsh test` and `nsh test --target macos --headless -j 1` in the same directory. From the repository root use `python3 native/package-macos.py "/tmp/Lotus Native.app"` for the complete local preview. Use a new output path, Rust with Cargo, NSH and Xcode Command Line Tools. This adds a PDFKit page renderer and a Rust Mermaid renderer. Bare NSH runs retain file saving and diagram source when these helpers are missing. The `--managed` option produces an input for [Bodhi's separate native development assembly](https://github.com/bigduu/Bodhi-AI/blob/dev/docs/development.md). Assemble it with the pinned engine before use. Neither option changes your installed Bodhi or its updater. The npm package continues to ship the web client.

Availability depends on Bamboo and your access. Discussion rooms support owner controls and separate guest access. Open Work from Supervisor or a project manager to inspect the appropriate tickets, approvals, delivery and budget. The workbench also supports task graphs, descendant files, streamed child messages and workflow runs. Reopen a session to restore its tool tabs. Switching sessions restores your place in the current window. Eligible local text drafts and discussion read markers can survive restarts. Do not rely on draft recovery for attachments, private messages or remote sessions. Explicitly disconnecting clears local drafts for that origin. Remote access requires authentication and a fresh sign-in. Pinned plugin versions may include prerelease or build suffixes. Archive sources require HTTPS and a digest. Configuration exports exclude sensitive data by default. Including credentials requires selecting individual entries, setting a passphrase and reviewing the export before copying. The client rechecks identity and status before deleting a session, but the host API cannot prevent concurrent changes.

When you send a Supervisor work message, you can keep writing while the receipt is pending. If delivery is unclear, check the conversation before retrying. Retry uses the same message and ID. In the desktop preview, reconnect to the original local profile after a service interruption. Check drafts and delivery status before quitting. The quit warning appears even if the editor was empty. Quitting clears the in-memory retry record.

When connected to a browser-enabled Bamboo server, the standalone client can use an isolated or shared browser profile. The panel scales the stream locally by default. **Fit the page to this panel** resizes the host viewport for everyone using that page, including the agent. If the stream stalls at the first frame, the client requests one more image of the current page. The external service can require Node and Chromium. The bundled preview omits that service. Cookie and extension management requires the managed desktop host.

On a server offering `ledger.todos.v1`, owners can open **Ledger** from the sidebar. Review suggested items, schedule reminders in local time or follow a suggestion back to the source chat. If the service cannot confirm a change, copy any edits you need before refreshing. Refresh reads the current record without resending the change.

After opening the default Supervisor on a compatible server, owners can use **Briefs & follow-ups** from the sidebar. Choose one source for each watch. An inbox watch waits for the progress updates you supply. Configure daily briefings and quiet hours separately. The server runs these checks until it stops. Resume them explicitly after a restart.

The sidebar, command palette, project work, workbench and Lotus Kit controls support Simplified and Traditional Chinese, English, Japanese, French and Hindi. Some settings and older error messages still appear in Chinese or English.

### Native component gallery

[Lotus Kit](docs/demos/README.md#lotus-kit) provides the controls used in Lotus Native. Run `nsh run --target macos` from `native/lotus-gallery` to try the controls, switch themes and resize the window. The gallery runs locally without a Bamboo connection. Use `nsh check` and `nsh test` in the same directory to verify it.

### Solid 2 component gallery

Run `npm run dev:solid` and open `http://127.0.0.1:9573/solid-preview.html`.
Use `npm run test:e2e:solid` for the Solid browser fixtures. Side Chat requires
a Bamboo version that advertises the capability. [Side Chat screenshot](docs/demos/solid-preview-side-chat.png).

</details>

## Develop and verify

[Verification commands](docs/verification.md) · [Delivery](docs/delivery.md)

## License

Project-owned code and documentation are licensed under the [MIT License](./LICENSE).
Third-party components retain their respective licenses and copyright notices.
