import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import {
  ARTIFACT_MANIFEST_FILE,
  BOOTSTRAP_REQUIREMENTS_FILE,
  RELEASE_NOTES_FILE,
  LOTUS_NEXT_PACKAGE_NAME,
  verifyArtifactManifest,
  verifyBootstrapRequirements,
} from "./artifact-manifest.mjs"
import {
  analyzeBundleBudget,
  findBundleBudgetViolations,
  formatBundleBudgetReport,
} from "./bundle-budget.mjs"
import { findUnexpectedPackagePaths } from "./package-policy.mjs"
import { readPackManifest } from "./pack-manifest.mjs"

const packageDocument = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
)
const expectedDirtyInput = process.env.LOTUS_NEXT_EXPECTED_SOURCE_DIRTY
if (
  expectedDirtyInput !== undefined &&
  expectedDirtyInput !== "true" &&
  expectedDirtyInput !== "false"
) {
  process.stderr.write("LOTUS_NEXT_EXPECTED_SOURCE_DIRTY must be exactly true or false.\n")
  process.exit(1)
}
const args = process.argv.slice(2)
if (args.length !== 0 && (args.length !== 2 || args[0] !== "--pack-json")) {
  throw new Error("Usage: node scripts/verify-package.mjs [--pack-json <path>]")
}
const manifest = readPackManifest(args.length === 2 ? args[1] : undefined)
const paths = (manifest.files ?? []).map((file) => file.path).sort()
const unexpected = findUnexpectedPackagePaths(paths)
const missing = [
  "package.json",
  "dist/index.html",
  "dist/asset-manifest.json",
  "dist/bundle-ownership.json",
  `dist/${ARTIFACT_MANIFEST_FILE}`,
  `dist/${BOOTSTRAP_REQUIREMENTS_FILE}`,
  `dist/${RELEASE_NOTES_FILE}`,
].filter((file) => !paths.includes(file))

if (!paths.some((file) => file.startsWith("dist/assets/"))) {
  missing.push("dist/assets/*")
}

const entryHtml = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8")
const nonPortableEntryReferences = [
  ...entryHtml.matchAll(/\b(?:href|src)=["'](\/(?!\/)[^"']*)["']/g),
].map((match) => match[1])
if (nonPortableEntryReferences.length > 0) {
  process.stderr.write(
    `Packaged entrypoint contains origin-root asset references:\n${nonPortableEntryReferences
      .map((reference) => `  - ${reference}`)
      .join("\n")}\n`,
  )
  process.exit(1)
}
if (!entryHtml.includes('="./assets/')) {
  process.stderr.write("Packaged entrypoint does not reference its entry assets relatively.\n")
  process.exit(1)
}

let bundleReport
try {
  bundleReport = analyzeBundleBudget()
} catch (error) {
  process.stderr.write(
    `Could not verify the production bundle graph: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exit(1)
}
const bundleViolations = findBundleBudgetViolations(bundleReport)
if (bundleViolations.length > 0) {
  process.stderr.write(
    `Production bundle budget failed:\n${bundleViolations
      .map((violation) => `  - ${violation}`)
      .join("\n")}\n`,
  )
  process.exit(1)
}

for (const { file } of bundleReport.optionalFeatures) {
  if (!paths.includes(`dist/${file}`)) missing.push(`dist/${file}`)
}
const lazyAssetNames = bundleReport.optionalFeatures.map(({ file }) => file)
const eagerlyPreloaded = lazyAssetNames.filter((name) => entryHtml.includes(name))

if (eagerlyPreloaded.length > 0) {
  process.stderr.write(
    `Lazy feature chunks leaked into the initial HTML:\n${eagerlyPreloaded
      .map((chunkName) => `  - ${chunkName}`)
      .join("\n")}\n`,
  )
  process.exit(1)
}

const assetManifest = JSON.parse(
  readFileSync(new URL("../dist/asset-manifest.json", import.meta.url), "utf8"),
)
const isAssetRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const markdownSource = "src/solid/markdown/AssistantMarkdown.tsx"
const markdownEntry = Object.entries(assetManifest).find(
  ([, record]) => isAssetRecord(record) && record.src === markdownSource && record.isDynamicEntry === true,
)?.[0]

if (!markdownEntry) {
  process.stderr.write(`Production asset manifest has no dynamic entry for ${markdownSource}.\n`)
  process.exit(1)
}

function collectStaticAssetImports(current) {
  const record = assetManifest[current]
  if (!isAssetRecord(record)) {
    throw new Error(`Asset manifest is missing static import target ${current}.`)
  }
  if (record.imports === undefined) return []
  if (!Array.isArray(record.imports) || record.imports.some((value) => typeof value !== "string")) {
    throw new Error(`Asset manifest imports for ${current} are malformed.`)
  }
  for (const imported of record.imports) {
    if (!isAssetRecord(assetManifest[imported])) {
      throw new Error(`Asset manifest entry ${current} imports missing target ${imported}.`)
    }
  }
  return record.imports
}

function findStaticAssetCycle(entry) {
  const complete = new Set()
  const active = new Set()
  const stack = []

  const visit = (current) => {
    if (active.has(current)) {
      return [...stack.slice(stack.indexOf(current)), current]
    }
    if (complete.has(current)) return undefined

    active.add(current)
    stack.push(current)
    for (const imported of collectStaticAssetImports(current)) {
      const cycle = visit(imported)
      if (cycle) return cycle
    }
    stack.pop()
    active.delete(current)
    complete.add(current)
    return undefined
  }

  return visit(entry)
}

const staticImportCycle = findStaticAssetCycle(markdownEntry)
if (staticImportCycle) {
  process.stderr.write(
    `Assistant Markdown first-render closure contains a static import cycle:\n  - ${staticImportCycle.join("\n  - ")}\n`,
  )
  process.exit(1)
}

if (
  manifest.name !== LOTUS_NEXT_PACKAGE_NAME ||
  manifest.version !== packageDocument.version
) {
  process.stderr.write(
    `Unexpected package identity: ${String(manifest.name)}@${String(manifest.version)}.\n`,
  )
  process.exit(1)
}

let artifactManifest
try {
  const distDirectory = fileURLToPath(new URL("../dist/", import.meta.url))
  artifactManifest = verifyArtifactManifest({
    distDirectory,
    expectedPackageName: manifest.name,
    expectedPackageVersion: manifest.version,
    expectedSourceRevision: process.env.LOTUS_NEXT_EXPECTED_SOURCE_REVISION,
    expectedSourceDirty:
      expectedDirtyInput === undefined
        ? undefined
        : expectedDirtyInput === "true",
  })
  verifyBootstrapRequirements({ distDirectory, artifactManifest })
} catch (error) {
  process.stderr.write(
    `Universal artifact verification failed: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exit(1)
}

const packedDistPaths = paths.filter((file) => file.startsWith("dist/")).sort()
const declaredDistPaths = [
  `dist/${ARTIFACT_MANIFEST_FILE}`,
  ...artifactManifest.resources.map((resource) => `dist/${resource.path}`),
].sort()
if (
  packedDistPaths.length !== declaredDistPaths.length ||
  packedDistPaths.some((file, index) => file !== declaredDistPaths[index])
) {
  const omitted = declaredDistPaths.filter((file) => !packedDistPaths.includes(file))
  const undeclared = packedDistPaths.filter((file) => !declaredDistPaths.includes(file))
  process.stderr.write(
    `Packed dist does not match the universal manifest (omitted: ${omitted.join(", ") || "none"}; undeclared: ${undeclared.join(", ") || "none"}).\n`,
  )
  process.exit(1)
}

if (unexpected.length > 0 || missing.length > 0) {
  if (unexpected.length > 0) {
    process.stderr.write(`Unexpected package files:\n${unexpected.map((file) => `  - ${file}`).join("\n")}\n`)
  }
  if (missing.length > 0) {
    process.stderr.write(`Missing package files:\n${missing.map((file) => `  - ${file}`).join("\n")}\n`)
  }
  process.exit(1)
}

process.stdout.write(
  `${formatBundleBudgetReport(bundleReport)}\nVerified ${manifest.name}@${manifest.version}: ${paths.length} files, ${manifest.unpackedSize} unpacked bytes, source ${artifactManifest.sourceRevision}, resources ${artifactManifest.resourcesSha256}.\n`,
)
