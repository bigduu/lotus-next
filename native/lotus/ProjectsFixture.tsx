import { cleanup, keymap, mount, Text, View, signal } from "nsh"
import { Projects } from "./Projects"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { signIn } from "./Transport"

function Fixture() {
  const preferences = createPreferences()
  const locales = ["zh-CN", "en-US", "zh-TW", "ja-JP", "fr-FR", "hi-IN"] as const
  const base = signal("http://127.0.0.1:19321"),
    visible = signal(true),
    path = signal(""),
    project = signal(""),
    selected = signal("root-1")
  const login = signal("initial")
  let rollback: (() => void) | undefined
  async function replace(other = false) {
    rollback = await signIn(other ? "http://127.0.0.1:19322" : base(), { remote: false, method: "device", secret: "" })
    login.set(other ? "other" : "replaced")
  }
  // Another pane can replace the account while this one is showing a modal.
  cleanup(keymap.bind({ "mod+i": () => void replace() }, { when: "always", overFocused: true }))
  const chat = {
    base,
    projectId: project,
    workspacePath: path,
    selected,
    list: () => [{ id: "root-1", title: "已知会话", project_id: "p1", created_at: "2026-01-01T00:00:00.000Z" }],
    features: () => ["work_session_binding", "worktree_root_validation"],
    connecting: () => false,
    owner: () => true,
    online: () => !!selected(),
    busy: () => false,
    select: selected.set,
    setWorkspace: (id: string, folder: string) => {
      selected.set("")
      project.set(id)
      path.set(folder)
    },
    panel: { set: () => visible.set(false) },
  }
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row gap-2">
        <View testID="new-chat" onPress={() => selected.set("")}><Text>New</Text></View>
        <View testID="replace-login" onPress={() => void replace()}><Text>Login</Text></View>
        <View testID="other-login" onPress={() => void replace(true)}><Text>Other</Text></View>
        <View testID="undo-login" onPress={() => { rollback?.(); login.set("restored") }}><Text>Undo</Text></View>
        <Text>{login()}</Text>
      </View>
      <View
        testID="locale"
        onPress={() =>
          preferences.change({ locale: locales[(locales.indexOf(preferences.prefs().locale) + 1) % locales.length] })
        }
      >
        <Text>{preferences.prefs().locale}</Text>
      </View>
      <If when={visible()} else={<Text>{"chat " + (selected() || project() + " " + path())}</Text>}>
        <Projects chat={chat} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
