// Guest runtime. This entire file runs inside QuickJS, with no host callbacks.
(() => {
  "use strict"
  const { state: snapshot, change } = JSON.parse(__INPUT__)
  const views = [__VIEWS__]
  const state = new Map(JSON.parse(snapshot))
  // Bind the JSX vocabulary only inside this ephemeral guest context.
  Object.assign(globalThis, { h, useState, useValue, Fragment: "Stack" })
  for (const name of ["Stack", "Row", "Grid", "Box", "Heading", "Text", "Badge", "Metric",
    "Button", "Slider", "Tabs", "Checkbox", "Table", "Chart"]) globalThis[name] = name
  let slot, region, updating = false
  const handlers = new Map()
  const occurrences = new Map()
  function useValue(key, initial) {
    if (typeof key !== "string" || !key.length) throw Error()
    return cell("shared:"+key, initial)
  }
  function useState(initial) { return cell(region+":"+(slot++), initial) }
  function cell(key, initial) {
    if (!state.has(key)) state.set(key, typeof initial === "function" ? initial() : initial)
    return [state.get(key), next => {
      if (!updating) throw Error()
      state.set(key, typeof next === "function" ? next(state.get(key)) : next)
    }]
  }
  function h(type, props, ...children) {
    const p = {...props}
    if (typeof type === "function") return type({...p, children:children.length === 1 ? children[0] : children})
    for (const key of ["onClick","onChange"]) {
      if (typeof p[key] !== "function") continue
      // A previous render may still have events in flight. A new sibling must
      // never steal a queued event just because it now occupies the same slot.
      const identity = JSON.stringify([region, type, key, p.key ?? null,
        p.key == null ? p.label ?? children.join("") : null])
      const index = occurrences.get(identity) ?? 0
      occurrences.set(identity, index + 1)
      const id = identity + ":" + index
      if (!p.disabled) handlers.set(id, p[key])
      p[key] = id
    }
    return {type, p, c:children.flat(Infinity).filter(x=>x!=null && typeof x !== "boolean")}
  }
  function render() {
    handlers.clear()
    occurrences.clear()
    return views.map((view,i) => {
      slot = 0
      region = i
      return view()
    })
  }
  let trees = render()
  if (change && handlers.has(change.id)) {
    updating = true
    handlers.get(change.id)(change.value)
    updating = false
    trees = render()
  }
  return JSON.stringify({state: JSON.stringify([...state]), trees})
})()
