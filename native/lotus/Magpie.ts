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

// Only the primary, local owner connection observes Bamboo. The Host applies
// eligible switches. No review response can trigger a client-side mutation.
export function watchMagpie(
  base: string,
  onReview: (review: MagpieHandoff | null) => void,
  onBinding: (snapshot: Snapshot) => void,
) {
  const api = magpieService(base)
  let timer: ReturnType<typeof setTimeout> | undefined
  let live = true
  let reconciled: MagpieHandoff | undefined
  async function poll() {
    try {
      const review = await api.review(AbortSignal.timeout(10000))
      if (!live || !review.follow_supported) return
      onReview(review)
      if (magpieBindingChanged(reconciled, review)) {
        const snapshot = await loadSnapshot(base)
        if (!live) return
        onBinding(snapshot)
      }
      reconciled = review
    } catch (error) {
      if (error instanceof Unavailable) {
        if (live) onReview(null)
        return
      }
      // Preserve the last verified defaults and retry transient read failures.
    }
    if (live) timer = setTimeout(() => void poll(), 5000)
  }
  void poll()
  return () => {
    live = false
    clearTimeout(timer)
  }
}
