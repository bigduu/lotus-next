import { expressionGuide, jsxGuide } from "@shared/utils/interactiveAnswers"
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

export const composition = [
  { type: "heading", text: "Plan supplies" },
  { type: "bars", id: "cups", label: "Sales", series: ["A", "B"], points: [["Fri", 40, 20], ["Sat", 60, 30]], selected: 1 },
  { type: "slider", id: "extra", label: "Reserve", min: 0, max: 50, step: 5, value: 10, unit: "%" },
  { type: "grid", columns: 2, children: [
    { type: "value", id: "target", label: "Required", expr: ["ceil", ["/", ["*", "cups", ["+", 100, "extra"]], 100]], unit: "cups" },
    { type: "value", label: "Budget", prefix: "$", expr: ["*", "target", 2], digits: 2 },
  ] },
] as const

export const primitives = [
  { type: "box", tone: "warm", children: [{ type: "row", children: [
    { type: "icon", name: "package" }, { type: "text", text: "Note" }, { type: "badge", text: "Estimate", tone: "accent" },
  ] }] },
  { type: "divider" },
  { type: "segmented", id: "price", label: "Size", points: [["S", 4], ["M", 6]] },
  { type: "chart", source: "answer.data", title: "Day", kind: "line", points: [["A", 1], ["B", 3]], id: "day" },
  { type: "table", source: "answer.data", title: "Packages", columns: ["Size", "Cost"], rows: [["A", 20]], id: "cost", field: "Cost" },
  { type: "form", source: "answer.data", title: "Order", fields: [{ type: "number", label: "Count" }], id: "qty", field: "Count", value: 1 },
] as const

export function libraryPrompt() {
  return [uiText("library_prompt"), jsxGuide,
    "Also supported in lotus-jsx: Chart(title,kind,points), Table(title,columns,rows).",
    "Native lotus-ui JSON", uiText("ui_composition_prompt"),
    JSON.stringify({ version: 4, blocks: composition }), uiText("ui_expression_prompt"),
    expressionGuide,
    "row | stack | grid | box (children), max 32 blocks, depth 4, up to 4 per row. tone = neutral | accent | warm.",
    "icon.name = coffee | clock | package | info | chart | trend | calendar. selected = index from 0. Single series bars omit series and use [label,value].",
    "chart.kind = line | bar | pie. diff.mode = unified | split. metric.field = total | pending | blocked | in_progress | completed.",
    ...[...primitives, ...examples].map(block => JSON.stringify(block)), "", uiText("library_request")].join("\n")
}
