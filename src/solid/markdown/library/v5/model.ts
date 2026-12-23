import { readDataBlock, type DataBlock } from "../data/model"
import { maxOutput, type Value } from "./types"

export type View = {
  type: string
  children: View[]
  content?: string
  tone?: string
  label?: string
  value?: Value
  unit?: string
  cols?: number
  gap?: number
  id?: number
  disabled?: boolean
  min?: number
  max?: number
  step?: number
  options?: (number | string)[]
  data?: DataBlock
  attributes?: Record<string, string>
}

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("Unsupported view")
}

const scalar = (v: unknown): v is string | number => typeof v === "string" || typeof v === "number" && Number.isFinite(v)
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const svgTags = new Set(["g", "circle", "rect", "line", "ellipse", "path", "polyline", "polygon", "text"])
const geometry = new Set("x y cx cy r rx ry x1 x2 y1 y2 width height strokeWidth opacity fontSize".split(" "))

// Safe even if the guest fabricates the entire JSON response. No links, CSS,
// animation elements, custom names, external paint servers or event attributes.
function attributes(props: Record<string, unknown>) {
  const out: Record<string, string> = {}
  for (const [key, v] of Object.entries(props)) {
    if (key === "key") continue
    ensure(scalar(v))
    const value = String(v)
    if (geometry.has(key)) ensure(value.length < 16 && Math.abs(Number(value)) <= 4096)
    else if (key === "fill" || key === "stroke") ensure(/^(?:#[a-f0-9]{3,8}|[a-z]{1,24})$/i.test(value))
    else if (key === "d" || key === "points" || key === "viewBox") {
      ensure(value.length <= 2048 && /^[0-9., +MmLlHhVvCcSsQqTtAaZz-]+$/.test(value))
    } else if (key === "textAnchor") ensure(["start","middle","end"].includes(value))
    else throw Error("Unsupported attribute")
    out[key === "viewBox" ? key : key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase())] = value
  }
  return out
}

export function decode(output: string, count: number): { trees: View[]; state: string } {
  ensure(output.length <= maxOutput)
  const result: unknown = JSON.parse(output)
  ensure(record(result) && typeof result.state === "string" && Array.isArray(result.trees) && result.trees.length === count)
  let remaining = 320
  function read(node: unknown, depth = 0, svg = false): View {
    ensure(--remaining >= 0 && depth < 14)
    if (scalar(node)) return { type: "#", children: [], content: String(node) }
    ensure(record(node))
    const { type, p, c } = node
    ensure(typeof type === "string" && record(p) && Array.isArray(c))
    const children = c.map(child => read(child, depth + 1, svg || type === "svg"))
    if (svg || type === "svg") {
      ensure(!svg || svgTags.has(type))
      return { type, children, attributes: attributes(p) }
    }
    const view: View = { type, children }
    function props(...allowed: string[]) {
      ensure(Object.keys(p as object).every(key => key === "key" || allowed.includes(key)))
    }
    function handler(id: unknown) {
      ensure(typeof id === "number" && Number.isSafeInteger(id) && id >= 0)
      view.id = id
    }
    if (typeof p.label === "string") view.label = p.label
    if (typeof p.unit === "string") view.unit = p.unit
    if (p.tone === "accent" || p.tone === "warm") view.tone = p.tone
    switch (type) {
      case "Heading": case "Badge": case "Text": case "Stack": case "Row": case "Box": case "Grid":
        props("tone", "cols", "gap")
        if (typeof p.gap === "number" && Number.isFinite(p.gap)) view.gap = Math.max(1, Math.min(8, p.gap))
        view.cols = p.cols === 3 || p.cols === 4 ? p.cols : 2
        break
      case "Metric":
        props("label","value","unit")
        ensure(scalar(p.value))
        view.value = p.value
        break
      case "Button":
        props("onClick","disabled","tone","label")
        handler(p.onClick)
        ensure(children.every(child => child.type === "#"))
        view.disabled = p.disabled === true
        break
      case "Slider": {
        props("onChange","label","value","min","max","step","unit")
        handler(p.onChange)
        const { min = 0, max = 100, step = 1, value } = p
        ensure(typeof min === "number" && typeof max === "number" && typeof step === "number" && typeof value === "number" &&
          [min,max,step,value].every(Number.isFinite) && min < max && step > 0 && value >= min && value <= max)
        Object.assign(view, { min, max, step, value })
        break
      }
      case "Tabs":
        props("onChange","label","value","options")
        handler(p.onChange)
        ensure(Array.isArray(p.options) && p.options.length <= 16 && p.options.every(scalar) && scalar(p.value) && p.options.includes(p.value))
        view.options = p.options
        view.value = p.value
        break
      case "Checkbox":
        props("onChange","label","checked")
        handler(p.onChange)
        ensure(typeof p.checked === "boolean")
        view.value = p.checked
        break
      case "Chart": case "Table": {
        props(...(type === "Chart" ? ["title","kind","points"] : ["title","columns","rows"]))
        const data = readDataBlock({ ...p, source: "answer.data", type: type.toLowerCase() })
        ensure(data)
        view.data = data
        break
      }
      default: throw Error("Unsupported component")
    }
    return view
  }
  return { state: result.state, trees: result.trees.map(tree => read(tree)) }
}
