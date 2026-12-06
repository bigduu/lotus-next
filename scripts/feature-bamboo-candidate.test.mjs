import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { featureCandidateRun, verifyCandidateEvidence } from "./feature-bamboo-candidate.mjs"
import { featureReleaseNpmTag } from "./release-source.mjs"

const feature = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "bigduu/lotus-next",
  GITHUB_EVENT_NAME: "pull_request",
  GITHUB_BASE_REF: "dev",
  GITHUB_REF: "refs/pull/887/merge",
  BAMBOO_E2E_REVISION: "a".repeat(40),
  GITHUB_SHA: "b".repeat(40),
  GITHUB_RUN_ID: "300",
  GITHUB_RUN_ATTEMPT: "2",
}

describe("the paired Bamboo executable", () => {
  it.each([
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_BASE_REF: "main" },
    { BAMBOO_E2E_REVISION: "dev" },
    { LOTUS_NEXT_RELEASE_SOURCE_RECEIPT: "/tmp/frozen-release.json" },
  ])("rejects an environment outside the pinned feature input", changes => {
    expect(() => featureCandidateRun({ ...feature, ...changes })).toThrow()
  })

  it("accepts only the artifact from the expected snapshot, run, producer and source", () => {
    const expected = featureCandidateRun(feature)
    const tree = "c".repeat(40)
    const binary = Buffer.alloc(64)
    Buffer.from("7f454c460201", "hex").copy(binary)
    binary.writeUInt16LE(62, 18)
    const receipt = {
      schemaVersion: 1, ...expected, producerAttempt: 1,
      sourceTree: tree, bytes: binary.length, sha256: createHash("sha256").update(binary).digest("hex"),
    }
    expect(() => verifyCandidateEvidence(receipt, expected, tree, binary, 1)).not.toThrow()
    expect(() => verifyCandidateEvidence(receipt, expected, tree, binary, 2)).toThrow()
    expect(() => verifyCandidateEvidence(receipt, expected, tree, binary, 3)).toThrow()
    for (const field of ["sourceRevision", "lotusSnapshot", "runId", "sourceTree", "sha256"]) {
      expect(() => verifyCandidateEvidence({ ...receipt, [field]: "wrong" }, expected, tree, binary, 1)).toThrow()
    }
    binary[63] = 1
    expect(() => verifyCandidateEvidence(receipt, expected, tree, binary, 1)).toThrow()
  })

  it("uses a versioned npm tag for a paired source and the usual tag for published inputs", () => {
    expect(featureReleaseNpmTag("2026.12.4", "a".repeat(40))).toBe("chat-cutover-2026-12-4")
    expect(featureReleaseNpmTag("2026.12.4")).toBe("latest")
  })
})
