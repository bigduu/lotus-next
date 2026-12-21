import { uiText } from "@shared/i18n/text"

// A compact, editable authoring reference. The decoder tests exercise each example.
export const examples = [
  { type: "progress", source: "session.tasks" },
  { type: "metric", source: "session.tasks", field: "blocked" },
  ...["tasks", "kanban", "dag", "breakdown"].map(type => ({ type, source: "session.tasks" })),
  { type: "approval", source: "session.approval" },
  { type: "terminal", source: "session.commands" },
  { type: "diff", source: "turn.fileChanges", mode: "split" },
  { type: "diff", source: "turn.gitDiff" },
  { type: "fileTree", source: "turn.fileChanges" },
  { type: "gallery", source: "turn.images" },
  { type: "terminal", source: "turn.commands" },
  { type: "testReport", source: "turn.testResults" },
  { type: "timeline", source: "turn.events" },
  { type: "dashboard", source: "turn.usage" },
  { type: "diff", source: "answer.patch", patch: "@@ -1 +1 @@\n-old\n+new" },
  { type: "preview", source: "answer.html", html: "<main><h2>Draft</h2></main>" },
  { type: "chart", source: "answer.data", title: "Latency", kind: "line", points: [["A", 10], ["B", 20]] },
  ...["table", "comparison"].map(type => ({ type, source: "answer.data", title: "Plans", columns: ["Plan", "Cost"], rows: [["A", 20], ["B", 40]] })),
  { type: "form", source: "answer.data", title: "Settings", fields: [
    { type: "text", label: "Name", required: true }, { type: "number", label: "Count", min: 1, max: 10 },
    { type: "select", label: "Plan", options: ["A", "B"] }, { type: "toggle", label: "Logs" },
  ] },
]

export function libraryPrompt() {
  return [uiText("library_prompt"), JSON.stringify({ version: 3, blocks: [
    { type: "row", children: examples.slice(0, 2) }, examples[2],
  ] }), "row | stack (children), max 16 blocks, depth 3, up to 4 per row. No extra fields.",
  "chart.kind = line | bar | pie. diff.mode = unified | split. metric.field = total | pending | blocked | in_progress | completed.",
  ...examples.map(block => JSON.stringify(block)), "", uiText("library_request")].join("\n")
}
