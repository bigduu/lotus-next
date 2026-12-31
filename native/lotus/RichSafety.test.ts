import { expect, test } from "nsh/test"
import { answerDocument } from "./AnswerDocument"
import { fitsTaskView } from "./AnswerTasks"
import { nativeJsx } from "./NativeJsx"

const jsx = 'return <Metric label="Total" value={7}/>'
const region = "~~~lotus-jsx\n" + jsx + "\n~~~"
const source = (value: unknown) => "~~~lotus-ui\n" + JSON.stringify(value) + "\n~~~"

test("only an unindented top-level exact closed fence can activate a component", () => {
  for (const text of [region, region.replaceAll("~~~", "\x60\x60\x60"), region.replaceAll("\n", "\r\n"),
    region.replace("jsx", "jsx \t") + "~  ", "Heading\n\n" + region + "\nmore"]) {
    expect(answerDocument(text, true)?.jsx?.initial[0].value).toBe(7)
  }
  for (const sample of [
    region.slice(0, -3), region + " text", region + "x", region.replace("~~~lotus", "~~~~lotus"),
    region.replace("~~~lotus", "\x60\x60\x60lotus"), region.replace("~~~lotus", "~~~ lotus"),
    region.replace("lotus-jsx", "jsx"), region.replace("lotus-jsx", "Lotus-jsx"),
    region.replace("lotus-jsx", "lotus-jsx meta"), region.replace("\n~~~", "\n ~~~"),
    " ~~~lotus-jsx\n" + jsx + "\n~~~", region.split("\n").map(line => "    " + line).join("\n"),
    region.split("\n").map(line => "> " + line).join("\n"),
    "- ~~~lotus-jsx\n  " + jsx + "\n  ~~~", "~~~~tsx\n" + region + "\n~~~~",
    "~~~lotus-jsx\n\n~~~", "lotus-native-fence-line-0\n" + region,
  ]) expect(answerDocument(sample, true)).toBe(undefined)
})

test("identical quoted, nested, and valid snippets cannot lend each other eligibility", () => {
  const quote = region.split("\n").map(line => "> " + line).join("\n")
  const text = quote + "\n\n" + region + "\n\n" + region.slice(0, -3)
  const doc = answerDocument(text, false)!
  expect(doc.regions.size).toBe(1)
  expect(doc.regions.get("region-1")).toEqual({ version: 5, index: 0 })
  expect(doc.document.blocks[0].type).toBe("blockquote")
})

test("no script, host event, unknown source, or user-selected callback ID is interpreted", () => {
  const start = "const [n,setN] = useState(2)\n"
  const button = '<Button onClick={() => setN(1)}>Local</Button>'
  for (const sample of [
    'fetch("https://example.test"); ' + jsx,
    'while (true) {} ' + jsx, 'import X from "lib"\n' + jsx, 'return <img src="file:///x"/>',
    'return <svg><text>not a control</text></svg>', 'return <script>x</script>',
    'return <Stack onClick={() => setN(1)}><Text>child</Text></Stack>',
    'return <Metric label="X" value={Math.random()}/>', 'return <Metric label="X" value={n.constructor}/>',
    'return <Metric label="X" value={n = 3}/>', 'return <Metric label="X" value={n ** 30}/>',
    'return <Metric label="X" value={n + "n"}/>', 'return\n<Metric label="X" value={n}/>',
    'const [x] = useState(1) return <Metric label="X" value={x}/>',
    'return <Slider label="n" value={n} onChange={fetch}/>',
    'return <Slider label="n" value={n} min={0} max={1e300} onChange={setN}/>',
    'return <Slider label="n" value={n} step={1e-310} onChange={setN}/>',
    'return <Button onClick={()=>setN(1); send()}>go</Button>',
    'return <Stack>' + button + '<Button onClick="0">bad</Button></Stack>',
    'return <Button onClick={() => setN(4)} label="Hidden">Visible</Button>',
    'return <Text style="position:fixed">bad</Text>', 'return <Text>wrong</Badge>',
    'return <Text>\u202Etxt</Text>', 'return <Metric label="X" label="Y" value={n}/>',
    'return <Metric label="X" value={n/0}/>', jsx + ' send()', jsx + '; alert(1)',
    "const [n] = useState(3)\n" + jsx, 'const [x, setN] = useState(0)\n' + jsx,
    'const [x] = useValue("__proto__", 1)\n' + jsx, 'const [x] = useState(()=>0)\n' + jsx,
    'return <Button onClick={setN}>go</Button>', 'return <Button onClick={()=>setN(1)}>go</Button> + execute()',
  ]) expect(nativeJsx([start + sample])).toBe(undefined)
})

test("subject, source length, component depth and expanded controls have independent bounds", () => {
  expect(answerDocument(Array(5).fill(region).join("\n"), false)).toBe(undefined)
  expect(answerDocument(region + "\n" + "x".repeat(98304), true)).toBe(undefined)
  expect(nativeJsx([jsx + " ".repeat(12000)])).toBe(undefined)
  expect(nativeJsx([jsx, jsx, jsx, jsx, jsx])).toBe(undefined)
  expect(nativeJsx(["return " + "<Stack>".repeat(500) + "</Stack>".repeat(500)])).toBe(undefined)
  expect(nativeJsx(['return <Metric label="Limit" value={' + "(".repeat(2000) + "1" + ")".repeat(2000) + "}/>"])).toBe(undefined)
  expect(nativeJsx(['return <Stack>' + "<Text>row</Text>".repeat(49) + "</Stack>"])).toBe(undefined)
  const chart = { type: "chart", title: "Total", source: "answer.data", kind: "bar", points: [["A", 4]] }
  const charts = (n: number) => source({ version: 3, blocks: Array(n).fill(chart) })
  expect(answerDocument(charts(6), false)?.regions.size).toBe(1)
  expect(answerDocument(charts(5) + "\n" + charts(2), true)).toBe(undefined)
  const table = { type: "table", title: "Grid", source: "answer.data",
    columns: Array.from({ length: 8 }, (_, i) => "Column " + i),
    rows: Array.from({ length: 6 }, () => Array(8).fill(0)) }
  expect(answerDocument(source({ version: 4, blocks: Array(5).fill(table) }), true)).toBe(undefined)
})

test("task lists and expanded prerequisite labels are bounded independently of JSON length", () => {
  const task = { id: "a", description: "Task", status: "pending" as const, depends_on: [] as string[], notes: "" }
  expect(fitsTaskView([task])).toBe(true)
  expect(fitsTaskView(Array(501).fill(task))).toBe(false)
  expect(fitsTaskView([{ ...task, description: "A".repeat(1025) }])).toBe(false)
  expect(fitsTaskView([{ ...task, description: "A".repeat(900) },
    { ...task, id: "b", depends_on: Array(6).fill("a") }])).toBe(false)
  const list = source({ version: 3, blocks: ["tasks", "kanban", "dag"].map(type => ({ type, source: "session.tasks" })) })
  expect(answerDocument(list, true)?.regions.get("region-0")?.version).toBe(3)
  expect(answerDocument(Array(4).fill(list).join("\n"), true)).toBe(undefined)
})

test("invalid JSX rejects its shared group without eliminating independent data-only regions", () => {
  const data = source({ version: 1, title: "Table", columns: ["A", "B"], rows: [[1, 2]], bars: "B" })
  const doc = answerDocument(region + "\n" + data + "\n" + region.replace(jsx, "return window.location"), false)!
  expect(doc.jsx).toBe(undefined)
  expect(doc.regions.get("region-1")?.version).toBe(1)
  for (const node of [
    { type: "preview", source: "answer.html", html: "<div>hello</div>" },
    { type: "diff", source: "turn.fileChanges" }, { type: "approval", source: "session.approval" },
    { type: "gallery", source: "turn.images" }, { type: "terminal", source: "session.commands" },
    { type: "tasks", source: "session.tasks", url: "https://example.test" },
    { type: "heading", text: "X", onClick: "send" },
    { type: "value", label: "Not in scope", expr: "unknown" },
  ]) {
    const blocked = answerDocument(source({ version: 4, blocks: [node] }), true)!
    expect(blocked.regions.get("region-0")).toBe(null)
  }
})

test("useState is region-local, shared keys require one initial value and failed writes are atomic", () => {
  const example = 'const [n,setN] = useState(1)\nreturn <Stack>' +
    '<Slider label="N" value={n} min={1} max={4} onChange={setN}/>' +
    '<Metric label="X" value={Math.ceil(2 + n*3/2)}/>' +
    '<Button onClick={() => setN(v => v + 1)}>Plus</Button></Stack>'
  const read = 'const [x]=useValue("n",1)\nreturn <Metric label="Answer" value={10*x}/>'
  const local = nativeJsx([example, example])!
  expect(local.dispatch("1")?.[0].children[1].value).toBe(5)
  expect(local.dispatch("1")?.[1].children[1].value).toBe(4)
  const share = example.replace("useState(1)", 'useValue("n",1)')
  expect(nativeJsx([share, read.replace(",1", ",2")])).toBe(undefined)
  const shared = nativeJsx([share, read])!
  expect(shared.dispatch("0", "3")).toBe(undefined)
  expect(shared.dispatch("0", 5)).toBe(undefined)
  expect(shared.dispatch("1")?.[1].value).toBe(20)
  expect(shared.dispatch("0", 4)?.[1].value).toBe(40)
  expect(shared.dispatch("1")).toBe(undefined)
  expect(shared.dispatch("0", 1)?.[1].value).toBe(10)
})

test("chart and table JSX literals use the common Web data validation", () => {
  const source = 'return <Box><Chart title="Totals" kind="bar" points={[["A",1],["B",2]]}/>' +
    '<Table title="Notes" columns={["Name","Count"]} rows={[["Blue",2]]}/></Box>'
  expect(nativeJsx([source])?.initial[0].children.map(node => node.data?.type)).toEqual(["chart", "table"])
  expect(nativeJsx([source.replace('["B",2]', '["A",2]')])).toBe(undefined)
  expect(nativeJsx([source.replace('["Blue",2]', '["Blue"]')])).toBe(undefined)
})
