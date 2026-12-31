import { effect, signal } from "nsh"

// A review can acknowledge one live send and any interrupted local visits.
// A visit token says nothing about who owned it or what was in the editor.
export type ExitReview = { work?: string; interruptions: readonly symbol[] }

export function createExitReview(
  pending: () => string | undefined,
  interrupted: () => readonly symbol[],
  stopCheck: (id: string) => void,
) {
  type Quit = (reviewed: ExitReview) => void
  const decision = signal<{ scope: ExitReview; action: Quit } | undefined>(undefined)
  const cancel = () => decision.set(undefined)
  const snapshot = (): ExitReview => ({ work: pending(), interruptions: interrupted() })
  const covered = (now: ExitReview, by: ExitReview) =>
    (!now.work || now.work === by.work) && now.interruptions.every(token => by.interruptions.includes(token))
  function unchanged(scope: ExitReview) {
    const now = snapshot()
    return now.work === scope.work && now.interruptions.length === scope.interruptions.length && covered(now, scope)
  }
  effect(() => {
    const request = decision()
    if (request && !unchanged(request.scope)) cancel()
  })
  function intercept(action: Quit, reviewed?: ExitReview) {
    const scope = snapshot()
    if (!scope.work && !scope.interruptions.length) return false
    // The second check after a draft flush may see fewer risks. A new
    // operation or a second interruption always needs its own decision.
    if (reviewed && covered(scope, reviewed)) return false
    decision.set({ scope, action })
    return true
  }
  function confirm() {
    const request = decision()
    cancel()
    if (!request || !unchanged(request.scope)) return
    if (request.scope.work) stopCheck(request.scope.work)
    request.action(request.scope)
  }
  return {
    intercept, confirm, cancel,
    blocked: () => !!pending() || !!interrupted().length,
    visible: () => !!decision(),
    work: () => !!decision()?.scope.work,
    interrupted: () => !!decision()?.scope.interruptions.length,
  }
}
