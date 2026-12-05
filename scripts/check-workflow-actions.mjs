import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const pinnedAction = /^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40}$/i
const pinnedImage = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/i

export function findUnpinnedActions(source) {
  const workflow = parse(source, { merge: true })
  const unpinned = []
  const check = (owner, location) => {
    if (!owner || !Object.hasOwn(owner, "uses")) return
    const reference = owner.uses
    if (typeof reference !== "string"
      || !(reference.startsWith("./") || pinnedAction.test(reference) || pinnedImage.test(reference))) {
      unpinned.push({ location: `${location}.uses`, reference })
    }
  }

  for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
    check(job, `jobs.${id}`)
    for (const [index, step] of (job?.steps ?? []).entries()) {
      check(step, `jobs.${id}.steps[${index}]`)
    }
  }
  return unpinned
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = ".github/workflows"
  const files = readdirSync(directory).filter((name) => /\.ya?ml$/i.test(name)).sort()
  for (const name of files) {
    const path = join(directory, name)
    for (const { location, reference } of findUnpinnedActions(readFileSync(path, "utf8"))) {
      console.error(`${path} ${location} must use a full commit SHA or image digest (${JSON.stringify(reference)})`)
      process.exitCode = 1
    }
  }
  if (!process.exitCode) console.log("Workflow actions use immutable external references.")
}
