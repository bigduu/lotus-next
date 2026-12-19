import { mount, Scroll, setColorScheme, signal, Text, token, View, windowSize } from "nsh"
import { focusRing, Icon, IconButton, Segments, SelectField, type Glyph } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { Charts } from "./Charts"
import { Controls, Form } from "./Controls"
import { Dialogs, Menus } from "./Overlays"
import { Icons, RichText } from "./Content"

const pages = [
  { value: "controls", label: "基础控件", icon: "tune", group: "交互" },
  { value: "menus", label: "菜单与浮层", icon: "list", group: "交互" },
  { value: "dialogs", label: "对话框", icon: "panel", group: "交互" },
  { value: "form", label: "表单布局", icon: "board", group: "交互" },
  { value: "icons", label: "图标", icon: "blocks", group: "内容" },
  { value: "markdown", label: "富文本", icon: "page", group: "内容" },
  { value: "charts", label: "图表", icon: "chart", group: "内容" },
] as const

type Page = (typeof pages)[number]["value"]
const appearance: { value: string; label: string; icon: Glyph }[] = [
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
  { value: "system", label: "系统", icon: "monitor" },
]
const compact = () => windowSize().width < 760

function App() {
  const page = signal<Page>("controls")
  const theme = signal("system")
  const revision = signal(0)
  return (
    <View class="h-full w-full flex-1 bg-background">
      <View
        class={
          compact()
            ? "h-14 flex-row items-center justify-between border-b border-border px-3"
            : "h-16 flex-row items-center justify-between border-b border-border px-6"
        }
      >
        <View class="flex-row items-center gap-2">
          <Icon name="brand" size={26} color={token("foreground")} />
          <If when={windowSize().width >= 360}>
            <Text class="text-lg font-semibold text-foreground">Lotus Kit</Text>
          </If>
        </View>
        <Segments
          id="theme"
          value={theme()}
          options={windowSize().width >= 460 ? appearance : appearance.map(({ value, label }) => ({ value, label }))}
          change={(value) => {
            if (value === "light" || value === "dark" || value === "system") {
              theme.set(value)
              setColorScheme(value)
            }
          }}
        />
      </View>
      <View class={compact() ? "min-h-0 flex-1" : "min-h-0 flex-1 flex-row"}>
        <If
          when={compact()}
          else={
            <Scroll class="w-[214px] shrink-0 border-r border-border bg-sidebar">
              <View class="gap-6 px-3 py-6">
                <Each of={["交互", "内容"]} key={(group) => group}>
                  {(group) => (
                    <View class="gap-1">
                      <Text class="px-3 pb-1 text-xs font-medium text-muted-foreground">{group()}</Text>
                      <Each of={pages.filter((entry) => entry.group === group())} key={(entry) => entry.value}>
                        {(entry) => (
                          <View
                            role="button"
                            accessible
                            focusable
                            testID={"page-" + entry().value}
                            accessibilityLabel={entry().label}
                            accessibilityState={{ selected: page() === entry().value }}
                            class="h-10 flex-row items-center gap-2.5 rounded-[10px] px-3 hover:bg-accent"
                            style={{ backgroundColor: page() === entry().value ? token("accent") : undefined }}
                            focusVisibleStyle={focusRing()}
                            onPress={() => page.set(entry().value)}
                          >
                            <Icon
                              name={entry().icon}
                              color={token(page() === entry().value ? "foreground" : "muted-foreground")}
                            />
                            <Text
                              class={
                                page() === entry().value
                                  ? "text-sm font-semibold text-foreground"
                                  : "text-sm text-foreground"
                              }
                            >
                              {entry().label}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          }
        >
          <View class="border-b border-border bg-sidebar px-3 py-2">
            <SelectField
              id="page-picker"
              compact
              searchable
              label="组件分类"
              options={pages}
              value={page()}
              onChange={(value) => {
                const entry = pages.find((item) => item.value === value)
                if (entry) page.set(entry.value)
              }}
            />
          </View>
        </If>
        <Each of={[page() + "-" + revision()]} key={(key) => key}>
          {() => (
            <Scroll testID="examples" class="min-h-0 min-w-0 flex-1">
              <View class={compact() ? "w-full gap-4 px-4 py-5" : "mx-auto w-full max-w-[872px] gap-5 px-10 py-9"}>
                <View class="flex-row items-center justify-between">
                  <Text class="text-2xl font-semibold text-foreground">
                    {pages.find((p) => p.value === page())?.label}
                  </Text>
                  <IconButton
                    id="reset-demo"
                    label="重置当前示例"
                    icon="reset"
                    onPress={() => revision.set(revision() + 1)}
                  />
                </View>
                <If when={page() === "controls"}>
                  <Controls />
                </If>
                <If when={page() === "menus"}>
                  <Menus />
                </If>
                <If when={page() === "dialogs"}>
                  <Dialogs />
                </If>
                <If when={page() === "form"}>
                  <Form />
                </If>
                <If when={page() === "icons"}>
                  <Icons />
                </If>
                <If when={page() === "markdown"}>
                  <RichText />
                </If>
                <If when={page() === "charts"}>
                  <Charts />
                </If>
              </View>
            </Scroll>
          )}
        </Each>
      </View>
    </View>
  )
}

installTheme()
mount(App)
