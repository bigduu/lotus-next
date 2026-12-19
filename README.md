# Lotus Next

[English](README.md) · [简体中文](README.zh-CN.md)

![Lotus Next brand illustration: a luminous lotus flower by the water, symbolizing clarity and beauty.](docs/assets/lotus-next-nature-hero.png)

*Brand illustration, not a software screenshot. The lotus symbolizes clarity and beauty.*

**Follow your agent's work from a browser or the Bodhi desktop app.** Lotus Next is the SolidJS 2 interface for [Bamboo](https://github.com/bigduu/Bamboo-agent), the core of the [Zenith](https://github.com/bigduu/Zenith) local AI agent harness suite. It puts conversations, tool activity, permission requests and runtime settings in one place.

Use the browser interface when you already run Bamboo, or install [Bodhi](https://github.com/bigduu/Bodhi-AI/releases/latest) for a desktop shell that manages the engine. Lotus Next supplies the UI; Bamboo runs the agent and connects to your configured model provider and tools.

## What you can do

- **Follow a task as it happens:** read streaming responses, reasoning and tool activity, and respond to approval or question dialogs.
- **Keep project conversations organized:** switch sessions, preserve drafts and export a conversation as Markdown or PDF. A desktop split view supports a second interactive chat pane.
- **Configure the tools behind the conversation:** open settings for providers, MCP servers, plugins, skills and permissions, plus runtime features such as workflows and schedules where supported by the connected Bamboo version.
- **Work at different screen sizes:** use responsive desktop/mobile layouts, light/dark/system themes and a graphics-safe mode for constrained environments.

These describe the source checkout, not a guarantee that every connected backend or older packaged app has the same capabilities. Settings screens do not themselves supply provider credentials, an MCP server or a running scheduler.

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

Use [NSH 0.10.1](https://github.com/longbridge/nsh/releases/tag/v0.10.1) with its matching macOS runtime. From `native/lotus`, run `nsh run --target macos`, choose **设置服务地址** and connect to a local Bamboo server. The AppKit interface supports text chat, streamed Markdown, session actions, model and permission menus, and a searchable settings window. It accepts loopback connections to localhost or 127.0.0.1. Tool cards, attachments, project management, switching an existing chat to Ultra, and remote sign-in remain outside this preview.

Settings has the same seven groups and 18 destinations as Lotus. Language, appearance, colours, experience mode and optional draft predictions are stored on this device. Enabling prediction lets Bamboo send draft text and session context to its Fast model. Some screens still use Chinese. Server controls require an admitted local connection. Saving changes such as model defaults, permissions or environment variables updates the connected Bamboo server.

This preview edits existing provider routes and labels. Provider creation and credential management remain in Lotus. Plugins and Jiandu expose version information and aggregate counts respectively. Configuration sharing supports export and preview. Cluster controls support browsing and creating groups.

Run `nsh check`, `nsh test` and `nsh test --target macos` in the same directory. To make a locally signed app use `nsh package --target macos --sign -`. The standalone app requires a separately running Bamboo server. The npm build continues to ship only web assets.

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
