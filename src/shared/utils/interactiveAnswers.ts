import { uiText } from "../i18n/text"

const key = "lotus_interactive_answers_enabled"

export const interactiveAnswersEnabled = () => localStorage.getItem(key) !== "false"
export const setInteractiveAnswersEnabled = (enabled: boolean) => localStorage.setItem(key, String(enabled))

// The editable slash-command drafts already specify their own layout version.
export function hasLayoutGuide(message: string) {
  return message.includes("lotus-ui") &&
    (["visual_answer_prompt", "task_view_prompt", "library_prompt"] as const)
      .some(key => message.startsWith(uiText(key)))
}

export const expressionGuide =
  'expr = number | id | [op,a,b] (+ - * / % min max < > <= >= ==) | [op,a] (ceil floor round abs) | ["if",condition,a,b].'

// This client knows which layouts it can render. Keep the automatic reference small
// and stable across turns. The editable /ui draft carries the complete catalog.
export function interactiveAnswerGuide() {
  return [
    "## Lotus interactive answers",
    "Prefer inline views for comparisons, trends, adjustable calculations, task status and reviewing edits.",
    "For those views only, follow the conclusion with one strict JSON fence tagged exactly lotus-ui. This is reply text. Use real data and only relevant blocks. No extra keys or scripts.",
    '```lotus-ui',
    '{"version":4,"blocks":[{"type":"bars","id":"n","label":"Quantity","points":[["A",20],["B",30]],"selected":0},{"type":"slider","id":"p","label":"Price","min":1,"max":10,"step":1,"value":2},{"type":"value","label":"Cost","expr":["*","n","p"]}]}',
    '```',
    "selected is a zero-based index but bars id n gives the actual selected number (20 or 30), NEVER the index. Use unique ASCII ids and reference earlier values by id. " + expressionGuide,
    "Other block examples (chart kind bar/line/pie, table or comparison):",
    '{"type":"chart","source":"answer.data","title":"Sales","kind":"line","points":[["A",2],["B",4]]}',
    '{"type":"comparison","source":"answer.data","title":"Plans","columns":["Plan","Price"],"rows":[["A",10],["B",20]]}',
    "After a successful Edit, include this exact fence for the recorded change:",
    '```lotus-ui',
    '{"version":4,"blocks":[{"type":"diff","source":"turn.fileChanges"}]}',
    '```',
    "Other evidence blocks (only for existing records, never run tools to fill a view or grant permissions):",
    '{"type":"testReport","source":"turn.testResults"}',
    '{"type":"kanban","source":"session.tasks"}',
    "For existing tasks use progress, tasks, kanban or dag with session.tasks.",
    "Omit the entire fence for ordinary prose, simple questions or text-only requests. Never output empty blocks. Follow explicit formats.",
  ].join("\n")
}
