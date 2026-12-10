import { beforeEach, expect, it } from "vitest"

import { workbenchStorageKey } from "@/lib/workbenchState"
import {
  browserAddressDraftScope, discardBrowserAddressDraft, discardBrowserAddressDrafts,
  readBrowserAddressDraft, reconcileBrowserAddressDrafts, writeBrowserAddressDraft,
} from "./browserAddressDrafts"

const workbench = workbenchStorageKey("https://host.test", "session-a")!
const shared = { profile_mode: "shared" as const, storage_shared: true, tabs: [] }
const scope = browserAddressDraftScope(workbench, shared)!

beforeEach(() => sessionStorage.clear())

it("separates host, session, profile, protocol, and browser entry", () => {
  writeBrowserAddressDraft(scope, "entry", "draft.test/new")
  writeBrowserAddressDraft(scope, "tab:tab-a", "https://draft.test/live")
  const clean = browserAddressDraftScope(workbench, { ...shared, profile_mode: "clean", storage_shared: false })!
  const otherHost = browserAddressDraftScope(workbenchStorageKey("https://other.test", "session-a"), shared)
  const otherSession = browserAddressDraftScope(workbenchStorageKey("https://host.test", "session-b"), shared)
  const legacy = browserAddressDraftScope(workbench, {})

  expect(readBrowserAddressDraft(scope, "entry")).toBe("draft.test/new")
  expect(readBrowserAddressDraft(scope, "tab:tab-a")).toBe("https://draft.test/live")
  expect(readBrowserAddressDraft(scope, "tab:tab-b")).toBeUndefined()
  for (const other of [clean, otherHost, otherSession, legacy]) {
    expect(readBrowserAddressDraft(other, "entry")).toBeUndefined()
  }
  expect(browserAddressDraftScope(workbench, { profile_mode: "shared", storage_shared: false })).toBeNull()
  expect(localStorage.getItem(scope.storageKey)).toBeNull()

  reconcileBrowserAddressDrafts(clean, [])
  expect(readBrowserAddressDraft(scope, "entry")).toBeUndefined()
})

it("removes an earlier draft when an edit includes credentials, a query, or a fragment", () => {
  for (const sensitive of [
    "https://fixture-user:fixture-secret@draft.test/",
    "draft.test/path?token=fixture-secret",
    "https://draft.test/#fixture-secret",
  ]) {
    writeBrowserAddressDraft(scope, "entry", "draft.test/new")
    writeBrowserAddressDraft(scope, "entry", sensitive)
    expect(readBrowserAddressDraft(scope, "entry")).toBeUndefined()
    expect(sessionStorage.getItem(scope.storageKey)).toBeNull()
  }
})

it("drops removed tabs and clears only the submitted draft or explicitly discarded entry", () => {
  writeBrowserAddressDraft(scope, "entry", "draft.test/entry")
  writeBrowserAddressDraft(scope, "tab:tab-a", "draft.test/old")
  writeBrowserAddressDraft(scope, "tab:tab-b", "draft.test/still-open")
  reconcileBrowserAddressDrafts(scope, ["tab-b"])
  expect(readBrowserAddressDraft(scope, "tab:tab-a")).toBeUndefined()
  expect(readBrowserAddressDraft(scope, "tab:tab-b")).toBe("draft.test/still-open")

  discardBrowserAddressDraft(scope, "entry", "draft.test/previous")
  expect(readBrowserAddressDraft(scope, "entry")).toBe("draft.test/entry")
  discardBrowserAddressDraft(scope, "entry", "draft.test/entry")
  expect(readBrowserAddressDraft(scope, "entry")).toBeUndefined()

  writeBrowserAddressDraft(scope, "entry", "draft.test/reopened")
  discardBrowserAddressDrafts(workbench)
  expect(readBrowserAddressDraft(scope, "entry")).toBeUndefined()
  expect(readBrowserAddressDraft(scope, "tab:tab-b")).toBeUndefined()
})
