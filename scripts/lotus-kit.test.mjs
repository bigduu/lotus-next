import { globSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import ts from "typescript"
import { expect, test } from "vitest"

const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native")

// This check runs in the repository test suite. The apps and Kit use NSH alone.
function imports(directory) {
  const files = globSync(directory + "/**/*.{ts,tsx}", { cwd: native })
  expect(files).toContain(path.join(directory, directory === "lotus-kit" ? "index.ts" : "App.tsx"))
  return files.flatMap((file) => {
    const source = readFileSync(path.join(native, file), "utf8")
    return ts.preProcessFile(source, true, true).importedFiles.map(({ fileName }) => ({
      file,
      specifier: fileName,
      target: fileName.startsWith(".") ? path.join(path.dirname(file), fileName) : fileName,
    }))
  })
}

test("Lotus Kit can be copied into an NSH app without the Lotus source tree", () => {
  const primitives = new Set(["nsh", "nsh/base", "nsh/base/plot"])
  expect(
    imports("lotus-kit").filter(
      ({ target, specifier }) =>
        !primitives.has(specifier) && !(specifier.startsWith(".") && target.startsWith("lotus-kit" + path.sep)),
    ),
  ).toEqual([])
})

test.each(["lotus", "lotus-gallery"])("%s uses the public Kit entry for shared controls", (app) => {
  const dependencies = imports(app)
  expect(dependencies.some(({ target }) => target === "lotus-kit")).toBe(true)
  expect(
    dependencies.filter(({ target }) => target.startsWith("lotus-kit" + path.sep) || /^nsh\/base(?:\/|$)/.test(target)),
  ).toEqual([])
})
