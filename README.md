# Lotus Next

[English](README.md) · [简体中文](README.zh-CN.md)

![Lotus Next brand illustration: a luminous lotus flower by the water, symbolizing clarity and beauty.](docs/assets/lotus-next-nature-hero.png)

*Brand illustration, not a software screenshot. The lotus symbolizes clarity and beauty.*

**Follow your agent's work from a browser or the Bodhi desktop app.** Lotus Next is the SolidJS 2 interface for [Bamboo](https://github.com/bigduu/Bamboo-agent), the core of the [Zenith](https://github.com/bigduu/Zenith) local AI agent harness suite. It puts conversations, tool activity, permission requests and runtime settings in one place.

Use the browser interface when you already run Bamboo, or install [Bodhi](https://github.com/bigduu/Bodhi-AI/releases/latest) for a desktop shell that manages the engine. Lotus Next supplies the UI; Bamboo runs the agent and connects to your configured model provider and tools.

## What you can do

- **Compare team usage and contributions.** Open **Subagents → Team usage & contributions** in the workbench. The live tree shows who delegated to whom. Expand the summary for each member’s share of recorded tokens and current board entries. Usage covers matching sessions among the latest 256 metrics records. The coverage count excludes missing records. Click a child’s name to inspect its conversation.

- **Compose an interactive answer** with `/ui`. Ask for a chart and a table, a task board with dependencies, or a file diff and test report in the same reply as the work. Inspect [the component guide](#interactive-answers) for available sources and actions.
- **Compare data in web chat.** Select `/visual`, add your request and data to the editable draft, then send it. A compatible `lotus-ui` reply offers local sorting and optional filters and bars. Check the source against your data. Reopening the chat resets the controls. Unsupported replies remain readable as Markdown.
- **Follow Agent tasks in a root session.** Select `/taskview`, add a request such as “show the blocked count, then progress and the task list”, and send. The model describes a `lotus-ui` v2 layout. Lotus reads the current session’s tasks and keeps earlier replies up to date. Filter by status or expand a task to inspect prerequisites, blockers and evidence. When Bamboo requests permission, select **Review operation** to inspect the session’s operation and resource. You can allow or deny once if supported. Closing the dialog leaves the request pending. The button appears on earlier task views too. It always refers to the live session request, never an individual task or a past approval. The layout cannot create tasks or grant permissions. Child and local text sessions have no task source.
- **Edit or retry a task.** In an idle ordinary root session, choose **Edit task** for the approach, priority or phase of a pending or blocked step. **Retry task** is available on blocked leaf steps with completed prerequisites. Choose **Review request** to inspect the one-time approval from Bamboo, then allow or deny. Allowing an edit updates the plan directly. Allowing a retry starts an Agent turn and can repeat earlier work. Tool calls still follow session permissions. Closing the preview sends no decision. Your draft stays intact. These actions require a Bamboo server with task approvals.
- **Follow a task as it happens:** read streaming responses, reasoning and tool activity, and respond to approval or question dialogs.
- **Keep project conversations organized:** switch sessions, preserve drafts and export a conversation as Markdown or PDF. A desktop split view supports a second interactive chat pane.
- **Resize the ticket board** by dragging the divider between chat and the board. Lotus remembers the width on this device. Double-click the divider to restore automatic sizing.
- **Configure the tools behind the conversation:** open settings for providers, MCP servers, plugins, skills and permissions, plus runtime features such as workflows and schedules where supported by the connected Bamboo version.
- **Work at different screen sizes:** use responsive desktop/mobile layouts, light/dark/system themes and a graphics-safe mode for constrained environments.

These describe the source checkout, not a guarantee that every connected backend or older packaged app has the same capabilities. Settings screens do not themselves supply provider credentials, an MCP server or a running scheduler.

## Interactive answers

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

Enter `/ui` and ask for a daily sales chart with an adjustable reserve. Review the expanded prompt before sending. A compact example follows.

```lotus-ui
{"version":4,"blocks":[
  {"type":"heading","text":"Plan inventory"},
  {"type":"bars","label":"Sales","id":"cups","points":[["Fri",72],["Sat",119]],"selected":1},
  {"type":"slider","label":"Reserve","id":"extra","min":0,"max":50,"step":5,"value":10,"unit":"%"},
  {"type":"value","label":"Target","expr":["ceil",["/",["*","cups",["+",100,"extra"]],100]],"unit":"cups"}
]}
```

- Use headings and text for conclusions, a row or responsive grid for related values, a box for a callout and a badge, icon or divider for emphasis. Recorded single-line edits can show word changes with the full patch available.
- Expressions can refer to earlier numeric controls and computed values by ID. Bars, segmented controls and charts expose the chosen number. Two-series bars expose the sum. Tables and comparisons can expose a numeric column, forms one numeric field. A dash means the value could not be computed. Check the model's data and formula under **View layout**.
- Use version before blocks for streaming. Completed top-level blocks appear as they arrive. Host views wait for a closed fence. Numeric choices carry through to the matching saved message, then reset on reload. Text fields remain local to the mounted view. No model scripts run. Earlier versions remain supported.
- The v4 decoder accepts up to 32 nodes, four levels and 32,768 characters. Each expression allows 64 nodes and eight levels. Unsupported layouts fall back to code.

For development see the [Solid entry point](src/solid/markdown/library/index.ts), [authoring examples](src/solid/markdown/library/prompt.ts) and [browser cases](e2e/library.spec.ts). Use a validated layout keyed by the parsed fence. Host contexts supply scoped session and reply data. The parser allows 16 nodes over three levels and up to four children per row. Invalid declarations remain readable as code.

## Follow a local Magpie model

Select a model in Magpie’s Bamboo plugin on the computer running Bamboo. Open **Settings → Provider → Review Magpie selection**, check the gateway and protocol, and apply. Leaving the default checkbox clear saves a provider without changing your chat default.

When Bamboo offers **Set as the chat default and follow model changes in Magpie**, checking it also lets Bamboo switch the default for new chats when you select another compatible model. Existing chats keep their models. Change the default manually or choose **Stop following Magpie** in Provider settings to stop. Older hosts apply a single selection.

## Browse with your agent

Open **Side panel → Browser** in a chat. On a CEF-enabled macOS Bodhi build connected to its local Bamboo sidecar, both shared and clean tabs display the same Chromium page the agent controls. The tab strip and address bar stay in Lotus. Standalone web clients and remote servers use Bamboo's frame stream when available.

- From **Browser account mode → Import cookies…**, choose a JSON array for the exact current HTTPS host or a loopback test page. Check the host in Bodhi's confirmation. Importing can replace a sign-in for every chat and agent using this shared account.
- From **Browser tools → Load unpacked extension…**, choose a trusted Manifest V3 folder with explicit site permissions. Use the trash button to remove an extension. Restart Bodhi to apply changes.

These controls appear on native shared pages. Bodhi handles files and confirmation locally. Lotus sends only the requested action and identifiers through the desktop bridge.

## See a project prepared for a task

![Lotus Next creates a demo project through Bamboo and selects its workspace for a new task.](docs/demos/project-workspace.gif)

[Static image](docs/demos/project-workspace.png) · [Recording and reproduction](docs/demos/README.md)

Real browser recording against a real Bamboo backend at the audited source pins.
It uses an empty temporary workspace; no model is called and no task completion
is implied. This is source behavior, not acceptance of the published desktop app.

## Try it from source

Requirements: Node.js **22.12+**, npm, and a compatible Bamboo server. Start Bamboo separately using its [setup instructions](https://github.com/bigduu/Bamboo-agent#readme), with the API listening on `127.0.0.1:9562`. Then, in this directory:

```bash
npm ci
npm run dev -- --host 127.0.0.1
```

Open **http://127.0.0.1:9563**. On a fresh backend, finish `bamboo init` first; the initial setup gate directs you to backend/desktop configuration. Open **Settings → Provider** to configure a provider if your Bamboo instance does not already have one. Start with a small task in a sample workspace, then follow the tool activity and any approval prompts.

The explicit host option keeps this development server on loopback; the repository's unqualified `npm run dev` listens on the network. Vite proxies `/api` and `/v2` to Bamboo on port `9562`. An unavailable backend cannot execute tasks or provide server-backed settings.

### macOS native preview

**Bamboo desktop** uses the same Lotus Kit interface and a bundled, API-only Bamboo engine. On Apple Silicon, `python3 native/package-macos.py --bamboo --version 2026.12.1 --build 1 /tmp/Bamboo.app` prepares the client input for the [desktop assembler](https://github.com/bigduu/Bodhi-AI/tree/dev/native-macos). Complete assembly before launch. It uses its own app identifier and storage. Keep your existing Bodhi installation and history.

In a managed browser tab, click an editable field and type directly. With Pinyin selected in macOS, choose a candidate to commit text. The native editor follows the page caret where Chromium can report it. Use Command-A to select all, Shift with arrows to extend a selection, Command-C to copy and Command-V to paste plain text. Copy is scoped to the current HTTP(S) tab and excludes password fields and selections above 16 KiB.

In a managed shared tab, open **Browser tools** on an HTTPS site or a loopback fixture. Choose host-only cookies in JSON or a trusted unpacked Manifest V3 folder, then review the native confirmation. All chats sharing the account can use the imported sign-in. Restart the browser to apply extension changes. Clean tabs and connections to other servers cannot manage this profile.

For signed builds, supply `--update-url` and `--update-public-key` together. Settings shows the NSH update status, download progress and install choices. Installation waits for local service shutdown. Builds without a feed remain manual.

Lotus Native uses NSH 0.10.1 and AppKit. It runs without Node, npm packages, a frontend server or a WebView. Keep `native` and `src` in the checkout, install [NSH and its matching macOS runtime](https://github.com/longbridge/nsh/releases/tag/v0.10.1), then run `nsh run --target macos` from `native/lotus`. Choose **设置服务地址** to connect to your separately running Bamboo server. Use localhost, 127.0.0.1 or a trusted HTTPS server. Passwords and device tokens stay in memory.

The preview includes streamed conversations, native menus and dialogs, image attachments, existing-session Ultra switching, tool activity and approvals, side chat, search, split views, projects, worktrees, discussions and a workbench. The project board and list support Sprint and backlog views. On compatible hosts, choose a sort order, priority or overdue filter across all pages. Text search and the status selector apply to loaded tickets. The seven settings groups contain the same 18 destinations as Lotus. Changes to providers, permissions, MCP, plugins or configuration sharing can modify the connected server. Enabling draft prediction lets Bamboo send draft text and session context to its Fast model.

Run `nsh check`, `nsh test` and `nsh test --target macos` in the same directory. From the repository root use `python3 native/package-macos.py "/tmp/Lotus Native.app"` for the complete local preview. Use a new output path, Rust with Cargo, NSH and Xcode Command Line Tools. This adds a PDFKit page renderer and a Rust Mermaid renderer. Bare NSH runs retain file saving and diagram source when these helpers are missing. The `--managed` option produces an input for [Bodhi's separate native development assembly](https://github.com/bigduu/Bodhi-AI/blob/dev/docs/development.md). Assemble it with the pinned engine before use. Neither option changes your installed Bodhi or its updater. The npm package continues to ship the web client.

Availability depends on Bamboo and your access. Discussion rooms support owner controls and separate guest access. Open Work from Supervisor or a project manager to inspect the appropriate tickets, approvals, delivery and budget. The workbench also supports task graphs, descendant files, streamed child messages and workflow runs. Reopen a session to restore its tool tabs. Switching sessions restores your place in the current window. Eligible local text drafts and discussion read markers can survive restarts. Do not rely on draft recovery for attachments, private messages or remote sessions. Explicitly disconnecting clears local drafts for that origin. Remote access requires authentication and a fresh sign-in. Pinned plugin versions may include prerelease or build suffixes. Archive sources require HTTPS and a digest. Configuration exports exclude sensitive data by default. Including credentials requires selecting individual entries, setting a passphrase and reviewing the export before copying. The client rechecks identity and status before deleting a session, but the host API cannot prevent concurrent changes.

When connected to a browser-enabled Bamboo server, the standalone client can use an isolated or shared browser profile. The panel scales the stream locally by default. **Fit the page to this panel** resizes the host viewport for everyone using that page, including the agent. If the stream stalls at the first frame, the client requests one more image of the current page. The external service can require Node and Chromium. The bundled preview omits that service. Cookie and extension management requires the managed desktop host.

The sidebar, command palette, project work, workbench and Lotus Kit controls support Simplified and Traditional Chinese, English, Japanese, French and Hindi. Some settings and older error messages still appear in Chinese or English.

### Native component gallery

[Lotus Kit](docs/demos/README.md#lotus-kit) provides the controls used in Lotus Native. Run `nsh run --target macos` from `native/lotus-gallery` to try the controls, switch themes and resize the window. The gallery runs locally without a Bamboo connection. Use `nsh check` and `nsh test` in the same directory to verify it.

### Solid 2 component gallery

Run `npm run dev:solid` and open `http://127.0.0.1:9573/solid-preview.html`.
Use `npm run test:e2e:solid` for the Solid browser fixtures. Side Chat requires
a Bamboo version that advertises the capability. [Side Chat screenshot](docs/demos/solid-preview-side-chat.png).

### Production build

```bash
npm run build
# In a separate shell with Bamboo installed:
bamboo serve --static-dir /absolute/path/to/lotus-next/dist --port 9562
```

Open **http://127.0.0.1:9562** when Bamboo is ready. This uses the frontend you just built. The published npm package contains frontend assets, not a standalone agent or CLI.

## Source, npm package and desktop release

Lotus Next is the canonical UI used by current Bamboo/Bodhi source consumers. The old Lotus frontend is retained as an explicit rollback path in those consumers, rather than the default production frontend.

The source manifest uses `0.0.0`. For published versions and packaged consumers, see the [npm package](https://www.npmjs.com/package/@bigduu/lotus-next) and [Bodhi releases](https://github.com/bigduu/Bodhi-AI/releases).

## Runtime and localization

For a separately hosted frontend, set `VITE_BACKEND_BASE_URL` to the Bamboo endpoint.
[Runtime endpoint rules](src/runtime/runtimeConfig.ts) · [Available languages](src/shared/i18n/runtime.ts)

## Develop and verify

[Verification commands](docs/verification.md) · [Delivery](docs/delivery.md)

## License

Project-owned code and documentation are licensed under the [MIT License](./LICENSE).
Third-party components retain their respective licenses and copyright notices.
