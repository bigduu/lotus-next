import { cleanup, mount, signal, Text, View } from "nsh"
import type { BrowserState } from "../../src/services/browser/types"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { UpdateCard } from "./UpdateCard"
import { listenForDesktopQuit, updateController } from "./DesktopUpdates"
import { BrowserManagement } from "./BrowserManagement"
import type { BrowserBridge } from "./BrowserBridge"

function Fixture() {
  const preferences = createPreferences()
  const synced = signal(true)
  const calls = signal<string[]>([])
  const record = (action: string) => calls.set([...calls(), action])
  cleanup(listenForDesktopQuit((system) => record(system ? "system" : "closing")))
  const updates = updateController(
    {
      check: async () => ({ version: "2026.12.8", canInstall: true, notes: "Signed notes" }),
      download: async () => {
        record("download")
      },
      stage: async () => {
        record("stage")
      },
      restart: async () => {
        record("restart")
        throw Error("internal details")
      },
      quit: () => record("quit"),
    },
    {
      stop: async () => {
        record("stop")
        return true
      },
      release: () => record("released"),
    },
    () => false,
  )
  const page: BrowserState = {
    title: "Test",
    url: "https://example.test/doc?secret=no",
    viewport: { width: 800, height: 600 },
    active_tab_id: "ca".repeat(12),
    page_epoch: 9,
    frame_seq: 1,
    profile_mode: "shared",
    storage_shared: true,
    can_go_back: false,
    can_go_forward: false,
  }
  const id = "ab".repeat(32)
  const bridge: BrowserBridge = async (_session, _page, command, locale) => {
    record(locale + "-" + command.action)
    if (command.action === "import") return { ok: true, count: 4 }
    return {
      ok: true,
      extensions: command.action === "remove" ? [] : [{ id, name: "Reader", version: "1.0" }],
      restart: command.action !== "list",
    }
  }
  return (
    <View class="flex-1 gap-4 bg-background p-5">
      <View testID="translated" onPress={() => preferences.change({ locale: "en-US" })}>
        <Text>English</Text>
      </View>
      <View testID="stale" onPress={() => synced.set(false)}>
        <Text>Host changed page</Text>
      </View>
      <UpdateCard updates={updates} />
      <BrowserManagement
        session="one"
        page={page}
        bridge={bridge}
        locale={preferences.prefs().locale}
        read={async () => (synced() ? page : { ...page, page_epoch: 10 })}
      />
      <Text testID="events">{calls().join(" ") || "empty"}</Text>
    </View>
  )
}
installTheme()
mount(Fixture)
