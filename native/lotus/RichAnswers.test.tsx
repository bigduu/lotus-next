import { expect, open, test } from "nsh/test"
import { answerDocument } from "./AnswerDocument"
import { nativeJsx } from "./NativeJsx"

const wrap = (body: string, language = "lotus-jsx") => "~~~" + language + "\n" + body + "\n~~~"
const layout = (blocks: object[], version = 4) => wrap(JSON.stringify({ version, blocks }), "lotus-ui")
const calc = 'const [n,setN]=useState(2)\nreturn <Stack><Slider label="Quantity" min={1} max={10} step={1} value={n} onChange={setN}/><Metric label="Cost" value={n*5}/><Button onClick={()=>setN(1)}>Minimum</Button></Stack>'
const first = 'const [n, setN] = useValue("cups", 2)\nreturn <Stack><Slider label="Cups" min={1} max={10} value={n} onChange={setN}/><Row><Button onClick={() => setN(v => Math.min(10, v + 1))}>Add one</Button><Button onClick={() => setN(1)}>Minimum</Button></Row></Stack>'
const last = 'const [n] = useValue("cups", 2)\nreturn <Metric label="Total" value={25*n} unit="CNY" />'
const start = (sample: string, width = 740) => open("./RichAnswersFixture.tsx", {
  width, height: 864, platform: "macos", network: {}, storage: { sample },
})

test("the built-in JSX guide is data-only and arithmetic is bounded", () => {
  const lesson = nativeJsx([calc])!
  expect(lesson.initial[0].children[1].value).toBe(10)
  expect(lesson.dispatch("1")?.[0].children[1].value).toBe(5)
  expect(lesson.dispatch("0", 50)).toBe(undefined)
  expect(lesson.dispatch("0", 7)?.[0].children[1].value).toBe(35)
  expect(answerDocument(wrap(calc), true)?.regions.size).toBe(1)
})

test("the documented shared example uses a native slider and local buttons without sending", async () => {
  const app = await start(wrap(first) + "\n\n**Result**\n\n" + wrap(last), 390)
  await app.waitFor("text:50 CNY")
  await app.press("id:sample-region-0-1-0-button")
  await app.waitFor("text:75 CNY")
  await app.press("id:sample-region-0-1-1-button")
  await app.waitFor("text:25 CNY")
  expect(app.requests().length).toBe(0)
})

test("v4 slider and selected series drive ordered values", async () => {
  const app = await start(layout([
    { type: "slider", id: "n", label: "Seats", min: 1, max: 4, value: 2 },
    { type: "bars", id: "price", label: "Tier", points: [["First", 7], ["Second", 10]] },
    { type: "value", label: "Total", expr: ["*", "n", "price"], unit: "USD" },
  ]))
  await app.waitFor("text:14 USD")
  await app.press("id:sample-region-0-1-choice-1")
  await app.waitFor("text:20 USD")
  expect(app.requests().length).toBe(0)
})

test("source toggle preserves live state, while a new session or Root discards it", async () => {
  const app = await start(wrap(calc))
  const click = "id:sample-region-0-2-button", source = "id:sample-region-0-source"
  await app.waitFor(click)
  await app.press(click)
  await app.waitFor("text:5")
  await app.press("id:poll")
  await app.press(source)
  await app.waitFor("text:lotus-jsx")
  expect(app.shows("text:5")).toBe(true)
  await app.press(source)
  await app.press("id:switch")
  await app.waitFor("text:10")
  await app.press(click)
  await app.waitFor("text:5")
  await app.press("id:birth")
  await app.waitFor("text:10")
})

test("live text and non-assistant markdown stay code even with a complete program", async () => {
  const app = await start(wrap(calc))
  const button = "id:sample-region-0-2-button"
  await app.waitFor(button)
  await app.press("id:live")
  await app.waitFor("text:lotus-jsx")
  expect(app.count(button)).toBe(0)
  await app.press("id:assistant")
  await app.press("id:live")
  expect(app.count(button)).toBe(0)
  await app.press("id:assistant")
  await app.waitFor(button)
})

test("links, diagrams, image consent and native controls share one markdown document", async () => {
  const app = await start("[Documentation](https://example.org/docs)\n\n" +
    "![Picture](https://images.example.org/art.png)\n\n" + wrap(calc) + "\n\n" +
    wrap("let ok", "ts") + "\n\n" + wrap("graph TD; A-->B", "mermaid"))
  await app.waitFor("id:load-inline-image")
  await app.waitFor("id:sample-region-2-2-button")
  expect(app.shows("text:ts")).toBe(true)
  expect(app.shows("text:mermaid")).toBe(true)
  await app.press("text:Documentation", { position: { x: 22, y: 10 } })
  await app.waitFor("id:link-external")
  await app.press("id:link-cancel")
  expect(app.requests().length).toBe(0)
})

test("tasks use only explicitly refreshed inspector data and disappear on loss of permissions", async () => {
  const app = await start(wrap(JSON.stringify({ version: 2, source: "session.tasks",
    blocks: [{ type: "progress" }, { type: "tasks" }] }), "lotus-ui"))
  await app.waitFor("id:sample-region-0-tasks")
  expect(app.shows("text:Reads 0")).toBe(true)
  await app.press("id:sample-region-0-tasks")
  await app.waitFor("text:User review")
  await app.press("id:sample-region-0-1-status-completed")
  expect(app.shows("text:User review")).toBe(false)
  expect(app.shows("text:Local setup")).toBe(true)
  await app.press("id:owner")
  await app.waitUntil(() => !app.shows("text:Local setup"))
  expect(app.count("id:sample-region-0-tasks")).toBe(0)
  expect(app.shows("text:Reads 1")).toBe(true)
})

test("model forms stay local and validate bound edits before calculating", async () => {
  const app = await start(layout([
    { type: "form", source: "answer.data", title: "Quote", fields: [
      { type: "text", label: "Comment", required: true },
      { type: "number", label: "Cost", required: true, min: 1, max: 5 }],
      field: "Cost", id: "rate", value: 2 },
    { type: "value", label: "Bill", expr: ["*", "rate", 3], unit: "USD" },
  ]))
  await app.waitFor("text:6 USD")
  await app.type("id:sample-region-0-0-field-0", "Private")
  await app.clear("id:sample-region-0-0-field-1")
  await app.type("id:sample-region-0-0-field-1", "4")
  await app.waitFor("text:12 USD")
  await app.press("id:sample-region-0-0-review")
  await app.waitFor("id:sample-region-0-0-summary")
  expect(app.texts().some(line => line.includes("Private") && line.includes("Cost"))).toBe(true)
  await app.type("id:sample-region-0-0-field-1", "100")
  expect(app.shows("text:12 USD")).toBe(false)
  expect(app.count("id:sample-region-0-0-summary")).toBe(0)
  expect(app.requests().length).toBe(0)
})

test("a narrow table keeps the original row index across sorting and clears hidden choices on search", async () => {
  const app = await start(layout([
    { type: "table", source: "answer.data", title: "Regions", columns: ["City", "Spend"],
      rows: Array.from({ length: 9 }, (_, i) => ["Area " + i, 10 - i]), id: "choice", field: "Spend" },
    { type: "value", label: "Price", expr: "choice", unit: "USD" },
  ]), 385)
  await app.waitFor("text:10 USD")
  await app.press("id:sample-region-0-0-next")
  await app.press("id:sample-region-0-0-choose-8")
  await app.waitFor("text:2 USD")
  await app.press("id:sample-region-0-0-sort-1")
  await app.press("id:sample-region-0-0-choose-7")
  await app.waitFor("text:3 USD")
  await app.type("id:sample-region-0-0-search", "Area 0")
  expect(app.count("id:sample-region-0-0-choose-7")).toBe(0)
  expect(app.count("id:sample-region-0-0-choose-0")).toBe(1)
  expect(app.shows("text:3 USD")).toBe(false)
  await app.press("id:sample-region-0-0-choose-0")
  await app.waitFor("text:10 USD")
  // Distinct press locations keep AppKit from coalescing them into a double-click.
  await app.press("id:sample-region-0-0-choose-0", { position: { x: 12, y: 12 } })
  await app.waitUntil(() => !app.shows("text:10 USD"))
})

test("static comparison rows can be reviewed locally and cleared without touching a draft", async () => {
  const app = await start(layout([{ type: "comparison", source: "answer.data", title: "Coverage",
    columns: ["Place", "Count"], rows: [["South", 12], ["North", 8]] }], 3))
  const table = "id:sample-region-0-0"
  await app.waitFor(table + "-choose-1")
  await app.press(table + "-choose-1")
  await app.waitFor(table + "-selection")
  expect(app.texts().some(line => line.includes("North") && line.includes("Count"))).toBe(true)
  await app.press(table + "-choose-1", { position: { x: 12, y: 12 } })
  await app.waitUntil(() => !app.shows(table + "-selection"))
  expect(app.requests().length).toBe(0)
})

test("native chart views preserve point values and names", async () => {
  const app = await start(layout(["line", "bar", "pie"].map(kind => ({
    type: "chart", source: "answer.data", title: "Recent " + kind, kind, points: [["A", 3], ["B", 5]],
  })), 3))
  await app.waitFor("id:sample-region-0-2-plot")
  expect(app.count("text:A   3")).toBe(3)
  expect(app.requests().length).toBe(0)
})

test("step buttons and a native AppKit drag update the same slider", async () => {
  const app = await open("./RichAnswersFixture.tsx", { platform: "linux", width: 390, height: 760,
    network: {}, storage: { sample: wrap(calc) } })
  const slider = "id:sample-region-0-0-slider"
  await app.waitFor(slider)
  const bounds = app.layout(slider)!
  expect(bounds.width > 100 && bounds.height > 0).toBe(true)
  await app.press(slider + "-up")
  await app.waitFor("text:Quantity   3")
  expect(app.shows("text:15")).toBe(true)
  // The layout-only engine has no platform slider gesture recognizer.
  if (app.shows("id:preview-macos")) await app.drag(slider, { x: -Math.floor(bounds.width / 2) })
  else {
    await app.press(slider + "-down")
    await app.press(slider + "-down")
  }
  await app.waitFor("text:Quantity   1")
  expect(app.enabled(slider + "-down")).toBe(false)
  expect(app.shows("text:5")).toBe(true)
  expect(app.requests().length).toBe(0)
})

test("tabs and checkboxes use typed local slots with no event object", async () => {
  const app = await start(wrap('const [city,choose]=useState("Seattle"); const [ok,tick]=useState(false);\n' +
    'return (<Stack><Tabs label="City" value={city} options={["Seattle","Tokyo"]} onChange={choose}/>' +
    '<Metric label="Destination" value={city}/><Checkbox label="Enable" checked={ok} onChange={tick}/></Stack>);'))
  await app.waitFor("id:sample-region-0-0-option-1")
  await app.press("id:sample-region-0-0-option-1")
  expect(app.count("text:Tokyo")).toBe(2)
  await app.press("id:sample-region-0-2-check")
  expect(app.count("text:Tokyo")).toBe(2)
  expect(app.requests().length).toBe(0)
})

test("an unsupported JSX region remains code alongside a read-only model patch", async () => {
  const app = await start(wrap('return fetch("https://example.invalid")') + "\n\n" +
    layout([{ type: "diff", source: "answer.patch", patch: "@@ -1 +1 @@\n-old\n+new" }], 3))
  await app.waitFor("id:sample-region-0-unavailable")
  expect(app.shows("text:lotus-jsx")).toBe(true)
  expect(app.count("id:sample-region-0-source")).toBe(0)
  await app.waitFor("id:sample-region-1-0-wrap")
  await app.press("id:sample-region-1-0-wrap")
  await app.press("id:sample-region-1-source")
  await app.waitFor("text:lotus-ui")
  expect(app.requests().length).toBe(0)
})

for (const [locale, label] of [
  ["zh-CN", "查看源数据"], ["en-US", "View source"], ["zh-TW", "檢視原始碼"],
  ["ja-JP", "ソースを表示"], ["fr-FR", "Voir la source"], ["hi-IN", "स्रोत देखें"],
]) {
  test("the source toggle fits a narrow " + locale + " card", async () => {
    const app = await open("./RichAnswersFixture.tsx", {
      width: 390, height: 720, platform: "macos", network: {},
      storage: { sample: wrap(calc), "lotus.preferences.v1": JSON.stringify({ locale }) },
    })
    await app.waitFor("text:" + label)
    const source = "id:sample-region-0-source"
    const box = app.layout(source)!
    expect(box.x >= 0 && box.width > 0 && box.x + box.width <= 390).toBe(true)
    await app.press(source)
    await app.waitFor("text:lotus-jsx")
    expect(app.requests().length).toBe(0)
  })
}
