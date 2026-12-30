import {
  api,
  buildDefaultsEdit,
  conflict,
  ensure,
  loadSnapshot,
  sameRoute,
  SettingError,
  type Defaults,
  type Snapshot,
} from "./ProviderAPI"
import { withVerification } from "./ModelVerification"
import { verifyModel } from "./ProviderOperations"
import { text } from "./preferences"

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function matches(snapshot: Snapshot, draft: Defaults) {
  const { chat } = draft.routes
  return (
    sameRoute(chat, snapshot.routes.chat) &&
    snapshot.primary === chat.provider &&
    snapshot.instances.some((item) => item.enabled && item.id === chat.provider && item.models.includes(chat.model))
  )
}

// A retry may find the first POST already committed. Consent to probe again
// does not authorize overwriting the host or discarding other unsaved edits.
export function canReconcile(current: Snapshot, original: Snapshot, draft: Defaults) {
  return (
    matches(current, draft) &&
    draft.ultra === original.ultra &&
    Object.keys({ ...original.routes, ...draft.routes }).every(
      (key) => key === "chat" || (!!draft.routes[key] && sameRoute(draft.routes[key], original.routes[key])),
    )
  )
}

export async function saveFirstModel(base: string, original: Snapshot, draft: Defaults, active: () => boolean) {
  return withVerification(base, active, async (attempt) => {
    const unconfirmed = text("model_probe_unconfirmed")
    const current = await loadSnapshot(base)
    await attempt.check()
    const resumed = attempt.pending && canReconcile(current, original, draft)
    ensure(resumed || same(current, original), conflict)
    const { chat } = draft.routes
    const provider = current.instances.find((item) => item.id === chat.provider)
    ensure(provider && same(provider, original.instances.find((item) => item.id === chat.provider)), conflict)
    ensure(!current.routes.chat.model || attempt.pending, conflict)
    const selection = resumed ? { ...current, routes: { ...current.routes, chat } } : draft
    const edit = buildDefaultsEdit(current, selection)

    await verifyModel(base, provider, chat.model)
    await attempt.check()
    const afterProbe = await loadSnapshot(base)
    await attempt.check()
    ensure(same(current, afterProbe), conflict)
    if (resumed) {
      ensure(matches(afterProbe, selection), conflict)
      return afterProbe
    }

    ensure(Object.keys(edit).length, conflict)
    await attempt.beforeWrite()
    try {
      await api(base, "bamboo/config", "POST", edit)
    } catch (failure) {
      if (failure instanceof SettingError) throw failure
      throw new SettingError(unconfirmed)
    }
    await attempt.check()
    const fresh = await loadSnapshot(base).catch(() => null)
    ensure(
      active() && fresh && matches(fresh, draft) &&
        same(provider, fresh.instances.find((item) => item.id === chat.provider)) &&
        (original.ultra === draft.ultra || fresh.ultra === draft.ultra) &&
        Object.entries(draft.routes).every(([key, route]) =>
          sameRoute(route, original.routes[key]) || sameRoute(route, fresh.routes[key]),
        ),
      unconfirmed,
    )
    return fresh
  })
}
