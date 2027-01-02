import { effect, signal } from "nsh"

// Consent covers the operation and the exact drafts and interruptions shown.
// The tokens hold no message text, attachments or account information.
export type ExitReview = { work?: string; interruptions: ReadonlySet<symbol>; drafts: ReadonlySet<symbol> }
type ExitSource = {
  work: { pending(): string | undefined; stopCheck(id: string): void }
  interruptions(): readonly symbol[]
  drafts(saved?: ReadonlySet<symbol>): readonly symbol[]
}

function covers(reviewed: ExitReview, now: ExitReview) {
  if (now.work && now.work !== reviewed.work) return false
  for (const token of now.interruptions) if (!reviewed.interruptions.has(token)) return false
  for (const token of now.drafts) if (!reviewed.drafts.has(token)) return false
  return true
}

export function createExitReview(source: ExitSource) {
  type Quit = (reviewed: ExitReview) => void
  type Decision = { scope: ExitReview; action: Quit; saved?: ReadonlySet<symbol> }
  const decision = signal<Decision | undefined>(undefined)
  const cancel = () => decision.set(undefined)
  const snapshot = (saved?: ReadonlySet<symbol>): ExitReview => ({
    work: source.work.pending(),
    interruptions: new Set(source.interruptions()),
    drafts: new Set(source.drafts(saved)),
  })
  function unchanged({ scope, saved }: Decision) {
    const now = snapshot(saved)
    return covers(scope, now) && covers(now, scope)
  }
  effect(() => {
    const request = decision()
    if (request && !unchanged(request)) cancel()
  })
  function intercept(action: Quit, reviewed?: ExitReview, saved?: ReadonlySet<symbol>) {
    const scope = snapshot(saved)
    if (!scope.work && !scope.interruptions.size && !scope.drafts.size) return false
    // A flush can resolve a risk. A new operation, edit or interruption
    // always needs its own decision, even in the same session.
    if (reviewed && covers(reviewed, scope)) return false
    decision.set({ scope, action, saved })
    return true
  }
  function confirm() {
    const request = decision()
    cancel()
    if (!request || !unchanged(request)) return
    if (request.scope.work) source.work.stopCheck(request.scope.work)
    request.action(request.scope)
  }
  return {
    intercept, confirm, cancel,
    blocked: () => !!source.work.pending() || !!source.interruptions().length || !!source.drafts().length,
    unsaved: (saved?: ReadonlySet<symbol>) => !!source.drafts(saved).length,
    visible: () => !!decision(),
    work: () => !!decision()?.scope.work,
    interrupted: () => !!decision()?.scope.interruptions.size,
    drafts: () => !!decision()?.scope.drafts.size,
  }
}
