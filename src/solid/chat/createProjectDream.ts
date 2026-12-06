import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { getErrorMessage } from "@services/api/errors"
import { agentClient } from "@services/chat/AgentService"

type ProjectDreamTarget = {
  backend: string
  visit: object
  sessionId: string
  projectId: string
}

type ProjectDreamOutcome =
  | { kind: "updated" | "unchanged" }
  | { kind: "failed"; details?: string }

const projectKey = (target: ProjectDreamTarget) => JSON.stringify([target.backend, target.projectId])

export function createProjectDream(
  readTarget: Accessor<ProjectDreamTarget | null>,
  report: (outcome: ProjectDreamOutcome) => void,
) {
  const target = createMemo(readTarget, {
    equals: (previous, next) => previous === next || Boolean(previous && next
      && previous.backend === next.backend && previous.visit === next.visit
      && previous.sessionId === next.sessionId && previous.projectId === next.projectId),
  })
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set())
  let mounted = true
  onCleanup(() => { mounted = false })

  return {
    get sessionId() { return target()?.sessionId },
    get running() {
      const current = target()
      return current !== null && pending().has(projectKey(current))
    },
    async run(sessionId: string) {
      const origin = target()
      if (!mounted || origin?.sessionId !== sessionId || origin.backend !== getBackendStorageScope()) return
      const key = projectKey(origin)
      if (pending().has(key)) return
      setPending((current) => new Set(current).add(key))

      let outcome: ProjectDreamOutcome
      try {
        const result = await agentClient.runProjectDream(origin.sessionId)
        outcome = result?.success === true && result.session_id === origin.sessionId
          && result.project_id === origin.projectId && typeof result.dream_generated === "boolean"
          ? { kind: result.dream_generated ? "updated" : "unchanged" }
          : { kind: "failed" }
      } catch (error) {
        outcome = { kind: "failed", details: getErrorMessage(error) }
      } finally {
        if (mounted) setPending((current) => {
          const next = new Set(current)
          next.delete(key)
          return next
        })
      }

      if (mounted && target() === origin && getBackendStorageScope() === origin.backend) report(outcome)
    },
  }
}
