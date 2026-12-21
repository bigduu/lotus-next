# Lotus UI v3

In the chat composer type `/ui` and add a request. The first submit expands an editable reference. Review the text and send it. For example, ask “Run the existing tests for this change and show the test report, changed files and diff together.” For charts, include the data to compare. The model must return a closed `lotus-ui` fence.

```lotus-ui
{
  "version": 3,
  "blocks": [
    {"type":"row","children":[
      {"type":"progress","source":"session.tasks"},
      {"type":"metric","source":"session.tasks","field":"blocked"}
    ]},
    {"type":"diff","source":"turn.fileChanges","mode":"split"},
    {"type":"testReport","source":"turn.testResults"},
    {"type":"approval","source":"session.approval"}
  ]
}
```

## Choosing a source

Earlier replies keep their own recorded tool results. A view of the current session follows that session even on an earlier reply. Generated examples are labeled separately. Missing evidence produces an empty state. Rendering a view never runs a command or grants permission.

| Component | Source | Behavior |
| --- | --- | --- |
| `diff` | `turn.fileChanges` | Successful edit results, file selection, wrapping, unified or split mode and Review handoff |
| `diff` | `turn.gitDiff` | Snapshot of an eligible successful standalone `git diff` command in this reply |
| `diff` | `answer.patch` | Model suggestion in `patch` containing a unified hunk. Unapplied, limited to 600 lines |
| `fileTree` | `turn.fileChanges` | Browse changed paths, select a patch and open Review |
| `gallery` | `turn.images` | Preview safe tool images, compare inline raster images and explicitly open same-session attachments |
| `preview` | `answer.html` | Static `html` document at phone or desktop width. Only selected elements and flat styles survive. Scripts, navigation and resource loads are disabled |
| `terminal` | `turn.commands` or `session.commands` | Recorded command output or the current stream. Search, filter failures, draft a rerun or stop an eligible active run |
| `testReport` | `turn.testResults` | Recognized runner output, summary counts when available, command status and rerun draft |
| `timeline` | `turn.events` | Search visible tool calls and inspect status and timing |
| `dashboard` | `turn.usage` | Available tokens, elapsed time, tool counts and failures. No estimated billing |
| `kanban`, `dag` | `session.tasks` | Status lanes with native task edit/retry dialogs, dependency navigation, zoom and details |
| `tasks`, `metric`, `progress`, `breakdown` | `session.tasks` | Current tasks and summaries. Metric field is total, completed, pending, in_progress or blocked |
| `approval` | `session.approval` | Review a current Bamboo permission request. The host supplies the target and allowed decisions |
| `chart` | `answer.data` | A `title`, `kind` of line, bar or pie and `points` as label-number pairs |
| `table`, `comparison` | `answer.data` | A `title`, distinct `columns`, rectangular `rows` of strings or numbers and optional `filter` column name. Search, sort, export JSON and review a comparison choice |
| `form` | `answer.data` | A `title` and `fields` with type, label and optional required. Text, number with optional min/max, select with options, and toggle are supported |

Use `row` or `stack` with `children`. The parser accepts up to 16 nodes in three levels, four children per row and one each of tasks, kanban, dag and approval per fence. Unknown properties, invalid sources and oversized declarations fall back to code. The 32,768-character fence limit also applies to v1 and v2. Only the root transcript supplies native task actions. Draft actions append to the existing draft for review. Never enter secrets in a model-provided form. Local control state can reset when a message unmounts.

## Reusing the components

Use the [Solid library entry](../src/solid/markdown/library/index.ts) inside Lotus Next. Parse a string with `parseAnswerLayout` and mount `LibraryAnswer` keyed by a validated v3 result. The component takes `blocks`, the original `source` string, a localized `text` resolver and an optional image preview callback. A single `LibraryNode` can render any validated subtree. Keep `TaskSource`, `ReplySource` and `LiveSource` under the owner of the appropriate session, reply and current run. The Markdown decoder imports only schema code and loads the components on demand.

See [authoring examples](../src/solid/markdown/library/prompt.ts) and the [browser test](../e2e/library.spec.ts). When adding a block, declare its source and strict decoder in the schema, add a renderer and translated labels, and test invalid inputs and unavailable evidence. Preserve the existing v1 comparison and v2 task commands.
