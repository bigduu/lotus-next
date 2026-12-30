import "./SnapshotSocketFixture"
import { mount, signal, Storage, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { Composer } from "./Composer"
import { createConversation } from "./conversation"
import { retentionKey } from "./DraftStorage"

function Fixture() {
  const held = signal(false), textRead = signal(false)
  const read = Storage.getItem
  let release: (() => void) | undefined
  Storage.getItem = async key => {
    const value = await read(key)
    if (key === retentionKey && !release) {
      await new Promise<void>(resolve => { release = resolve; held.set(true) })
      held.set(false)
    }
    if (key === "lotus.composer.recovery.v1") textRead.set(true)
    return value
  }
  const updated = signal(false)
  async function replace() {
    const key = "lotus.composer.recovery.v1"
    const rows = JSON.parse((await read(key))!)
    rows[0].value = "newer backup"
    await Storage.setItem(key, JSON.stringify(rows))
    updated.set(true)
  }
  const c = createConversation()
  return (
    <View class="flex-1">
      <Button id="release-copies" label={held() && textRead() ? "Waiting for copies" : "Next"} onPress={() => release?.()} />
      <Button id="replace-backup" label={updated() ? "Updated backup" : "Replace"} onPress={() => void replace()} />
      <Composer chat={c} />
    </View>
  )
}

installTheme()
mount(Fixture)
