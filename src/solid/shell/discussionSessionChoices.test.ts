import { expect, it } from "vitest"
import type { DiscussionBinding } from "@services/discussions"
import type { ProjectManifest } from "@services/project"
import type { ChatItem } from "@shared/types/chatMessages"
import type { ProjectSectionPreferences } from "@/lib/projectSidebarPreferences"
import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor"
import {
  discussionOriginProject, discussionSessionChoices, discussionSessionPageSize,
  eligibleDiscussionSessions, findDiscussionSessions,
} from "./discussionSessionChoices"

const projects = {
  a: { id: "a", name: "Alpha" } as ProjectManifest,
  b: { id: "b", name: "Beta" } as ProjectManifest,
}
const makeRoot = (id: string, title: string, projectId?: string, extra: Partial<ChatItem> = {}): ChatItem => ({
  id, title, kind: "root", messages: [], createdAt: 1, createdAtExact: "2026-12-01T12:00:00Z",
  config: { projectId, systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null },
  ...extra,
})
const origin = makeRoot("origin", "Already linked", "a")
const binding: DiscussionBinding = {
  group_id: "team", title: "Design", member: { id: "owner", name: "Lin", role: "Host" },
  local_members: [{ session_id: origin.id, session_birth: origin.createdAtExact!, member_id: "owner" }],
  can_add_members: true,
}
const prefs: ProjectSectionPreferences = {
  version: 1,
  projects: {
    a: { sections: [{ id: "team", name: "Review team" }], sessionSections: { a1: "team" }, hiddenLegacy: false },
  },
}

it("keeps only unlinked roots and verifies the Discussion's project against its origin lifetime", () => {
  const root = makeRoot("a1", "Release", "a")
  const unconfirmed = makeRoot("unknown", "Not yet confirmed", "a", { kind: undefined })
  const child = makeRoot("child", "Child", "a", { kind: "child", parentSessionId: root.id })
  const rootWithParent = makeRoot("rootWithParent", "Root with parent", "a", { parentSessionId: root.id })
  const supervisor = makeRoot(DEFAULT_SUPERVISOR_SESSION_ID, "Supervisor", "a")
  const all = [origin, root, child, rootWithParent, supervisor, unconfirmed]
  expect(eligibleDiscussionSessions(all, binding)).toEqual([root])
  expect(discussionOriginProject(binding, all, projects)).toBe("a")
  expect(discussionOriginProject(binding, [{ ...origin, createdAtExact: "2026-12-02T00:00:00Z" }], projects)).toBeUndefined()
  expect(discussionOriginProject(binding, [origin], {})).toBeUndefined()
})

it("uses project and section context for duplicates, and partial words can match across fields", () => {
  const entries = [makeRoot("a1", "Release checklist", "a"), makeRoot("b1", "Release checklist", "b")]
  const choices = discussionSessionChoices(entries, projects, prefs)
  expect(choices.map(({ projectName, sectionName }) => [projectName, sectionName]))
    .toEqual([["Alpha", "Review team"], ["Beta", undefined]])
  expect(findDiscussionSessions(choices, "bet rele", undefined, undefined).map(entry => entry.id)).toEqual(["b1"])
  expect(findDiscussionSessions(choices, "check tea", "a", "team").map(entry => entry.id)).toEqual(["a1"])
  expect(findDiscussionSessions(choices, "", "a", null)).toEqual([])
  expect(findDiscussionSessions(choices, "Release", null, undefined)).toEqual([])
})

it("ranks recent roots and surfaces an eligible current root only within the active constraints", () => {
  const roots = Array.from({ length: 80 }, (_, index) => makeRoot(`s${index}`, `Session ${index}`, index % 2 ? "a" : "b", { createdAt: index + 1 }))
  const choices = discussionSessionChoices(roots, projects, prefs)
  expect(findDiscussionSessions(choices, "", "a", undefined, "s1").slice(0, discussionSessionPageSize).map(entry => entry.id))
    .toEqual(["s1", "s79", "s77", "s75", "s73"])
  const all = findDiscussionSessions(choices, "", undefined, undefined)
  expect(all.slice(-discussionSessionPageSize).map(entry => entry.id)).toEqual(["s4", "s3", "s2", "s1", "s0"])
  expect(findDiscussionSessions(choices, "", "a", undefined, "s2").some(entry => entry.id === "s2")).toBe(false)
})
