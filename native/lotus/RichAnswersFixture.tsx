import { mount, platform, signal, Scroll, Storage, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { LinkedMarkdown } from "./LinkActions"
import { createPreferences } from "./preferences"

function Fixture() {
  createPreferences()
  const source = signal(""), live = signal(false), owner = signal(true), selected = signal("one")
  const born = signal("1"), reads = signal(0), status = signal(0), assistant = signal(true)
  const chat = {
    base: () => "http://127.0.0.1:19321",
    selected, owner, localText: () => false, connecting: () => false,
    info: () => ({ birth: born(), etag: String(status()) }),
    todo: () => reads() ? [
      { id: "a", description: "Local setup", status: "completed", depends_on: [] },
      { id: "b", description: "User review", status: "blocked", depends_on: ["a"] },
    ] : [],
    taskLoading: () => false, todoError: () => "", refreshTasks: () => reads.update(n => n + 1),
  } as unknown as Conversation
  void Storage.getItem("sample").then(value => source.set(value ?? ""))
  return (
    <Scroll class="flex-1" testID={"preview-" + platform.os}>
      <View class="w-full min-w-0 gap-2 p-2">
        <View class="flex-row flex-wrap gap-1">
          <Button compact id="live" label="Live" onPress={() => live.set(!live())} />
          <Button compact id="assistant" label="Assistant" onPress={() => assistant.set(!assistant())} />
          <Button compact id="owner" label="Owner" onPress={() => owner.set(!owner())} />
          <Button compact id="switch" label="Switch" onPress={() => selected.set("two")} />
          <Button compact id="birth" label="Replace" onPress={() => born.set("2")} />
          <Button compact id="poll" label="Poll" onPress={() => status.update(n => n + 1)} />
          <Text>{"Reads " + reads()}</Text>
        </View>
        <LinkedMarkdown id="sample" content={source()} allowImages chat={chat}
          streaming={live()} answers={assistant() ? chat : undefined} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
