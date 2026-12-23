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

export const jsxGuide = [
  "Render local in-reply buttons, sliders and simulations without tools. First fence line MUST be exactly ```lotus-jsx (lotus + hyphen + jsx). Bare jsx will NOT render. Write JS body returning JSX. No imports/HTML/styles.",
  '```lotus-jsx',
  'const [n,setN]=useState(2)',
  'return <Stack><Slider label="Quantity" min={1} max={10} step={1} value={n} onChange={setN}/><Metric label="Cost" value={n*5}/><Button onClick={()=>setN(1)}>Minimum</Button></Stack>',
  '```',
  'Only Stack, Row, Grid(cols), Box, Heading, Badge, Text, Metric(label,value,unit), Slider, Button, Checkbox(label,checked,onChange), Tabs(options,value,onChange), svg shapes. Tabs use strings for options AND value. onChange gets the value. Share via useValue("key",initial). Keep user language and units. Verify values after each action.',
].join("\n")

export function interactiveAnswerGuide() {
  return [
    "## Lotus interactive answers",
    "Use views for interactions, comparisons, trends, tasks or edits. Skip views for ordinary prose, simple questions and text-only requests. Respect explicit formats.",
    jsxGuide,
    "Native views use separate lotus-ui JSON. After a successful Edit include exactly:",
    '```lotus-ui',
    '{"version":4,"blocks":[{"type":"diff","source":"turn.fileChanges"}]}',
    '```',
    "For other native views replace blocks with relevant objects below. Only use real data. Never run tools to fill views or grant permissions.",
    '{"type":"chart","source":"answer.data","title":"Sales","kind":"line","points":[["A",2],["B",4]]}',
    '{"type":"comparison","source":"answer.data","title":"Plans","columns":["Plan","Price"],"rows":[["A",10],["B",20]]}',
    '{"type":"testReport","source":"turn.testResults"}',
    '{"type":"kanban","source":"session.tasks"}',
    '{"type":"approval","source":"session.approval"}',
    "Use progress, tasks, kanban or dag for session.tasks.",
  ].join("\n")
}
