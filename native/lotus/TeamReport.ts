import { batch, cleanup, computed, effect, lifecycle, signal, untracked } from "nsh"
import type { ActorTreeData } from "../../src/services/chat/actorTreeView"
import { projectTeam, teamContributionLabels, teamMetricsLimit, type TeamOverviewData } from "../../src/services/chat/teamProjection"
import { BambooResponseError } from "./BambooSession"
import { text } from "./preferences"
import { safeId, type withPanel } from "./WorkbenchParts"

type Panel = ReturnType<typeof withPanel>

// Owned by a single Inspector lifetime (connection, profile, owner, root and
// session incarnation). Status updates, filters and folds are not new teams.
export function teamReport(io: Panel, topology: () => ActorTreeData | undefined, allowed: () => boolean, confirmed: () => boolean) {
  const open = signal(false), loading = signal(false), revision = signal(0)
  const denied = signal<BambooResponseError | undefined>(undefined)
  const result = signal<{ scope: string; data: TeamOverviewData } | undefined>(undefined)
  const scope = computed(() => {
    if (!open() || !allowed() || !io.alive() || lifecycle() === "background") return ""
    const tree = topology()
    if (!tree || tree.rootActorId !== io.ref.session || !tree.childrenById[tree.rootActorId]?.length) return ""
    return JSON.stringify(Object.values(tree.byId).map(n => [n.actorId, n.parentActorId]))
  })
  const data = computed(() => result()?.scope === scope() ? result()?.data : undefined)
  const labels = computed(() => teamContributionLabels(loading() ? undefined : data(),
    (kind, n) => text(`team_${kind}`).replace("{{n}}", String(n))))
  const refresh = () => revision.update(n => n + 1)
  effect(() => {
    const key = scope()
    revision()
    denied.set(undefined)
    if (!key) {
      result.set(undefined)
      loading.set(false)
      return
    }
    // Defer a due read while the actor snapshot is being confirmed. Subscribe
    // only while waiting, so unrelated lifecycle updates do not restart it.
    if (!untracked(confirmed) && !confirmed()) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    cleanup(() => { clearTimeout(timer); controller.abort() })
    const active = () => !controller.signal.aborted && scope() === key
    async function read(path: string) {
      try {
        return await io.read<unknown>(io.root + path, { cache: "no-store", signal: controller.signal })
      } catch (error) {
        if (active() && error instanceof BambooResponseError && (error.status === 401 || error.status === 403)) {
          // Neither endpoint may leave a partial report after a permission
          // denial. The actor snapshot has its own independent authorization.
          controller.abort()
          batch(() => { result.set(undefined); denied.set(error); loading.set(false) })
        }
        return null
      }
    }
    async function load() {
      loading.set(true)
      const [board, usage] = await Promise.all([
        read("subagents/team/" + safeId(io.ref.session)),
        read("metrics/sessions?limit=" + teamMetricsLimit),
      ])
      if (!active()) return
      const data = projectTeam(topology()!, board, usage)
      batch(() => { result.set({ scope: key, data }); loading.set(false) })
      if (data.boardAvailable || Array.isArray(usage)) timer = setTimeout(refresh, 30_000)
    }
    untracked(() => { void load() })
  })
  return { open, loading, data, denied, refresh, labels }
}
