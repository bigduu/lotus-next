import { createSignal, onSettled } from "solid-js"
import { isApiError } from "@services/api"
import { settingsService, type PairingCommand } from "@services/config/SettingsService"
import { createUiText } from "../../shell/uiText"
import { readPairing, type PairingStatus } from "./pairingSnapshot"

export function createPairing() {
  const text = createUiText()
  const [status, setStatus] = createSignal<PairingStatus>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<"pairing_changed" | "pairing_action_failed" | "pairing_load_failed">()
  const stale = () => error() === "pairing_load_failed"
  const busy = () => pending() || stale()
  let read: AbortController | undefined
  let write: AbortController | undefined
  let timer: number | undefined
  let mounted = true

  function stopReading() {
    window.clearTimeout(timer)
    read?.abort()
  }

  // Owner access can expire on any pairing endpoint, including discovery.
  function clearIfUnavailable(reason: unknown) {
    if (!isApiError(reason) || ![401, 403, 404, 405, 501].includes(reason.status)) return false
    stopReading()
    write?.abort()
    setStatus(undefined)
    setError(undefined)
    setPending(false)
    return true
  }

  function receive(snapshot: PairingStatus) {
    setStatus(snapshot)
    if (document.hidden) return
    const verifying = snapshot.invitation || (snapshot.worker && !["connected", "error"].includes(snapshot.worker.phase))
    const interval = verifying ? 2_000 : (snapshot.host || snapshot.worker ? 5_000 : 15_000)
    timer = window.setTimeout(refresh, interval)
  }

  async function refresh() {
    stopReading()
    if (!mounted || write || document.hidden) return
    const request = new AbortController()
    read = request
    try {
      const snapshot = readPairing(await settingsService.pairingStatus(request.signal))
      if (request.signal.aborted) return
      if (snapshot) {
        if (stale()) setError(undefined)
        receive(snapshot)
      } else {
        // No initial snapshot is expected on legacy hosts. Retain existing editors on a bad read.
        setError(status() ? "pairing_load_failed" : undefined)
      }
    } catch (reason) {
      if (request.signal.aborted) return
      if (!clearIfUnavailable(reason)) setError("pairing_load_failed")
    } finally {
      if (!request.signal.aborted) setPending(false)
    }
  }

  async function act(command: PairingCommand, revision = status()?.revision) {
    if (!mounted || document.hidden || busy() || write || !revision) return false
    if (revision !== status()?.revision) {
      setError("pairing_changed")
      return false
    }
    stopReading()
    const request = new AbortController()
    write = request
    setPending(true)
    setError(undefined)
    try {
      const snapshot = readPairing(await settingsService.updatePairing(command, revision, request.signal))
      if (request.signal.aborted) return false
      if (snapshot) {
        receive(snapshot)
        return true
      }
      setError("pairing_action_failed")
    } catch (reason) {
      if (request.signal.aborted || clearIfUnavailable(reason)) return false
      setError(isApiError(reason) && reason.status === 409 ? "pairing_changed" : "pairing_action_failed")
    } finally {
      write = undefined
      if (mounted) setPending(document.hidden)
    }
    // A lost response may still have changed the session. Never replay a decision.
    setPending(true)
    await refresh()
    return false
  }

  onSettled(() => {
    function visibilityChanged() {
      // Keep the editor mounted, but wait for a fresh revision before accepting decisions.
      setPending(true)
      void refresh()
    }
    void refresh()
    document.addEventListener("visibilitychange", visibilityChanged)
    return () => {
      mounted = false
      stopReading()
      write?.abort()
      document.removeEventListener("visibilitychange", visibilityChanged)
      setStatus(undefined)
    }
  })

  function clearError() {
    if (!stale()) setError(undefined)
  }
  return { text, status, busy, error, refresh, act, clearError, clearIfUnavailable }
}

export type Pairing = ReturnType<typeof createPairing>
