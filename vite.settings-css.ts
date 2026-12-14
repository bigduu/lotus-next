import { readFileSync } from "node:fs"
import path from "node:path"
import { compile, optimize } from "@tailwindcss/node"
import { Scanner } from "@tailwindcss/oxide"
import postcss from "postcss"
import { normalizePath, type Plugin } from "vite"

// Settings is loaded as a page. The background Magpie handoff can also mount in chat.
export function settingsOnly(files: string[], base: string) {
  const directory = normalizePath(path.join(base, "settings")) + "/"
  const settings = new Set<string>()
  const shared = new Set<string>()
  const scanner = new Scanner({})
  for (const file of files) {
    const name = normalizePath(file)
    const owner = name.startsWith(directory) && !name.startsWith(directory + "Magpie") ? settings : shared
    const extension = path.extname(file).slice(1)
    for (const { candidate } of scanner.getCandidatesWithPositions({ content: readFileSync(file, "utf8"), extension })) {
      owner.add(candidate)
    }
  }
  for (const candidate of shared) settings.delete(candidate)
  return settings
}

export function splitUtilities(css: string, exclusive: Set<string>) {
  const sheet = postcss.parse(css)
  const deferred = postcss.atRule({ name: "layer", params: "utilities" })
  // Before minification each utility owns one class rule, including its nested variants.
  // Keep theme variables, keyframes, property registrations and shared utilities in place.
  sheet.walkAtRules("layer", layer => {
    if (layer.params !== "utilities") return
    layer.each(rule => {
      if (rule.type !== "rule" || !rule.selector.startsWith(".")) return
      const candidate = rule.selector.slice(1).replace(/\\([^a-f0-9])/gi, "$1")
      if (exclusive.has(candidate)) deferred.append(rule)
    })
  })
  return { initial: sheet.toString(), settings: deferred.toString() }
}

// Compile the application's utility layer once and let Vite hash both existing
// CSS imports. Development keeps Tailwind's normal incremental scanner and HMR.
export function settingsCss(): Plugin {
  let initial: string
  let settings: string
  let output: ReturnType<typeof splitUtilities>
  return {
    name: "lotus-settings-css",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      initial = normalizePath(path.resolve(config.root, "src/solid/styles.css"))
      settings = normalizePath(path.resolve(config.root, "src/shared/theme/settings.css"))
    },
    async buildStart() {
      const base = path.dirname(initial)
      const compiler = await compile(readFileSync(initial, "utf8"), {
        base, shouldRewriteUrls: true, onDependency: file => this.addWatchFile(file),
      })
      const sources = new Scanner({ sources: compiler.sources })
      const css = compiler.build(sources.scan())
      for (const file of sources.files) this.addWatchFile(file)
      output = splitUtilities(css, settingsOnly(sources.files, base))
    },
    transform(code, id) {
      if (id === initial) return optimize(output.initial, { file: id, minify: true }).code
      if (id === settings) return code + "\n" + optimize(output.settings, { file: id, minify: true }).code
    },
  }
}
