import {
  createMagpieHandoff,
  localMagpieOrigin,
  magpieBindingChanged,
  type MagpieHandoff,
} from "../../src/services/config/magpieProtocol"
import { sendRequest } from "./Transport"
import { ensure, loadSnapshot, SettingError, type Snapshot } from "./ProviderAPI"
import { text } from "./preferences"

class Unavailable extends SettingError {}

export function magpieService(base: string) {
  async function request(path: string, init: RequestInit) {
    ensure(localMagpieOrigin(base, true), text("magpie_not_available"))
    const response = await sendRequest(base + "/api/v1" + path, init)
    const status = response.status
    if ([401, 403, 404].includes(status)) throw new Unavailable(text("magpie_not_available"))
    ensure(![409, 412].includes(status), text("magpie_stale_review"))
    if (init.method === "POST" && status >= 400 && status < 500)
      throw new SettingError(text(path.endsWith("/disconnect") ? "magpie_not_removed" : "magpie_not_applied"))
    ensure(response.ok, text(init.method === "POST" ? "magpie_apply_unconfirmed" : "magpie_review_failed"))
    return response.json()
  }
  return createMagpieHandoff({
    getOnce: (path, { signal }) => request(path, { signal, headers: { "Cache-Control": "no-store" } }),
    postOnce: (path, body) =>
      request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })
}

// Pollers are replaced on wake. Keep only the last successfully synchronized
// binding for this connection, even when a new connection uses the same URL.
export type MagpieConnection = { readonly origin: string; reconciled?: MagpieHandoff }

// Only the primary, local owner connection observes Bamboo. The Host applies
// eligible switches. No review response can trigger a client-side mutation.
export function watchMagpie(
  connection: MagpieConnection,
  onReview: (review: MagpieHandoff | null) => void,
  onBinding: (snapshot: Snapshot) => void,
  defaultsRevision: () => number,
) {
  const base = connection.origin
  const api = magpieService(base)
  let timer: ReturnType<typeof setTimeout> | undefined
  const controller = new AbortController()
  let interval = 15000
  async function poll() {
    try {
      const review = await api.review(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      if (controller.signal.aborted) return
      // Legacy hosts still supply setup notices, but never opt into following.
      interval = review.follow_supported ? 5000 : 15000
      onReview(review)
      if (magpieBindingChanged(connection.reconciled, review)) {
        const revision = defaultsRevision()
        const snapshot = await loadSnapshot(base)
        if (controller.signal.aborted) return
        // Retry on the next poll if settings changed during this read.
        if (revision === defaultsRevision()) {
          onBinding(snapshot)
          connection.reconciled = review
        }
      } else connection.reconciled = review
    } catch (error) {
      if (error instanceof Unavailable) {
        if (!controller.signal.aborted) onReview(null)
        return
      }
      // Preserve the last verified defaults and retry transient read failures.
    }
    if (!controller.signal.aborted) timer = setTimeout(() => void poll(), interval)
  }
  void poll()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
