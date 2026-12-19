# Lotus Native on macOS

Use the [NSH 0.10.1 CLI and matching runtime](https://github.com/longbridge/nsh/releases/tag/v0.10.1). The CLI bundles the AppKit client, including the shared TypeScript protocols in `src`. NSH provides the filesystem, WebSocket and compression APIs used by this bundle. The desktop client does not load the web distribution, run Node or start a local frontend service. Bamboo is a separate service. An optional plugin or MCP server on the Bamboo host may have its own requirements.

Run the following commands from `native/lotus`. The checkout needs no `node_modules`. The last command creates a locally signed application for testing.

```sh
nsh check
nsh test
nsh test --target macos
nsh package --target macos --sign -
```

To check the dependency boundary on a Mac with NSH already installed, use a clean copy of `native/lotus` and `src`. Resolve the CLI path before restricting tool lookup. For example, run these commands from that copy's `native/lotus` directory.

```sh
NSH_BIN="$(command -v nsh)"
env -u NODE_PATH -u NODE_OPTIONS PATH=/usr/bin:/bin:/usr/sbin:/sbin "$NSH_BIN" test
env -u NODE_PATH -u NODE_OPTIONS PATH=/usr/bin:/bin:/usr/sbin:/sbin "$NSH_BIN" package --target macos --sign -
```

The existing web distribution has its own npm build. Maintainers updating shared picker translations can run `node --experimental-strip-types scripts/sync-native-picker.mjs` at the repository root with the web dependencies installed. The generated translations are checked in.

## Desktop behavior

- Open **设置服务地址** to connect to local Bamboo, or explicitly select remote HTTPS. Use a trusted endpoint. Password sessions and device tokens stay in memory. Disconnecting clears both panes and unsent drafts. Automatic reconnection is limited to an uncredentialed loopback address.
- Use **⌘K** for session and command search. Type **@** to insert a workspace path, or **/** for commands and skills. The environment menu selects a preset and skills for one draft. Image attachments accept PNG, JPEG, WebP and GIF, up to 8 images, 10 MB each and 20 MB combined. Workspace-scoped drafts survive view changes in this app session.
- The new-session menu also offers a local, text-only fast chat. Existing fast chats on a remote host are read-only. Bamboo can choose regular session execution when starting a new chat. Active conversation tools, approvals, goals and loops depend on the session and advertised capabilities.
- The three project buttons lead to projects, project work and Git worktrees. Creating a branch and worktree is explicit and persists even if the draft is never sent. Project tickets and Sprints need the corresponding Bamboo authority. The workbench includes session details, memory and context inspection, files, changes, agents, workflows and side chat.
- Settings include provider credentials and routes, plugins and local models, MCP, scheduled tasks, memory, permission rules, notifications, clusters, system settings, metrics and configuration sharing. Administrative controls act on the connected server. Some settings require advanced mode. A loopback connection and the corresponding host capability are required for local-only integrations.
- Markdown and PDF exports use the macOS save panel and the Downloads write grant. The PDF contains rasterized pages with native font fallback. Use Markdown for searchable text.

## Remaining differences

- The browser panel uses Bamboo's own JPEG frame and input protocol. It does not embed a WebView or a CEF surface. The desktop preview does not manage native browser extensions or browser cookie imports.
- The preview supports owner-managed discussion rooms. Standalone guest entry, resuming an unsent draft after quitting, and attaching or detaching legacy Supervisor sessions are outside this build.
- The configuration exporter omits secrets. Some advanced dashboards, workflow scheduling and developer maintenance controls differ from the web application. Some labels remain Chinese.
- The host's session deletion API has no atomic revision check. The client rechecks identity and status before deletion, reads back the result, and reports individual failures. Concurrent changes can still race a delete. No automatic retries are issued for uncertain deletions.
- Local signing does not provide an Apple Developer ID or notarization. This preview is separate from the current Bodhi installer.
