import { effect, signal, Text, untracked, View, type JSX } from "nsh"
import { Button } from "../lotus-kit"
import { projectText } from "./locales/project"
import { text } from "./preferences"
import { watchAuthorization } from "./Transport"

// Keep this boundary outside temporary connection, role and focus changes.
// A replacement login ends the whole visit, including dialogs and pending
// selections. Restoring the old login must not restore its previous intent.
export function ProjectAccount(props: {
  origin: string
  id?: string
  available?: boolean
  back?(): void
  render(): JSX.Element
}) {
  // Wait for the first verified visit. Keep watching it through temporary
  // gaps even when the corresponding panel has no visible content.
  const available = () => props.available !== false
  let authorized = untracked(available) ? watchAuthorization(props.origin) : undefined
  const open = signal(authorized ? untracked(authorized) : false)
  effect(() => {
    if (!authorized) {
      if (!available()) return
      authorized = watchAuthorization(props.origin)
      open.set(authorized())
    } else if (open() && !authorized()) open.set(false)
  })
  function reconnect() {
    if (!available() || open()) return
    authorized = watchAuthorization(props.origin)
    if (authorized()) open.set(true)
  }
  return (
    <If when={available()}>
      <If when={open()} else={
        <View class={props.back ? "mx-auto w-full max-w-[520px] gap-3 p-4" : "gap-2"}>
          <Text class="text-sm text-muted-foreground">{projectText("forbidden")}</Text>
          <Button id={props.id ?? "project-reconnect"} label={text("mcp_reconnect")} onPress={reconnect} />
          <If when={!!props.back}>
            <Button id="projects-back" label={projectText("backChat")} onPress={() => props.back?.()} />
          </If>
        </View>
      }>
        {props.render()}
      </If>
    </If>
  )
}
