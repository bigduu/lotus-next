import { signal } from "nsh"
import {
  HandoffError, partial, type Direction, type HandoffReason, type Preview, type Profile, type ProfileProtocol,
} from "./ProfileHandoff"

type Page = "reading" | "choose" | "new" | "legacy" | "stop" | "review" | "copying" | "error" | "returned" | "resume"
type Service = {
  launch: () => void
  stop: () => Promise<boolean>
  release: () => void
}
const sameProfile = (a: Profile | undefined, b: Profile) =>
  !!a && a.state === b.state && (!("profileId" in a) || ("profileId" in b && a.profileId === b.profileId))

export function handoffController(host: ProfileProtocol, service: Service) {
  const page = signal<Page | null>(null)
  const profile = signal<Profile | undefined>(undefined)
  const plan = signal<Preview | undefined>(undefined)
  const problem = signal<HandoffReason>("invalid")
  const saved = signal(false)
  const accepted = signal(false)
  let disposed = false
  let stopped = false
  let canStop = () => false
  let recheck: (() => Promise<boolean>) | undefined
  const busy = () => page() === "reading" || page() === "copying"
  const confirmable = () => page() === "review" && saved() && !!plan() && (!partial(plan()!) || accepted())
  const clear = () => {
    plan.set(undefined)
    saved.set(false)
    accepted.set(false)
  }

  async function run(activity: "reading" | "copying", action: () => Promise<void>) {
    if (busy() || disposed) return
    page.set(activity)
    try {
      await action()
    } catch (error) {
      if (disposed) return
      clear()
      problem.set(error instanceof HandoffError ? error.reason : "io")
      page.set("error")
    }
  }

  function launch(value: Profile) {
    if (disposed) return
    if (stopped) service.release()
    stopped = false
    profile.set(value)
    page.set(null)
    service.launch()
  }

  async function startup() {
    if (page() && page() !== "error") return
    const retrying = page() === "error"
    await run("reading", async () => {
      clear()
      const value = await host.status()
      if (disposed) return
      profile.set(value)
      if (value.state === "empty") page.set("choose")
      else if (value.state === "returned" || value.state === "legacy") page.set(value.state)
      else if (retrying) page.set("resume")
      else launch(value)
    })
  }

  // The first serve creates a local profile. Bind only the profile the
  // running supervisor now reports, before either pane reads scoped state.
  async function bind() {
    const expected = profile()
    if (expected?.state === "legacy") return undefined
    const current = await host.status()
    if (
      disposed || expected !== profile() || !expected ||
      (current.state !== "local" && current.state !== "imported") ||
      (expected.state === "empty" ? current.state !== "local" : !sameProfile(expected, current))
    ) throw new HandoffError("conflict")
    profile.set(current)
    return current.profileId
  }

  async function useLocal() {
    if (page() !== "new" && page() !== "legacy" && page() !== "resume") return
    await run("reading", async () => {
      const current = await host.status()
      if (!sameProfile(profile(), current)) throw new HandoffError("conflict")
      launch(current)
    })
  }

  function requestReturn(allowed: () => boolean, verify?: () => Promise<boolean>) {
    if (disposed || page() || profile()?.state !== "imported" || !allowed()) return
    canStop = allowed
    recheck = verify
    clear()
    page.set("stop")
  }

  async function inspect() {
    if (page() !== "choose" && page() !== "stop" && !(stopped && page() === "error")) return
    const direction: Direction = stopped || page() === "stop" ? "return" : "import"
    await run("reading", async () => {
      clear()
      if (direction === "return" && !stopped) {
        const allowed = canStop, verify = recheck
        canStop = () => false
        recheck = undefined
        if (!allowed()) throw new HandoffError("busy")
        if (verify && !(await verify())) throw new HandoffError("draftsChanged")
        if (disposed || !allowed()) throw new HandoffError("busy")
        const expected = profile()
        if (expected?.state !== "imported") throw new HandoffError("conflict")
        // The side panel may already be closed. A successful POST only
        // acknowledges the start of work and a stop request may still drain.
        await host.checkReturn(expected.profileId)
        if (disposed || expected !== profile() || !allowed()) throw new HandoffError("busy")
        if (!(await service.stop())) {
          service.release()
          throw new HandoffError("shutdown")
        }
        stopped = true
      }
      if (disposed) return
      const observed = await host.status()
      if (disposed) return
      const prior = profile()
      // A lost reply may hide a completed return. Never restart a writer
      // when the user asks to inspect the result of that transfer.
      if (stopped && observed.state === "returned" && prior?.state === "imported" &&
          observed.profileId === prior.profileId) {
        profile.set(observed)
        page.set("returned")
        return
      }
      if (!sameProfile(prior, observed)) throw new HandoffError("conflict")
      const next = await host.inspect(direction)
      if (disposed) return
      plan.set(next)
      page.set("review")
    })
  }

  async function confirm() {
    const approved = plan()
    if (!approved || !confirmable()) return
    await run("copying", async () => {
      const prior = profile()
      if (!sameProfile(prior, await host.status())) throw new HandoffError("conflict")
      if (disposed) return
      const result = await host.commit(approved, saved(), accepted())
      if (disposed) return
      clear()
      if (!sameProfile(result, await host.status())) throw new HandoffError("conflict")
      if (disposed) return
      if (approved.direction === "import" && result.state === "imported") {
        launch(result)
      } else if (
        approved.direction === "return" && result.state === "returned" &&
        prior?.state === "imported" && result.profileId === prior.profileId
      ) {
        profile.set(result)
        page.set("returned")
      } else throw new HandoffError("invalid")
    })
  }

  function cancel() {
    if (disposed || busy()) return
    if (page() === "new" || (page() === "review" && plan()?.direction === "import")) {
      clear()
      page.set("choose")
    } else if (page() === "stop") {
      canStop = () => false
      recheck = undefined
      page.set(null)
    } else if ((page() === "review" || page() === "error") && stopped) {
      clear()
      page.set("resume")
    }
  }

  return {
    stopped: () => stopped,
    page: () => page(), busy, profile: () => profile(), plan: () => plan(), problem: () => problem(),
    saved, accepted, confirmable, bind, startup, inspect, useLocal, requestReturn, confirm, cancel,
    chooseNew: () => { if (page() === "choose") page.set("new") },
    retry: () => {
      if (page() !== "error" || disposed) return
      if (stopped) void inspect()
      else if (profile()?.state === "imported") page.set(null)
      else void startup()
    },
    dispose: () => { disposed = true },
  }
}
export type ProfileHandoff = ReturnType<typeof handoffController>
