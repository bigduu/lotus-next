import { createSignal, onCleanup, Show } from "solid-js"
import { apiClient } from "@services/api"
import { useBambooCapabilities } from "../../bootstrap/Root"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

export function DeviceCode() {
  const text = createUiText()
  const capabilities = useBambooCapabilities()
  const [code, setCode] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    controller.abort()
    clearTimeout(timer)
  })
  async function generate() {
    if (busy() || code()) return
    setBusy(true)
    setFailed(false)
    const start = Date.now()
    try {
      const result = await apiClient.pairingCode(controller.signal)
      if (controller.signal.aborted) return
      const remaining = result && result.ttl * 1000 - (Date.now() - start)
      if (result && remaining && remaining > 0) {
        setCode(result.code)
        timer = setTimeout(() => setCode(""), remaining)
      } else setFailed(true)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <Show when={capabilities.includes("auth.ws_device_hello.v1") &&
    capabilities.includes("auth.device_bearer.v1") && apiClient.canPair()}>
    <div class="space-y-2">
      <Button type="button" variant="secondary" disabled={busy() || !!code()} onClick={() => void generate()}>
        {text("pair_generate")}
      </Button>
      <Show when={code()}>
        <output class="block font-mono text-xl tracking-widest">{code()}</output>
        <p class="settings-help">{text("pair_share")}</p>
      </Show>
      <Show when={failed()}><p role="alert">{text("operation_failed_0c3b4cf7")}</p></Show>
    </div>
  </Show>
}
