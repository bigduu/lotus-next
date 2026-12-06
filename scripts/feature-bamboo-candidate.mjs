import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const sha = /^[0-9a-f]{40}$/
const runNumber = /^[1-9][0-9]*$/

export function featureCandidateRun(env) {
  assert.equal(env.GITHUB_ACTIONS, "true")
  assert.equal(env.GITHUB_REPOSITORY, "bigduu/lotus-next")
  assert.equal(env.GITHUB_EVENT_NAME, "pull_request")
  assert.equal(env.GITHUB_BASE_REF, "dev")
  assert.match(env.GITHUB_REF ?? "", /^refs\/pull\/[1-9][0-9]*\/merge$/)
  assert.ok(!env.PUBLICATION_WORKFLOW_SHA && !env.LOTUS_NEXT_RELEASE_SOURCE_RECEIPT
    && !env.LOTUS_NEXT_ACCEPTANCE_SOURCE_DIR, "A feature candidate is only for feature verification")
  assert.match(env.BAMBOO_E2E_REVISION ?? "", sha)
  assert.match(env.GITHUB_SHA ?? "", sha)
  assert.match(env.GITHUB_RUN_ID ?? "", runNumber)
  assert.match(env.GITHUB_RUN_ATTEMPT ?? "", runNumber)
  return { sourceRevision: env.BAMBOO_E2E_REVISION, lotusSnapshot: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID, producerAttempt: Number(env.GITHUB_RUN_ATTEMPT) }
}

function exactCandidateSource(directory, revision) {
  const git = (...args) => execFileSync("git", ["--no-replace-objects", "-C", directory, ...args],
    { encoding: "utf8", timeout: 30_000 }).trim()
  assert.equal(git("rev-parse", "HEAD"), revision, "Wrong Bamboo candidate source")
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Dirty Bamboo candidate source")
  const tree = git("rev-parse", "HEAD^{tree}")
  assert.match(tree, sha)
  return tree
}

function executableIdentity(bytes) {
  assert.equal(bytes.subarray(0, 6).toString("hex"), "7f454c460201")
  assert.equal(bytes.readUInt16LE(18), 62, "Expected a Linux x86-64 Bamboo executable")
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }
}

export function verifyCandidateEvidence(receipt, expected, tree, executable, producerAttempt) {
  assert.ok(Number.isSafeInteger(producerAttempt) && producerAttempt > 0
    && producerAttempt <= expected.producerAttempt, "Invalid Bamboo candidate producer attempt")
  assert.deepEqual(receipt, { schemaVersion: 1, ...expected, producerAttempt,
    sourceTree: tree, ...executableIdentity(executable) }, "Bamboo candidate identity mismatch")
}

export async function readFeatureCandidate(directory, sourceDirectory, env) {
  const expected = featureCandidateRun(env)
  const tree = exactCandidateSource(sourceDirectory, expected.sourceRevision)
  const [executable, json] = await Promise.all([
    readFile(path.join(directory, "bamboo")),
    readFile(path.join(directory, "identity.json"), "utf8"),
  ])
  const identity = JSON.parse(json)
  verifyCandidateEvidence(identity, expected, tree, executable, Number(env.BAMBOO_CANDIDATE_PRODUCER_ATTEMPT))
  assert.equal(identity.sha256, env.BAMBOO_CANDIDATE_SHA256, "Bamboo executable differs from the producer output")
  return { executable, identity }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, sourceDirectory, output] = process.argv.slice(2)
  assert.equal(command, "build")
  const expected = featureCandidateRun(process.env)
  const tree = exactCandidateSource(sourceDirectory, expected.sourceRevision)
  const targetDirectory = path.join(path.dirname(output), "bamboo-candidate-target")
  execFileSync("rustup", ["toolchain", "install", "1.99.1", "--profile", "minimal"], { stdio: "inherit" })
  execFileSync("cargo", ["+1.99.1", "build", "--locked", "--bin", "bamboo"], {
    cwd: sourceDirectory, env: { ...process.env, CARGO_TARGET_DIR: targetDirectory }, stdio: "inherit",
  })
  assert.equal(exactCandidateSource(sourceDirectory, expected.sourceRevision), tree)
  const binary = await readFile(path.join(targetDirectory, "debug", "bamboo"))
  const identity = executableIdentity(binary)
  await mkdir(output)
  await writeFile(path.join(output, "bamboo"), binary, { flag: "wx" })
  await writeFile(path.join(output, "identity.json"), JSON.stringify({
    schemaVersion: 1, ...expected, sourceTree: tree, ...identity,
  }) + "\n", { flag: "wx" })
  await appendFile(process.env.GITHUB_OUTPUT, `sha256=${identity.sha256}\n`)
}
