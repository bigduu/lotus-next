import { mount, Text, View, signal } from "nsh"
import { Projects } from "./Projects"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
function Fixture() {
  const preferences = createPreferences()
  const locales = ["zh-CN", "en-US", "zh-TW", "ja-JP", "fr-FR", "hi-IN"] as const
  const base = signal("http://127.0.0.1:19321"),
    visible = signal(true),
    path = signal(""),
    project = signal(""),
    selected = signal("root-1")
  const chat = {
    base,
    projectId: project,
    workspacePath: path,
    selected,
    list: () => [{ id: "root-1", title: "已知会话", project_id: "p1", created_at: "2026-01-01T00:00:00.000Z" }],
    features: () => ["work_session_binding", "worktree_root_validation"],
    connecting: () => false,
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
