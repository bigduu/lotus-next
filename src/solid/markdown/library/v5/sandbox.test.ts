import { expect, it } from "vitest"
import { jsxGuide } from "@shared/utils/interactiveAnswers"
import { evaluate } from "./sandbox"
import { decode } from "./model"
import { collect } from "./group"
import { parseAssistantMarkdown } from "../../markdownTree"
import type { Change } from "./types"

async function run(sources: string[], state = "[]", change?: Change) {
  return decode(await evaluate({ sources, state, change }), sources.length)
}

it("executes the actual guide and replays only local events in new heaps", async () => {
  const sources = [jsxGuide.split("```lotus-jsx\n")[1].split("\n```")[0]]
  const a = await run(sources)
  expect(a.trees[0].children[1].value).toBe(10)
  const b = await run(sources, a.state, { id: a.trees[0].children[0].id!, value: 6 })
  expect(b.trees[0].children[1].value).toBe(30)
  const minimum = await run(sources, b.state, { id: b.trees[0].children[2].id! })
  expect(minimum.trees[0].children[1].value).toBe(5)
})

it("supports functions, fragments, shared state and separate hook slots", async () => {
  const sources = [
    'const [n,set]=useValue("n",4);const [x]=useState(2);return <><Button onClick={()=>set(p=>p+x)}>Add</Button></>',
    'function Cost({n}){return <Metric value={n*3}/>}; const [n]=useValue("n",0);const [x]=useState(5);return <Cost n={n+x}/>',
  ]
  const a = await run(sources)
  const b = await run(sources, a.state, { id: a.trees[0].children[0].id! })
  expect([a.trees[1].value,b.trees[1].value]).toEqual([27,33])
})

it("does not provide browser, process, Bamboo or persistent globals", async () => {
  const names = ["document","window","fetch","XMLHttpRequest","postMessage","importScripts","localStorage","process","Bamboo","std","__TAURI__","previous"]
  await run(['globalThis.previous=1;return <Text>first</Text>'])
  const { trees } = await run(['return <Text>{[' + names.map(n => "typeof " + n).join(",") + '].join(",")}</Text>'])
  expect(trees[0].children[0].content).toBe(names.map(()=>"undefined").join(","))
})

it.each([
  'return <iframe/>', 'return <Button onClick={()=>0} source="session.approval">Allow</Button>',
  'return <svg><foreignObject/></svg>', 'return <svg><path fill="url(https://example.org)" /></svg>',
  'return <svg><text onClick={()=>0}>Test</text></svg>', 'return <Text style={{position:"fixed"}}/>',
  'return <Stack>{Array(321).fill("x")}</Stack>', 'return <Metric value={"a".repeat(66000)}/>',
  'return <Stack>', 'while(true){}', 'return fetch("/")', 'return <Task action="retry"/>',
])("fails closed on %s", async source => {
  await expect(run([source])).rejects.toThrow()
})

it("uses validated native chart/table data and rejects forged view kinds", async () => {
  const { trees } = await run(['return <Chart title="Test" kind="line" points={[["A",1],["B",2]]}/>',
    'return <Table title="Items" columns={["Name","Cost"]} rows={[["A",1],["B",2]]}/>'])
  expect(trees.map(t=>t.data?.type)).toEqual(["chart","table"])
  expect(() => decode('{"trees":[{"type":"approval","p":{},"c":[]}],"state":"[]"}',1)).toThrow()
})

it("only admits original complete top-level fences and resets when their source or scope changes", () => {
  const first = "```lotus-jsx\nreturn <Text>1</Text>\n```"
  const group = (s: string, prev?: ReturnType<typeof collect>, id = "a") =>
    collect(parseAssistantMarkdown(s,true).children,s,id,"session",true,prev)
  for (const raw of [first.slice(0,-1), first.replace("lotus-jsx","jsx"), first.replace("jsx","jsx demo"),
    first.split("\n").map(l=>"> "+l).join("\n"), first.replace("lotus-jsx","lotus-ui")]) expect(group(raw)).toBeUndefined()
  const a = group(first)
  expect(a?.sources).toEqual(["return <Text>1</Text>"])
  expect(group(first+"\n\nmore",a)).toBe(a)
  expect(group(first+"\n\n"+first,a)?.identity).toBe(a?.identity)
  expect(group(first.replace("1","2"),a)?.identity).not.toBe(a?.identity)
  expect(group(first,a,"b")?.identity).not.toBe(a?.identity)
})

it("routes queued input past an inserted reset button and ignores a removed control", async () => {
  const sources = ['const [n,set]=useState(0); return <Stack>{n>0 && <Button onClick={()=>set(0)}>Reset</Button>}<Slider label="Amount" value={n} onChange={set}/></Stack>']
  const first = await run(sources)
  const id = first.trees[0].children[0].id!
  const inserted = await run(sources, first.state, { id, value: 1 })
  const queued = await run(sources, inserted.state, { id, value: 2 })
  expect(queued.trees[0].children[1].value).toBe(2)
  const reset = queued.trees[0].children[0].id!
  const removed = await run(sources, queued.state, { id: reset })
  const stale = await run(sources, removed.state, { id: reset })
  expect(stale.trees[0].children[0].value).toBe(0)
})

it("keeps hooks and component bindings local to the JSX function", async () => {
  const result = await run(['return <Text>{[typeof globalThis.Stack,typeof globalThis.useState,typeof globalThis.h].join(",")}</Text>'])
  expect(result.trees[0].children[0].content).toBe("undefined,undefined,undefined")
})
