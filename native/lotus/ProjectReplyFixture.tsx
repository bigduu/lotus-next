import { cleanup, keymap, mount, signal, Text, View, Scroll } from "nsh"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { projectClient, type ProjectManifest } from "./ProjectService"
import { ProjectWork } from "./ProjectWork"

// One client can be shared with other project panels while a reply is in flight.
function Fixture() {
  createPreferences()
  const origin = "http://127.0.0.1:19367"
  const api = projectClient(origin, () => true), project = signal<ProjectManifest | null>(null)
  const locked = signal(false), denied = signal(false)
  void api.owner().then(() => api.manifest("alpha")).then(p => project.set(p))
  // Another panel can check the shared owner while this one has a modal reply.
  cleanup(keymap.bind({
    "mod+j": () => { void api.owner().catch(() => denied.set(true)) },
  }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 bg-background">
      <If when={denied()}><Text testID="revoked">Revoked</Text></If>
      <Scroll class="flex-1">
        <If when={!!project()}>
          <ProjectWork project={project()!} api={api} origin={origin} sessionId="manager"
            allowBind={false} initialTicketId="win-test" locked={locked()} lock={locked.set} />
        </If>
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
