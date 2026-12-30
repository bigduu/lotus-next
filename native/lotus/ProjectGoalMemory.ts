import { computed, effect, signal, untracked } from "nsh"
import { clearReplyTexts, type ReplyVisit } from "./TicketReplies"
import type { SessionSnapshot } from "./BambooSession"
import { safeId, type ProjectSummary } from "./ProjectService"
import { sameAuthorization, watchAuthorization } from "./Transport"

export const goalCapability = "projects.manager_goals.v1"
export type GoalDraft = { objective: string; acceptance: string; tickets: string }
export type GoalCopies = Map<string, { project: ProjectSummary; draft: GoalDraft }>

type GoalHost = {
  base(): string
  selected(): string
  owner(): boolean
  connecting(): boolean
  capabilities(): string[]
  info(): SessionSnapshot | null
}

export function sameProject(a?: ProjectSummary, b?: ProjectSummary) {
  return !!a && !!b && a.id === b.id && a.created_at === b.created_at && a.project_path === b.project_path
}

// A login belongs to the connection, even when its panel is hidden. Observe
// changes separately so replacing an account cannot restart discovery, and
// rolling back a sign-in cannot revive a retired confirmation.
function goalConnection(c: GoalHost) {
  const connection = computed(() => {
    const base = c.base()
    // Only an admitted connection publishes a fresh capability list. A
    // failed reconnect also clears connecting(), but leaves the old grant.
    if (!base || !c.owner() || !c.capabilities().includes(goalCapability)) return
    const same = sameAuthorization(base), retired = signal(false)
    return { watch: watchAuthorization(base), retired, authorized: () => !retired() && same() }
  })
  effect(() => {
    const grant = connection()
    if (grant && !grant.watch()) grant.retired.set(true)
  })
  return () => connection()?.authorized
}

function goalVisitKey(c: GoalHost) {
  const info = c.info()
  if (!c.owner() || c.connecting() || !c.capabilities().includes(goalCapability) ||
      !info?.created || !Number.isFinite(Date.parse(info.created)) || info.localText ||
      !c.base() || !safeId(c.selected())) return
  return JSON.stringify([c.base(), c.selected(), info.created, info.birth, info.projectId])
}

// A temporary gap in session detail hides the panels. Keep only unfinished
// fields and unconfirmed revisions until the exact same actor is observed.
// A different login, conversation or actor starts with empty storage.
export function createGoalMemory(chat: GoalHost) {
  const connection = goalConnection(chat)
  const identity = computed(() => goalVisitKey(chat))
  const owner = computed(() => {
    const authorized = connection(), session = chat.selected()
    if (!authorized || !safeId(session) || chat.connecting()) return
    return { session, authorized }
  })
  type Visit = {
    owner: NonNullable<ReturnType<typeof owner>>
    actor: string
    authorized: () => boolean
    replies?: { project: ProjectSummary; visit: ReplyVisit }
    drafts: GoalCopies
    pendingPlans: Map<string, string>
  }
  const stored = signal<Visit | undefined>(undefined)
  const forget = () => stored.set(undefined)
  effect(() => {
    const grant = owner(), actor = identity(), prior = untracked(stored)
    if (!grant || !actor) {
      if (!grant || prior?.owner !== grant || chat.info()) forget()
      return
    }
    if (prior?.owner !== grant || prior.actor !== actor) {
      stored.set({ owner: grant, actor, authorized: grant.authorized, drafts: new Map(), pendingPlans: new Map() })
    }
  })
  effect(() => {
    const visit = stored()
    if (visit && !visit.authorized()) {
      clearReplyTexts(visit.replies?.visit)
      visit.drafts.clear()
      visit.pendingPlans.clear()
    }
  })
  const current = computed(() => {
    const visit = stored()
    return visit && visit.owner === owner() && visit.actor === identity() ? visit : undefined
  })
  return { current, forget }
}
