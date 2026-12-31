import { mount, signal, Storage, Text, View } from "nsh"
import { LinkDialog } from "../lotus-kit"
import { installTheme } from "../lotus-theme"

function Fixture() {
  const mode = signal(""), result = signal(""), busy = signal(false)
  void Storage.getItem("sample").then(value => mode.set(value ?? "direct"))
  const action = (name: string) => { result.set(name); busy.set(true) }
  return (
    <View class="flex-1 bg-background">
      <Text>{result()}</Text>
      <If when={!!mode()}>
        <LinkDialog title="打开外部链接?" description="即将访问外部网站。"
          address="https://github.com/example/engine/pull/7"
          copyLabel={mode() === "long" ? "Copier cette adresse dans le presse-papiers" : "复制链接"}
          externalLabel={mode() === "long" ? "Ouvrir ce lien dans le navigateur par défaut de cet ordinateur" : "使用默认浏览器打开"}
          openLabel="打开链接" internalLabel="在应用内打开"
          busy={busy()} onDismiss={() => mode.set("")} onCopy={() => action("Copied")}
          onExternal={() => action("External")} onInternal={mode() === "menu" ? () => action("Internal") : undefined} />
      </If>
    </View>
  )
}

installTheme()
mount(Fixture)
