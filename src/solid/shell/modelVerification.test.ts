import { flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { getBackendStorageScope } from "@services/api"
import { createModelVerification } from "./modelVerification"

vi.mock("@services/api", () => ({ getBackendStorageScope: vi.fn() }))

it("only releases the latest first-run attempt in its own shell and backend", () => {
  const backend = vi.mocked(getBackendStorageScope)
  backend.mockReturnValue("host-a")
  const setup = createModelVerification()
  expect(setup.pending()).toBe(false)
  const earlier = setup.begin()
  flush()
  const confirm = setup.begin()
  flush()
  expect(earlier()).toBe(false)
  expect(setup.pending()).toBe(true)
  expect(createModelVerification().pending()).toBe(false)

  backend.mockReturnValue("host-b")
  expect(setup.pending()).toBe(false)
  expect(confirm()).toBe(false)
  backend.mockReturnValue("host-a")
  expect(setup.pending()).toBe(true)
  expect(confirm()).toBe(true)
  flush()
  expect(setup.pending()).toBe(false)
})
