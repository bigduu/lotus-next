import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gzip } from "pako"

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const defaultDistDirectory = path.resolve(scriptDirectory, "../dist")

export const BUNDLE_BASELINE = Object.freeze({
  javascriptRawBytes: 1_949_302,
  javascriptGzipBytes: 567_482,
})

// 2026-10-06: the requested Tiptap 3.31.4 composer adds real startup cost.
// Pre-feature (f74b778 production sources): JS 1,492,239 raw / 453,266 gzip;
// CSS 105,782 raw / 17,719 gzip. With the minimal official editor and subpath
// imports: JS 1,869,605 / 574,609; CSS 106,544 / 17,822. The compressed JS
// increase is 121,343 bytes (~118.5 KiB), not an optimization win.
// Composition after accepted model/effort picker #254 (main03c67a2): clean
// JS 1,493,924 / 453,670; CSS 108,088 / 18,290. Initial composed editor build:
// JS 1,871,317 / 575,029; CSS 108,850 / 18,394. Editor delta remains
// +121,359 gzip JS bytes (~118.5 KiB), +762 raw / +104 gzip CSS bytes.
// The composed CSS fits #254's existing 109,000 / 18,500 ceilings, so this
// integration does not expand those accepted CSS limits.
// The original 6% raw / 5% gzip reduction targets predate this feature. Keep
// that historical baseline above and every absolute/relative/ownership check;
// explicitly permit at most 4% gzip growth against it with narrow absolute
// ceilings. No optional renderer/Settings ownership boundary is relaxed.
export const BUNDLE_BUDGET = Object.freeze({
  javascriptRawBytes: 1_900_000,
  // 2026-10-31: the sidebar worktree-state badge (#503) adds a per-row checkout
  // indicator, plus the backend capability gate it needs (a frontend released
  // ahead of its backend must not probe an endpoint that would answer 404).
  // Measured startup gzip moves 589,414 -> 590,123 (+709, 0.120%), and the
  // ceiling rises only by the minimum 200 bytes that clears it. The
  // increment was already minimised in the change itself: its three states share
  // one element tree, its copy reuses existing utility classes, and no new
  // runtime dependency was added. Making the badge lazily loaded was measured and
  // reverted — it cost startup bytes rather than saving them.
  // 2026-10-31: the live-retry Stop recovery (#500) adds the banner Refresh
  // control and the recovered exact-Stop path. Measured startup gzip moves
  // 590,088 -> 590,417 (+329, 0.056%) and the ceiling rises only by the
  // minimum 300 bytes that clears it. The increment was minimised first:
  // the notice reuses existing Button/ui classes and i18n plumbing, and the
  // recovery path adds no new dependency or string table.
  // The CSS ceilings below are untouched: the badge only reuses classes the
  // composed build already emits.
  // 2026-10-31 (#510): sidebar session ordering adds the device-local order model
  // (explicit drag position plus the last user submission), the row-drop target
  // resolution, and one new i18n hint. Against dev 464c1ab the production build
  // moves 590,444 -> 591,585 gzip (+1,141, 0.193%) and raw 1,879,746 -> 1,883,177.
  // The increment was minimised before raising anything: unused exports are gone,
  // rank comparison no longer allocates a helper, and new startup copy was
  // reworded so the CSS scanner stops emitting an unused `.grow` utility (that
  // wording alone had added 18 startup CSS bytes). The order must stay readable
  // during the first sidebar render, so it is not moved behind a lazy boundary.
  // The same source measured 591,585 locally and 591,481-591,500 in the hosted
  // Node 24 build, so the ceiling keeps a margin over the larger reading.
  // 2026-10-31 (#512): the sidebar failed-run marker adds a durable red state to
  // session rows (root and Supervisor) so a finished run that ended in error is
  // visible outside its own conversation. Composed on #510 above, the production
  // build moves raw 1,883,167 -> 1,884,009 and gzip 591,569 -> 591,770 (+201,
  // 0.034%), and the ceiling rises only by the minimum 200 bytes that clears it.
  // The increment was minimised first: both rows reuse the one AlertCircle glyph
  // the startup closure already ships (AlertTriangle was measured and cost 191
  // extra bytes on its own), and the marker shares the existing fixed-width status
  // slot rather than adding a second element. The CSS ceilings below are untouched:
  // the marker only reuses classes the composed build already emits.
  // 2026-10-31 (#516): the sidebar running indicator must also cover background
  // shells, which outlive the main execution, so the launch parser and the
  // cached per-transcript scan join the first sidebar render (the sheet is a
  // session-independent activity signal — deferring it would drop the dot).
  // Composed on #512 above, the production build moves gzip 591,770 -> 592,116
  // (+346, 0.059%), and the measured reduction moves to -4.34%. The increment
  // was minimised first: the detection loop is no
  // longer duplicated between the cached and uncached paths, the id-collection
  // helper is internal, and only two functions stay exported for production
  // callers. The ceiling rises only by the minimum that clears it.
  // 2026-11-01 (#494): binding supervisor-managed history and clear
  // confirmation to the session identity adds the binding record in the chat
  // session state, the identity-bound refresh and clear-readback paths, two
  // i18n notices, and the stale-binding alert in the chat pane. Against dev
  // 66e7dea the production build moves 592,149 -> 593,786 gzip (+1,670,
  // 0.282%), and the measured reduction moves to -4.64%. The increment was
  // minimised first: the binding record reuses the existing session refresh
  // flow, the readback evidence reuses the existing history fetch (one extra
  // request field), and the alerts reuse existing alert styling without new
  // dependencies. The binding must be live during the first managed-session
  // render, so it is not moved behind a lazy boundary. The ceiling rises to
  // the next round 594,000 that clears the hosted reading, and the
  // gzip-reduction floor follows by the same smallest 0.1% step.
  // 2026-11-01 (#518): the finished-turn loop collapse folds each completed
  // turn's middle behind one expandable divider (elapsed time + tool count),
  // so the transcript's reading flow shows only conclusions. The turn folding
  // lives in the always-mounted MessageList closure. Composed on #494 the
  // production build moves 593,786 -> 594,714 gzip (+928). The increment was
  // minimised first: the divider reuses the already-shipped DisclosurePanel,
  // ChevronRight and duration formatter, its row uses only utility classes
  // the composed CSS already emits (the initial hover/mono styling was
  // measured and reverted for 261 CSS bytes), and no new dependency or lazy
  // boundary is introduced. The ceiling rises to the next round 595,000 that
  // clears the composed reading, and the floor follows by the same smallest
  // 0.1% step.
  javascriptGzipBytes: 595_000,
  minimumRawReduction: 0.02,
  // 2026-10-31 (#516): the added background-shell scan moves the measured gzip
  // reduction to -4.31%; the floor follows by the same smallest 0.1% step.
  // 2026-11-01 (#494): the bound managed-history increment above moves the
  // measured gzip reduction to -4.64%; the floor follows by the same smallest
  // 0.1% step.
  // 2026-11-01 (#518): the turn-collapse divider composed on #494 moves the
  // measured gzip reduction to -4.80%; the floor follows by the same smallest
  // 0.1% step.
  // The 2026.11.1 stamped build exposed rounding at this boundary.
  // The original floor permits up to 594,721 gzip bytes.
  minimumGzipReduction: -0.048,
  // Preserve #254's accepted CSS ceilings, verified by the composed build above.
  cssRawBytes: 109_000,
  cssGzipBytes: 18_500,
})

// #270 measures the extra static imports for code highlighting after startup and plain Markdown.
// The two fixed themes and selected grammar are loaded separately.
export const CODE_HIGHLIGHTING_BUDGET = Object.freeze({ rawBytes: 200_000, gzipBytes: 64_000 })

const optionalFeatureEntries = Object.freeze([
  { label: "ProjectWorkBoard", source: "src/solid/project-work/ProjectWorkBoard.tsx" },
  { label: "ReviewPane", source: "src/solid/workbench/ReviewPane.tsx" },
  { label: "ProjectManagerModal", source: "src/solid/shell/ProjectManagerModal.tsx" },
  { label: "BackgroundCommandDetails", source: "src/solid/chat/status/BackgroundCommandDetails.tsx" },
  { label: "ImagePrivacy", source: "src/solid/chat/ImagePrivacy.tsx" },
  { label: "ImagePreviewDialog", source: "src/solid/shell/ImagePreviewDialog.tsx" },
  { label: "WorkspacePicker", source: "src/solid/shell/WorkspacePicker.tsx" },
  { label: "NewChatWorktreeControl", source: "src/solid/workspace/NewChatWorktreeControl.tsx" },
  { label: "ScheduleRuns", source: "src/solid/schedules/ScheduleRuns.tsx" },
  { label: "SessionContentSearch", source: "src/solid/shell/SessionContentSearch.tsx" },
  { label: "QuickTaskEntry", source: "src/solid/chat/QuickTaskEntry.tsx" },
  { label: "ChatTicketWork", source: "src/solid/workbench/work/ChatTicketWork.tsx" },
  { label: "SupervisorOverview", source: "src/solid/workbench/work/SupervisorOverview.tsx" },
  { label: "BrowserPane", source: "src/solid/workbench/browser/BrowserPane.tsx" },
  { label: "ComposerEditor", source: "src/solid/composer/ComposerEditor.tsx" },
  { label: "Settings", source: "src/solid/settings/SettingsPage.tsx" },
  { label: "AssistantMarkdown", source: "src/solid/markdown/AssistantMarkdown.tsx" },
  { label: "highlightCode", source: "src/solid/markdown/highlight/highlightCode.ts" },
  { label: "renderMermaid", source: "src/solid/markdown/renderMermaid.ts" },
  { label: "renderPdf", source: "src/solid/chat/export/renderPdf.ts" },
  { label: "HomeDashboard", source: "src/solid/chat/home/HomeDashboard.tsx" },
  { label: "SidebarProjectDrag", source: "src/solid/shell/project-drag/SidebarProjectDrag.tsx" },
])
const immediateBootstrapNames = new Set(["Root", "SolidApp"])
const reactPackagePattern = /^(?:(?:@[^/]+\/)?(?:react(?:-.*)?|.+-react)|streamdown|@streamdown\/[^/]+)$/
const solidMarkdownCore = ["unified", "remark-parse", "rehype-sanitize"]
const deferredMarkdownPackages = /^(?:@shikijs\/[^/]+|shiki|mermaid|jspdf|html2canvas)$/

const forbiddenStartupModulePaths = Object.freeze([
  "src/services/chat/sessionContentSearch.ts",
  "src/solid/shell/SessionContentSearch.tsx",
  "src/solid/shell/SessionContentSearch.tsx?message-search-retry",
  "src/solid/ui/searchable-picker.tsx",
  "src/solid/ui/command.tsx",
  "src/solid/workspace/NewChatWorktreeControl.tsx?worktree-retry",
  "src/solid/chat/QuickTaskEntry.tsx?quick-task-retry",
  "src/solid/workbench/browser/createBrowserSession.ts",
  "src/services/browser/BrowserService.ts",
  "src/services/tickets/projectBoard.ts",
  "src/services/tickets/client.ts",
  "src/services/tickets/availability.ts",
  "src/services/tickets/state.ts",
  "src/services/tickets/workTimeline.ts",
  "src/solid/workbench/work/createTicketWork.ts",
  "src/solid/workbench/work/conversationTicket.ts",
  "src/solid/workbench/work/ChatTicketWork.tsx",
  "src/solid/workbench/work/TicketWorkAvailability.tsx",
  "src/components/app/ProjectWorkBoard.tsx",
  "src/components/app/BrowserPane.tsx",
  "src/components/chat/ComposerEditor.tsx",
  "src/components/chat/Settings.tsx",
  "src/components/chat/StreamdownMarkdown.tsx",
  "src/components/chat/StreamdownMermaid.tsx",
  "src/components/chat/streamdownConfig.ts",
  "src/components/chat/Markdown.tsx",
  "src/components/chat/CodeBlock.tsx",
  "src/components/chat/MermaidChart.tsx",
  "src/lib/export/renderPdf.tsx",
  "src/lib/taskTemplates.ts",
  "src/shared/i18n/generated/frAutoOverrides.ts",
  "src/shared/i18n/generated/hiAutoOverrides.ts",
])

const forbiddenStartupModulePrefixes = Object.freeze([
  "src/components/app/project-work/",
  "src/components/chat/settings/",
  "src/lib/export/",
  "src/lib/mermaid/",
  "src/services/metrics/",
  "src/services/plugin/",
])

const forbiddenStartupPackages = Object.freeze([
  "@babel/runtime",
  "@radix-ui/react-label",
  "@radix-ui/react-switch",
  "canvg",
  "core-js",
  "fast-png",
  "fflate",
  "html2canvas",
  "iobuffer",
  "jspdf",
  "pako",
  "performance-now",
  "raf",
  "rgbcolor",
  "stackblur-canvas",
  "svg-pathdata",
])

const requiredSettingsOwnedModules = Object.freeze([
  "src/solid/settings/SettingsPage.tsx",
  "src/solid/settings/metrics/SettingsMetrics.tsx",
  "src/solid/settings/plugins/SettingsPlugins.tsx",
  "src/services/metrics/MetricsService.ts",
  "src/services/plugin/PluginService.ts",
])

const requiredSettingsOwnedPackages = ["@kobalte/core"]

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))

const assetFile = (distDirectory, relativeFile) => {
  const root = path.resolve(distDirectory)
  const resolved = path.resolve(root, relativeFile)
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Bundle manifest asset escapes dist/: ${relativeFile}`)
  }
  return resolved
}

const deterministicSizes = (file) => {
  const contents = readFileSync(file)
  return {
    rawBytes: contents.byteLength,
    gzipBytes: gzip(contents, {
      level: 6,
      header: { time: 0, os: 255 },
    }).byteLength,
  }
}

const sumSizes = (sizes) =>
  sizes.reduce(
    (total, current) => ({
      rawBytes: total.rawBytes + current.rawBytes,
      gzipBytes: total.gzipBytes + current.gzipBytes,
    }),
    { rawBytes: 0, gzipBytes: 0 },
  )

const htmlAssetsWithExtension = (html, extension) => {
  const pattern = new RegExp(
    String.raw`(?:src|href)=["']([^"'?#]+\.${extension})(?:[?#][^"']*)?["']`,
    "g",
  )
  return [...html.matchAll(pattern)].map((match) => match[1].replace(/^\.\//, ""))
}

const findManifestKeyByAsset = (manifest, rawAsset) => {
  const asset = rawAsset.replace(/^\/+/, "")
  const matches = Object.entries(manifest)
    .filter(([, entry]) => asset === entry.file || asset.endsWith(`/${entry.file}`))
    .map(([key]) => key)
  if (matches.length !== 1) {
    throw new Error(
      `Expected one manifest entry for HTML asset ${rawAsset}; received ${matches.length}.`,
    )
  }
  return matches[0]
}

const findFeatureKey = (manifest, descriptor) => {
  const matches = Object.entries(manifest)
    .filter(([, entry]) =>
      descriptor.source ? entry.src === descriptor.source : entry.name === descriptor.name,
    )
    .map(([key]) => key)
  if (matches.length !== 1) {
    throw new Error(
      `Expected one ${descriptor.label} feature entry; received ${matches.length}.`,
    )
  }
  return matches[0]
}

const collectStaticClosure = (manifest, initialKeys) => {
  const closure = new Set()
  const pending = [...initialKeys]

  while (pending.length > 0) {
    const key = pending.pop()
    if (!key || closure.has(key)) continue
    const entry = manifest[key]
    if (!entry) throw new Error(`Manifest import ${key} is missing.`)
    if (!entry.file?.endsWith(".js")) {
      throw new Error(`Startup manifest entry ${key} is not JavaScript.`)
    }
    closure.add(key)
    for (const imported of entry.imports ?? []) pending.push(imported)
  }

  return closure
}

export function analyzeBundleBudget(distDirectory = defaultDistDirectory) {
  const manifestPath = path.join(distDirectory, "asset-manifest.json")
  const manifest = readJson(manifestPath)
  const ownershipPath = path.join(distDirectory, "bundle-ownership.json")
  const ownership = readJson(ownershipPath)
  if (ownership.version !== 2 || typeof ownership.chunks !== "object" || !ownership.chunks) {
    throw new Error("Bundle ownership manifest must use the exact version-2 chunks schema.")
  }
  const readChunkOwnership = (file) => {
    const entry = ownership.chunks[file]
    if (
      typeof entry !== "object" ||
      !entry ||
      !Array.isArray(entry.modules) ||
      entry.modules.some((module) => typeof module !== "string") ||
      !Array.isArray(entry.packages) ||
      entry.packages.some((packageName) => typeof packageName !== "string")
    ) {
      throw new Error(`Bundle ownership is missing exact module/package lists for ${file}.`)
    }
    return entry
  }
  const html = readFileSync(path.join(distDirectory, "index.html"), "utf8")
  const entryKeys = Object.entries(manifest)
    .filter(([, entry]) => entry.isEntry === true)
    .map(([key]) => key)
  if (entryKeys.length !== 1) {
    throw new Error(`Expected one HTML entry manifest record; received ${entryKeys.length}.`)
  }

  const [entryKey] = entryKeys
  const entry = manifest[entryKey]
  if (entry.src !== "index.html") {
    throw new Error(`Expected index.html entry; received ${String(entry.src)}.`)
  }
  if (!readChunkOwnership(entry.file).modules.includes("src/solid/entry.tsx")) {
    throw new Error("The production artifact must load the Solid composition root.")
  }

  const htmlJavaScriptKeys = htmlAssetsWithExtension(html, "js").map((asset) =>
    findManifestKeyByAsset(manifest, asset),
  )
  const immediateDynamicKeys = entry.dynamicImports ?? []
  const closure = collectStaticClosure(manifest, [
    entryKey,
    ...htmlJavaScriptKeys,
    ...immediateDynamicKeys,
  ])
  const closureFiles = [...closure].map((key) => manifest[key].file)
  const javascript = sumSizes(
    closureFiles.map((file) => deterministicSizes(assetFile(distDirectory, file))),
  )

  const cssFiles = new Set(htmlAssetsWithExtension(html, "css").map((asset) => {
    const normalized = asset.replace(/^\/+/, "")
    const knownFiles = Object.values(manifest).flatMap((manifestEntry) => [
      manifestEntry.file,
      ...(manifestEntry.css ?? []),
    ])
    const matches = knownFiles.filter(
      (file) => normalized === file || normalized.endsWith(`/${file}`),
    )
    if (matches.length !== 1) {
      throw new Error(`Expected one manifest CSS asset for ${asset}; received ${matches.length}.`)
    }
    return matches[0]
  }))
  for (const key of closure) {
    for (const file of manifest[key].css ?? []) cssFiles.add(file)
  }
  const css = sumSizes(
    [...cssFiles].map((file) => deterministicSizes(assetFile(distDirectory, file))),
  )

  const immediateDynamicNames = immediateDynamicKeys.map((key) => manifest[key]?.name)
  const optionalFeatures = optionalFeatureEntries.map((descriptor) => {
    const key = findFeatureKey(manifest, descriptor)
    return {
      ...descriptor,
      key,
      file: manifest[key].file,
      isDynamicEntry: manifest[key].isDynamicEntry === true,
      inStartupClosure: closure.has(key),
      additionalImports: (manifest[key].imports ?? []).filter(imported => !closure.has(imported)),
    }
  })
  const settings = optionalFeatures.find((feature) => feature.label === "Settings")
  if (!settings) throw new Error("Settings feature ownership is missing.")
  const startupOwnership = closureFiles.map(readChunkOwnership)
  const startupModules = [...new Set(startupOwnership.flatMap(({ modules }) => modules))].sort()
  const startupPackages = [...new Set(startupOwnership.flatMap(({ packages }) => packages))].sort()
  const settingsRoots = [settings.key, ...(manifest[settings.key].dynamicImports ?? [])]
  const settingsClosure = collectStaticClosure(manifest, settingsRoots)
  const settingsOwnership = [...settingsClosure]
    .map((key) => manifest[key].file)
    .map(readChunkOwnership)
  const settingsOwnedModules = [
    ...new Set(settingsOwnership.flatMap(({ modules }) => modules)),
  ].sort()
  const settingsOwnedPackages = [
    ...new Set(settingsOwnership.flatMap(({ packages }) => packages)),
  ].sort()
  const forbiddenStartupModules = startupModules.filter(
    (module) =>
      forbiddenStartupModulePaths.includes(module) ||
      forbiddenStartupModulePrefixes.some((prefix) => module.startsWith(prefix)) ||
      optionalFeatureEntries.some((entry) => entry.source === module) ||
      ["src/solid/settings/", "src/solid/chat/export/"].some((prefix) => module.startsWith(prefix)),
  )
  const leakedStartupPackages = startupPackages.filter((packageName) =>
    forbiddenStartupPackages.includes(packageName),
  )
  const missingSettingsOwnedModules = requiredSettingsOwnedModules.filter(
    (module) => !settingsOwnedModules.includes(module),
  )
  const missingSettingsOwnedPackages = requiredSettingsOwnedPackages.filter(
    (packageName) => !settingsOwnedPackages.includes(packageName),
  )
  const assistantMarkdown = optionalFeatures.find((feature) => feature.label === "AssistantMarkdown")
  const highlightCode = optionalFeatures.find((feature) => feature.label === "highlightCode")
  if (!assistantMarkdown || !highlightCode) throw new Error("Markdown feature ownership is incomplete.")
  const assistantMarkdownFiles = [...collectStaticClosure(manifest, [assistantMarkdown.key])]
    .map((key) => manifest[key].file)
  const assistantMarkdownPackages = [...new Set(assistantMarkdownFiles.flatMap((file) =>
    readChunkOwnership(file).packages,
  ))].sort()
  const alreadyLoadedFiles = new Set([...closureFiles, ...assistantMarkdownFiles])
  const highlightingFiles = new Set([...collectStaticClosure(manifest, [highlightCode.key])]
    .map((key) => manifest[key].file)
    .filter((file) => !alreadyLoadedFiles.has(file)))
  const codeHighlighting = sumSizes([...highlightingFiles].map((file) =>
    deterministicSizes(assetFile(distDirectory, file)),
  ))
  const rootKey = Object.entries(manifest).find(([, manifestEntry]) =>
    manifestEntry.src === "src/solid/shell/SolidApp.tsx"
  )?.[0]

  return {
    entryKey,
    manifestPath,
    ownershipPath,
    closureKeys: [...closure].sort(),
    closureFiles: [...closureFiles].sort(),
    cssFiles: [...cssFiles].sort(),
    immediateDynamicNames,
    reactPackages: [...new Set(Object.keys(ownership.chunks).flatMap((file) =>
      readChunkOwnership(file).packages.filter((pkg) => reactPackagePattern.test(pkg))))].sort(),
    rootKey,
    settingsIsOwnedByRoot:
      Boolean(rootKey && settings) && (manifest[rootKey].dynamicImports ?? []).includes(settings.key),
    startupModules,
    startupPackages,
    settingsOwnedModules: [...settingsOwnedModules].sort(),
    settingsOwnedPackages,
    forbiddenStartupModules,
    missingMarkdownCore: solidMarkdownCore.filter((pkg) => !assistantMarkdownPackages.includes(pkg)),
    leakedMarkdownPackages: assistantMarkdownPackages.filter((pkg) => deferredMarkdownPackages.test(pkg)),
    leakedStartupPackages,
    missingSettingsOwnedModules,
    missingSettingsOwnedPackages,
    optionalFeatures,
    javascript,
    css,
    codeHighlighting,
  }
}

const percent = (value) => `${(value * 100).toFixed(2)}%`
const maximumBytesAtReduction = (baselineBytes, minimumReduction) =>
  Math.floor(baselineBytes * (1 - minimumReduction))

export function findBundleBudgetViolations(report) {
  const violations = []
  const immediateNames = new Set(report.immediateDynamicNames)
  if (
    immediateNames.size !== immediateBootstrapNames.size ||
    [...immediateBootstrapNames].some((name) => !immediateNames.has(name))
  ) {
    violations.push(
      `HTML entry immediate dynamic owners must be exactly ${[...immediateBootstrapNames].join(" and ")}; received ${[
        ...immediateNames,
      ].sort().join(", ")}.`,
    )
  }
  if (report.reactPackages?.length) {
    violations.push(`Solid artifact contains React packages: ${report.reactPackages.join(", ")}.`)
  }
  if (report.missingMarkdownCore?.length) {
    violations.push(`Assistant Markdown first-render closure is incomplete: ${report.missingMarkdownCore.join(", ")}.`)
  }
  if (report.leakedMarkdownPackages?.length) {
    violations.push(`Heavy plugins leaked into the plain assistant Markdown closure: ${report.leakedMarkdownPackages.join(", ")}.`)
  }
  if (!report.settingsIsOwnedByRoot) {
    violations.push("Root must own Settings through one direct dynamic feature entry.")
  }
  if (report.forbiddenStartupModules.length > 0) {
    violations.push(
      `Settings/metrics/plugins/renderer/PDF application modules leaked into startup: ${report.forbiddenStartupModules.join(", ")}.`,
    )
  }
  if (report.leakedStartupPackages.length > 0) {
    violations.push(
      `Settings/PDF packages leaked into startup: ${report.leakedStartupPackages.join(", ")}.`,
    )
  }
  if (report.missingSettingsOwnedModules.length > 0) {
    violations.push(
      `Settings feature ownership is incomplete: ${report.missingSettingsOwnedModules.join(", ")}.`,
    )
  }
  if (report.missingSettingsOwnedPackages.length > 0) {
    violations.push(
      `Settings package ownership is incomplete: ${report.missingSettingsOwnedPackages.join(", ")}.`,
    )
  }

  for (const feature of report.optionalFeatures) {
    if (!feature.isDynamicEntry && feature.source) {
      violations.push(`${feature.label} must remain a dynamic feature entry.`)
    }
    // Changing the entry URL cannot retry a failed static dependency.
    if ((feature.label === "ChatTicketWork" || feature.label === "ScheduleRuns") && feature.additionalImports.length) {
      violations.push(`${feature.label} retry depends on unloaded chunks: ${feature.additionalImports.join(", ")}.`)
    }
    if (feature.inStartupClosure) {
      violations.push(`${feature.label} leaked into the ordinary-chat startup closure.`)
    }
  }

  const rawReductionLimit = maximumBytesAtReduction(
    BUNDLE_BASELINE.javascriptRawBytes, BUNDLE_BUDGET.minimumRawReduction,
  )
  const gzipReductionLimit = maximumBytesAtReduction(
    BUNDLE_BASELINE.javascriptGzipBytes, BUNDLE_BUDGET.minimumGzipReduction,
  )

  if (report.javascript.rawBytes > BUNDLE_BUDGET.javascriptRawBytes) {
    violations.push(
      `Startup JavaScript raw size ${report.javascript.rawBytes} exceeds ${BUNDLE_BUDGET.javascriptRawBytes}.`,
    )
  }
  if (report.javascript.gzipBytes > BUNDLE_BUDGET.javascriptGzipBytes) {
    violations.push(
      `Startup JavaScript gzip size ${report.javascript.gzipBytes} exceeds ${BUNDLE_BUDGET.javascriptGzipBytes}.`,
    )
  }
  if (report.javascript.rawBytes > rawReductionLimit) {
    violations.push(
      `Startup JavaScript raw size ${report.javascript.rawBytes} bytes exceeds the ${rawReductionLimit} byte limit for a minimum reduction of ${percent(BUNDLE_BUDGET.minimumRawReduction)} from ${BUNDLE_BASELINE.javascriptRawBytes} bytes.`,
    )
  }
  if (report.javascript.gzipBytes > gzipReductionLimit) {
    violations.push(
      `Startup JavaScript gzip size ${report.javascript.gzipBytes} bytes exceeds the ${gzipReductionLimit} byte limit for a minimum reduction of ${percent(BUNDLE_BUDGET.minimumGzipReduction)} from ${BUNDLE_BASELINE.javascriptGzipBytes} bytes.`,
    )
  }
  if (report.css.rawBytes > BUNDLE_BUDGET.cssRawBytes) {
    violations.push(`Startup CSS raw size ${report.css.rawBytes} exceeds ${BUNDLE_BUDGET.cssRawBytes}.`)
  }
  if (report.css.gzipBytes > BUNDLE_BUDGET.cssGzipBytes) {
    violations.push(
      `Startup CSS gzip size ${report.css.gzipBytes} exceeds ${BUNDLE_BUDGET.cssGzipBytes}.`,
    )
  }
  if (report.codeHighlighting.rawBytes > CODE_HIGHLIGHTING_BUDGET.rawBytes) {
    violations.push(
      `Code highlighting static JavaScript raw size ${report.codeHighlighting.rawBytes} exceeds ${CODE_HIGHLIGHTING_BUDGET.rawBytes}.`,
    )
  }
  if (report.codeHighlighting.gzipBytes > CODE_HIGHLIGHTING_BUDGET.gzipBytes) {
    violations.push(
      `Code highlighting static JavaScript gzip size ${report.codeHighlighting.gzipBytes} exceeds ${CODE_HIGHLIGHTING_BUDGET.gzipBytes}.`,
    )
  }

  return violations
}

export function formatBundleBudgetReport(report) {
  const rawReduction =
    (BUNDLE_BASELINE.javascriptRawBytes - report.javascript.rawBytes) /
    BUNDLE_BASELINE.javascriptRawBytes
  const gzipReduction =
    (BUNDLE_BASELINE.javascriptGzipBytes - report.javascript.gzipBytes) /
    BUNDLE_BASELINE.javascriptGzipBytes
  const settings = report.optionalFeatures.find((feature) => feature.label === "Settings")
  return [
    `Ordinary-chat startup JS: ${report.javascript.rawBytes} raw / ${report.javascript.gzipBytes} gzip (${percent(rawReduction)} raw, ${percent(gzipReduction)} gzip reduction vs historical pre-editor baseline).`,
    `Initial CSS: ${report.css.rawBytes} raw / ${report.css.gzipBytes} gzip.`,
    `Additional static code highlighting JS: ${report.codeHighlighting.rawBytes} raw / ${report.codeHighlighting.gzipBytes} gzip.`,
    `Settings feature: ${settings?.file ?? "missing"}; startup closure: ${report.closureFiles.join(", ")}.`,
  ].join("\n")
}
