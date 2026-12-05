import { expect, it } from "vitest"
import { findUnpinnedActions } from "./check-workflow-actions.mjs"

const commit = "a".repeat(40)
const digest = "b".repeat(64)

it("accepts pinned external actions, reusable workflows, images, and local references", () => {
  const workflow = `jobs:
  shared: {uses: "example/release/.github/workflows/shared.yml@${commit}"}
  local-workflow: {uses: ./.github/workflows/local.yml}
  build:
    steps:
      - uses: actions/checkout@${commit} # tagged release
      - uses: ./local-action
      - uses: docker://alpine@sha256:${digest}
      - run: |
          echo 'uses: actions/checkout@main'
`
  expect(findUnpinnedActions(workflow)).toEqual([])
})

it("reports mutable or abbreviated references in job and step syntax", () => {
  const workflow = `jobs:
  shared: {"uses": 'example/release/.github/workflows/shared.yml@main'}
  build:
    steps:
      - {uses: actions/checkout@v7}
      - uses: actions/setup-node@123abcd
      - uses: docker://alpine:latest
`
  expect(findUnpinnedActions(workflow)).toEqual([
    { location: "jobs.shared.uses", reference: "example/release/.github/workflows/shared.yml@main" },
    { location: "jobs.build.steps[0].uses", reference: "actions/checkout@v7" },
    { location: "jobs.build.steps[1].uses", reference: "actions/setup-node@123abcd" },
    { location: "jobs.build.steps[2].uses", reference: "docker://alpine:latest" },
  ])
})
