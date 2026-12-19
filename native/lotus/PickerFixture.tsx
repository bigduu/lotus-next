import { host, mount, signal, Text, View } from "nsh"
import { setLocale } from "nsh/i18n"
import { ModelEffortPicker } from "./ModelEffortPicker"
import type { OrdinaryEffort, PickerModelRef, PickerSelection } from "./modelEffort"
import { installTheme } from "../lotus-theme"

const catalog = [
  { provider: "local", label: "本地模型", models: ["deepseek-reasoner", "lotus-fast", "qwen3"] },
  {
    provider: "remote",
    label: "远程模型",
    models: ["qwen3", "gpt-6", ...Array.from({ length: 40 }, (_, i) => "model-" + i)],
  },
]

function PickerFixture() {
  const selected = signal<PickerModelRef>({ provider: "local", model: "deepseek-reasoner" })
  const effort = signal<OrdinaryEffort>("high")
  const mode = signal<"standard" | "ultra">("standard")
  const locked = signal(false)
  function change(value: PickerSelection) {
    mode.set(value === "ultra" ? "ultra" : "standard")
    effort.set(value === "ultra" ? "max" : value)
  }
  return (
    <View class="flex-1 justify-between bg-background p-6">
      <View testID="lock" onPress={() => locked.set(!locked())}>
        <Text class="text-foreground">只读</Text>
      </View>
      <View class="flex-row justify-end">
        <ModelEffortPicker
          modelGroups={catalog}
          model={selected().model}
          modelProvider={selected().provider}
          modelDisabled={locked()}
          disabled={locked()}
          allowReadOnly
          allowUltra
          thinkingMode={mode()}
          value={effort()}
          onChange={change}
          onModelChange={(value) => selected.set(value)}
        />
      </View>
    </View>
  )
}

// Real AppKit uses the Mac's language preferences even with open({ locale }).
if (typeof host.params.locale === "string") setLocale(host.params.locale)
installTheme()
mount(PickerFixture)
