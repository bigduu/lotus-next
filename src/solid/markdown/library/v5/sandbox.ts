import variant from "@jitl/quickjs-asmjs-mjs-release-sync"
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core"
import { transform } from "sucrase"
import runtime from "./guest.js?raw"
import { maxLength, maxOutput, maxRegions, type Job } from "./types"

// Bind intrinsic names lexically inside each guest function. Never install
// components or hook functions on the global object.
const components = ["Stack", "Row", "Grid", "Box", "Heading", "Text", "Badge", "Metric",
  "Button", "Slider", "Tabs", "Checkbox", "Table", "Chart"]
const bindings = components.map(name => name + "=" + JSON.stringify(name)).join(",")

let modulePromise: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined

// Bamboo serves workers under script-src 'self'. Use QuickJS's precompiled JS
// build so neither unsafe-eval nor wasm-unsafe-eval is needed. Reuse only the
// engine module, never a guest heap, globals or handles.
export async function evaluate({ sources, state, change }: Job): Promise<string> {
  if (!sources.length || sources.length > maxRegions || state.length > maxOutput ||
    sources.some(source => !source.trim() || source.length > maxLength)) throw Error("size")
  const views = sources.map(source => {
    const { code } = transform(source, {
      transforms: ["jsx"], jsxPragma: "h", jsxFragmentPragma: "Fragment", production: true,
    })
    return 'function(h,useState,useValue){const Fragment="Stack",' + bindings + ";\n" + code + "\n}"
  })
  const input = JSON.stringify(JSON.stringify({ state, change }))
  const program = runtime.replace(/__INPUT__|__VIEWS__/g, token => token === "__INPUT__" ? input : views.join(","))
  const engine = await (modulePromise ??= newQuickJSWASMModuleFromVariant(variant))
  const vm = engine.newContext()
  try {
    vm.runtime.setMemoryLimit(12 * 1024 * 1024)
    vm.runtime.setMaxStackSize(384 * 1024)
    // Include a small instruction allowance so a descheduled worker can still
    // finish a simple view. The outer watchdog covers the entire job.
    const deadline = performance.now() + 80
    let polls = 0
    vm.runtime.setInterruptHandler(() => ++polls > 4 && (polls > 128 || performance.now() >= deadline))
    const result = vm.evalCode(program, "lotus.js", { type: "global" })
    if (result.error) {
      result.error.dispose()
      throw Error("guest")
    }
    try {
      if (vm.typeof(result.value) !== "string") throw Error("result")
      const output = vm.getString(result.value)
      if (output.length > maxOutput) throw Error("size")
      return output
    } finally {
      result.value.dispose()
    }
  } finally {
    vm.dispose()
  }
}
