import { evaluate, readExpression, validId } from "../../src/solid/markdown/library/v4/expression"
import { decode, type View } from "../../src/solid/markdown/library/v5/model"
import { maxLength, maxRegions, type Value } from "../../src/solid/markdown/library/v5/types"

// Recognize a small declarative language, not JavaScript. Only these host-defined
// operations can ever run. No member lookup, imports, globals, dynamic tags or eval.
type State = Map<string, Value>
type Compute = (state: State) => unknown
type Action = { key: string; write?: Compute }
const containers = ["Stack", "Row", "Grid", "Box"]
const captions = ["Heading", "Text", "Badge", "Button"]
const reserved = new Set(["Math", "useState", "useValue", "true", "false", "null", "return", "const"])
const clean = (s: string) => !/[\p{Cc}\p{Bidi_Control}]/u.test(s)
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)

export function nativeRange(min: unknown, max: unknown, step: unknown) {
  return finite(min) && finite(max) && finite(step) && min < max && step >= 1e-9 && step <= max - min &&
    Math.max(Math.abs(min), Math.abs(max)) <= 1e12 && min + step > min && max - step < max &&
    (max - min) / step <= 100000
}

function requireValue(ok: unknown): asserts ok {
  if (!ok) throw Error("Unsupported Lotus expression")
}

function region(source: string, index: number, initial: State, actions: Map<string, Action>): Compute {
  requireValue(source.length <= maxLength)
  let pos = 0, remaining = 48
  const keys = new Map<string, string>(), setters = new Map<string, string>()
  function skip() { while (/\s/.test(source[pos] ?? "")) pos++ }
  function take(token: string) {
    skip()
    if (!source.startsWith(token, pos)) return false
    pos += token.length
    return true
  }
  function need(token: string) { requireValue(take(token)) }
  function match(pattern: RegExp) {
    skip()
    pattern.lastIndex = pos
    const word = pattern.exec(source)?.[0]
    requireValue(word)
    pos += word.length
    return word
  }
  function name() {
    const id = match(/[A-Za-z][A-Za-z0-9_]*/y)
    requireValue(validId(id) && !reserved.has(id))
    return id
  }
  function quoted() {
    const raw = match(/"[^"\\]*"|'[^'\\]*'/y)
    requireValue(raw.length <= 258 && clean(raw))
    return raw.slice(1, -1)
  }
  function literal(): Value {
    skip()
    if (source[pos] === '"' || source[pos] === "'") return quoted()
    if (take("true")) return true
    if (take("false")) return false
    const n = Number(match(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y))
    requireValue(finite(n))
    return n
  }
  function array(depth = 0): unknown[] {
    requireValue(depth < 2)
    need("[")
    const result: unknown[] = []
    do {
      skip()
      requireValue(result.length < 100)
      result.push(source[pos] === "[" ? array(depth + 1) : literal())
    } while (take(","))
    need("]")
    return result
  }

  while (take("const")) {
    need("[")
    const id = name(), setter = take(",") ? name() : undefined
    requireValue(keys.size < 16 && !keys.has(id) && !setters.has(id))
    if (setter) requireValue(id !== setter && !setters.has(setter) && !keys.has(setter))
    need("]"); need("=")
    const shared = take("useValue")
    if (!shared) need("useState")
    need("(")
    const key = shared ? quoted() : index + ":" + id
    if (shared) { requireValue(validId(key)); need(",") }
    const value = literal()
    need(")")
    const end = pos
    requireValue(take(";") || /[\r\n]/.test(source.slice(end, pos)))
    requireValue(!initial.has(key) || initial.get(key) === value)
    initial.set(key, value)
    keys.set(id, key)
    if (setter) setters.set(setter, key)
  }

  // Parse only arithmetic into the same bounded expression tree as lotus-ui v4.
  // No string is evaluated as source. Updaters can only refer to their own slot
  // and declared numeric inputs in this region.
  function formula(alias?: string, key?: string): Compute {
    const bindings = new Map(keys)
    if (alias && key) bindings.set(alias, key)
    function expression(depth: number, precedence = 0): unknown {
      requireValue(depth < 10)
      skip()
      let left: unknown
      if (take("(")) {
        left = expression(depth + 1)
        need(")")
      } else if (take("Math.")) {
        const op = match(/min|max|round|ceil|floor|abs/y)
        need("(")
        const args = [expression(depth + 1)]
        if (take(",")) args.push(expression(depth + 1))
        need(")")
        left = [op, ...args]
      } else if (/[A-Za-z]/.test(source[pos] ?? "")) {
        left = name()
      } else {
        left = literal()
        // A quoted name is just text. The Web expression model reserves
        // strings for identifiers, so only pass actual identifiers to it.
        requireValue(finite(left))
      }
      for (;;) {
        skip()
        const op = source[pos]
        const power = op === "*" || op === "/" || op === "%" ? 2 : op === "+" || op === "-" ? 1 : 0
        if (power <= precedence) return left
        pos++
        left = [op, left, expression(depth + 1, power)]
      }
    }
    const raw = expression(0)
    if (typeof raw === "string" && bindings.has(raw)) return state => state.get(bindings.get(raw)!)
    const expr = readExpression(raw, new Set(bindings.keys()))
    requireValue(expr !== null)
    return state => evaluate(expr, id => {
      const value = state.get(bindings.get(id)!)
      return finite(value) ? value : NaN
    })
  }

  function button(): Action {
    need("("); need(")"); need("=>")
    const key = setters.get(name())
    requireValue(key)
    need("(")
    const start = pos
    skip()
    let alias: string | undefined
    if (/[A-Za-z]/.test(source[pos] ?? "") && !source.startsWith("Math.", pos)) {
      const candidate = name()
      if (take("=>")) alias = candidate
      else pos = start
    }
    const write = formula(alias, key)
    need(")")
    requireValue(finite(initial.get(key)) && finite(write(initial)))
    return { key, write }
  }

  function component(depth: number): Compute {
    requireValue(--remaining >= 0 && depth < 8)
    need("<")
    const fragment = take(">")
    const type = fragment ? "Stack" : name()
    const properties = new Map<string, Compute>()
    let change: string | undefined, input: string | undefined
    while (!fragment && !take(">") && !take("/>")) {
      const prop = name()
      requireValue(!properties.has(prop) && properties.size < 10 && prop !== "key")
      need("=")
      let compute: Compute
      if (take("{")) {
        skip()
        if (prop === "onChange" || prop === "onClick") {
          const action = prop === "onClick" ? button() : { key: setters.get(name()) }
          requireValue(action.key)
          if (prop === "onChange") change = action.key
          const id = String(actions.size)
          actions.set(id, action as Action)
          compute = () => id
        } else if (prop === "value" && type === "Metric") compute = formula()
        else if (prop === "value" || prop === "checked") {
          const key = keys.get(name())
          requireValue(key)
          input = key
          compute = state => state.get(key)
        } else {
          const value = source[pos] === "[" ? array() : literal()
          compute = () => value
        }
        need("}")
      } else {
        requireValue(prop !== "onClick" && prop !== "onChange")
        const value = quoted()
        compute = () => value
      }
      properties.set(prop, compute)
    }
    requireValue(change === input)
    const children: Compute[] = []
    const leaf = source[pos - 2] === "/"
    if (!leaf) {
      if (containers.includes(type)) {
        for (;;) {
          skip()
          if (source.startsWith("</", pos)) break
          children.push(component(depth + 1))
        }
      } else {
        requireValue(captions.includes(type))
        const label = match(/[^<>{}]+/y).trim()
        requireValue(label && label.length <= 1024 && clean(label))
        children.push(() => label)
      }
      need("</")
      if (!fragment) requireValue(name() === type)
      need(">")
    }
    requireValue(containers.includes(type) ? children.length > 0
      : captions.includes(type) ? children.length > 0 || (type === "Button" && properties.has("label"))
      : ["Slider", "Checkbox", "Metric", "Tabs", "Chart", "Table"].includes(type))
    return state => {
      const p: Record<string, unknown> = {}
      properties.forEach((read, key) => { p[key] = read(state) })
      if (["Slider", "Checkbox", "Tabs", "Metric"].includes(type)) requireValue(typeof p.label === "string" && p.label.trim())
      if (type === "Tabs") requireValue(Array.isArray(p.options) && new Set(p.options.map(String)).size === p.options.length &&
        p.options.every(option => typeof option === typeof p.value && String(option).trim()))
      if (type === "Button") {
        requireValue(p.disabled === undefined || typeof p.disabled === "boolean")
        requireValue(children.length ? p.label === undefined : typeof p.label === "string" && p.label.trim())
      }
      if (type === "Slider") {
        const { min = 0, max = 100, step = 1 } = p
        requireValue(nativeRange(min, max, step))
      }
      return { type, p, c: children.map(child => child(state)) }
    }
  }
  need("return")
  const afterReturn = pos
  skip()
  requireValue(!/[\r\n\u2028\u2029]/.test(source.slice(afterReturn, pos)))
  const parens = take("(")
  const tree = component(0)
  if (parens) need(")")
  take(";")
  skip()
  requireValue(pos === source.length)
  return tree
}

export function nativeJsx(sources: string[]) {
  try {
    requireValue(sources.length && sources.length <= maxRegions)
    let state: State = new Map()
    const actions = new Map<string, Action>()
    const render = sources.map((source, index) => region(source, index, state, actions))
    const draw = (next: State): View[] =>
      decode(JSON.stringify({ state: "", trees: render.map(read => read(next)) }), sources.length).trees
    const initial = draw(state)
    function dispatch(id: string, input?: Value) {
      const action = actions.get(id)
      if (!action) return
      const value = action.write ? action.write(state) : input
      if (typeof value !== typeof state.get(action.key) || !(typeof value === "string" || typeof value === "boolean" || finite(value))) return
      const next = new Map(state).set(action.key, value)
      // Validate the entire group before publishing any update.
      try {
        const trees = draw(next)
        state = next
        return trees
      } catch { return }
    }
    return { initial, dispatch }
  } catch { return }
}
