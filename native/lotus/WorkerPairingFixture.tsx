import { cleanup, host, mount, signal, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { WorkerPairing } from "./WorkerPairing"

// Simulate the enclosing Settings scope being replaced while a mock reply is
// still in flight. Never contact a real host or read a persisted profile.
function Fixture() {
  createPreferences()
  const action = host.params.change
  const initial = "http://127.0.0.1:19321"
  const base = signal(action === "remote" ? "https://server.invalid" : initial)
  const owner = signal(action !== "device"), service = signal<string[]>([])
  let pending: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(pending))
  function change(writing: boolean) {
    if (!writing) return
    pending = setTimeout(() => {
      if (action === "owner") owner.set(false)
      if (action === "switch") base.set("http://127.0.0.1:19322")
      if (action === "replace") service.set(["new"])
    }, 300)
  }
  return (
    <View class="flex-1 gap-3 bg-background p-4">
      <Text>{owner() && initial === base() && !service().length ? "ready" : "changed"}</Text>
      <WorkerPairing owner={owner()} base={base()} service={service()} disabled={false} writing={change} />
    </View>
  )
}
installTheme()
mount(Fixture)
