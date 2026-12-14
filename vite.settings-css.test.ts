import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect, it } from "vitest"
import { settingsOnly, splitUtilities } from "./vite.settings-css.ts"

it("keeps shared classes and background provider setup in chat when Settings owns the rest", () => {
  const base = mkdtempSync(path.join(tmpdir(), "lotus-css-"))
  try {
    mkdirSync(path.join(base, "settings"))
    const files = Object.entries({
      "shell.tsx": '<span class="flex text-primary" />',
      "settings/MagpieSetup.tsx": '<input class="pl-3" />',
      "settings/MagpieHandoffNotice.tsx": '<button class="gap-2" />',
      "settings/fixture.tsx": '<div class="flex pl-3 gap-2 md:flex w-9 bg-blue-500/10" />',
    }).map(([name, source]) => {
      const file = path.join(base, name)
      writeFileSync(file, source)
      return file
    })
    const candidates = settingsOnly(files, base)
    expect(candidates).toEqual(new Set(["md:flex", "w-9", "bg-blue-500/10"]))
    writeFileSync(files[0]!, '<span class="flex w-9" />')
    expect(settingsOnly(files, base).has("w-9")).toBe(false)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it("moves whole utility rules once with their layer and nested variants", () => {
  const result = splitUtilities(String.raw`
    @layer theme { :root { --color-a: red } }
    @layer components { .tile { padding: 1rem } }
    @layer utilities {
      .flex { display: flex }
      .md\:flex { @media (width >= 48rem) { display: flex } }
      .bg-a\/10 { background-color: var(--color-a) }
      .shared { color: red }
    }
    @property --value { syntax: "*"; inherits: false }
  `, new Set(["md:flex", "bg-a/10", "tile"]))
  expect(result.initial).toContain(".tile")
  expect(result.initial).toContain(".flex")
  expect(result.initial).toContain("@property")
  expect(result.initial).toContain("--color-a: red")
  expect(result.initial).not.toContain("@media")
  expect(result.initial).not.toContain("background-color")
  expect(result.settings).toContain("@layer utilities")
  expect(result.settings).toContain("@media (width >= 48rem)")
  expect(result.settings).toContain("background-color: var(--color-a)")
  expect(result.settings).not.toContain(".shared")
  expect(result.settings).not.toContain(".flex")
})
