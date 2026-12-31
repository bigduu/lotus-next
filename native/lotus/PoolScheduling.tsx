import { cleanup, effect, lifecycle, signal, Text, View } from "nsh"
import { Card, typography } from "../lotus-kit"
import { blockerLabels, readScheduling, snapshotLifetime } from "../../src/solid/settings/clusters/schedulingSnapshot"
import { request } from "./BambooSession"
import { text as t } from "./preferences"
import { ownerGuard } from "./settingsCatalog"

export const poolRefreshInterval = snapshotLifetime / 2

// The Host reports its last decision across all pools. Neither an online node
// nor a successful echo constitutes evidence of a real task dispatch.
export function PoolScheduling(p: { base: string; reload: number }) {
  const snapshot = signal<ReturnType<typeof readScheduling>>(undefined)
  const decision = () => snapshot()?.decision
  const mappings = () => {
    const bindings = snapshot()?.bindings
    if (!bindings) return t("pool_unknown")
    if (!bindings.size) return t("pool_unbound")
    return Array.from(bindings, ([role, pool]) => role + " → " + pool).join(" · ")
  }
  effect(() => {
    const base = p.base
    snapshot.set(undefined)
    if (!p.reload || lifecycle() === "background") return
    const current = new AbortController()
    let stale: ReturnType<typeof setTimeout> | undefined
    let expired: ReturnType<typeof setTimeout> | undefined
    const clear = () => {
      clearTimeout(stale)
      clearTimeout(expired)
      snapshot.set(undefined)
    }
    async function refresh() {
      const authorized = ownerGuard(base, () => !current.signal.aborted)
      try {
        if (!await authorized() || current.signal.aborted) {
          if (!current.signal.aborted) clear()
          return
        }
        const start = Date.now()
        const result = await request(base + "/api/v1/bamboo/settings/placement-decision", {
          headers: { "Cache-Control": "no-store" },
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]),
        })
        const raw = await result.json()
        if (!await authorized() || current.signal.aborted) {
          if (!current.signal.aborted) clear()
          return
        }
        const elapsed = Date.now() - start, next = readScheduling(raw, elapsed)
        clear()
        if (!next) return
        snapshot.set(next)
        if (next.decision) stale = setTimeout(() => {
          snapshot.set({ bindings: next.bindings, decision: undefined })
        }, next.decision.remaining)
        expired = setTimeout(clear, snapshotLifetime - elapsed)
      } catch {
        if (!current.signal.aborted) clear()
      }
    }
    void refresh()
    cleanup(() => {
      current.abort()
      clear()
    })
  })
  return (
    <Card gap={2}>
      <Text class={typography.subtitle}>{t("pool_scheduling")}</Text>
      <Text testID="pool-bindings" class={typography.body}>{t("pool_mappings") + "  ·  " + mappings()}</Text>
      <Text testID="pool-eligible" class={typography.body}>
        {t("pool_eligible") + "  ·  " + (decision()
          ? decision()!.role + " → " + decision()!.pool + "  ·  " + decision()!.eligible + "/" + decision()!.candidates
          : t("pool_unknown"))}
      </Text>
      <View class="flex-row flex-wrap gap-2">
        <Each of={Array.from(new Set(decision()?.blockers ?? []))} key={reason => reason}>
          {reason => (
            <Text class="rounded-md bg-muted px-2 py-1 text-xs text-foreground">
              {t(blockerLabels[reason()]) + (reason() === "missing_tools" && decision()?.tools.length
                ? " · " + decision()!.tools.join(" · ") : "")}
            </Text>
          )}
        </Each>
      </View>
      <Text testID="pool-delivery" class={typography.body}>
        {t("pool_delivery") + "  ·  " + (!decision() ? t("pool_unknown") : !decision()?.dispatched
          ? t("pool_unconfirmed") : [t("pool_dispatched"), decision()?.worker].filter(Boolean).join(" · "))}
      </Text>
      <Text class={typography.muted}>{t("pool_freshness")}</Text>
    </Card>
  )
}
