import { computed, signal, Text, token, View } from "nsh"
import { Card, focusRing, glyphNames, Icon, Markdown, Segments, TextField, typography, type Glyph } from "../lotus-kit"
import { Example } from "./Example"

export function Icons() {
  const query = signal("")
  const size = signal("20")
  const selected = signal<Glyph>("brand")
  const filtered = computed(() =>
    glyphNames.filter((name) => name.toLowerCase().includes(query().trim().toLowerCase())),
  )
  return (
    <View class="gap-4">
      <View class="flex-row flex-wrap items-center gap-3">
        <View class="min-w-[168px] grow">
          <TextField
            testID="icon-search"
            variant="compact"
            accessibilityLabel="搜索图标"
            placeholder="按名称搜索图标"
            value={query()}
            onChange={(e) => query.set(e.value)}
          />
        </View>
        <Segments
          id="size"
          value={size()}
          change={size.set}
          compact
          options={["16", "20", "24"].map((value) => ({ value, label: value + " pt" }))}
        />
      </View>
      <Card>
        <View class="flex-row items-center gap-3">
          <Icon name={selected()} size={Number(size())} color={token("foreground")} />
          <Text class="min-w-0 flex-1 font-mono text-sm text-foreground">{selected()}</Text>
          <Text class={typography.muted}>{filtered().length + " / " + glyphNames.length}</Text>
        </View>
      </Card>
      <View class="flex-row flex-wrap gap-2">
        <Each of={filtered()} key={(name) => name}>
          {(name) => (
            <View
              role="button"
              accessible
              focusable
              testID={"glyph-" + name()}
              accessibilityLabel={name()}
              accessibilityState={{ selected: name() === selected() }}
              focusVisibleStyle={focusRing()}
              onPress={() => selected.set(name())}
              class="h-[76px] w-[104px] items-center justify-center gap-2 rounded-xl hover:bg-accent"
              style={{ backgroundColor: selected() === name() ? token("accent") : undefined }}
            >
              <Icon name={name()} size={Number(size())} color={token("foreground")} />
              <Text class={typography.muted}>{name()}</Text>
            </View>
          )}
        </Each>
        <If when={!filtered().length}>
          <Text class={typography.muted}>没有匹配的图标</Text>
        </If>
      </View>
    </View>
  )
}

const initial = '## Lotus Kit\n\n编辑 **Markdown** 即可预览。\n\n```tsx\n<Icon name="brand" />\n```'
export function RichText() {
  const source = signal(initial)
  const link = signal("")
  return (
    <View class="gap-5">
      <Example title="源码" components="TextField">
        <TextField
          testID="source"
          accessibilityLabel="Markdown 源码"
          variant="textarea"
          class="h-40 font-mono"
          value={source()}
          onChange={(e) => {
            source.set(e.value)
            link.set("")
          }}
        />
      </Example>
      <Example title="预览" components="Markdown">
        <Markdown id="rendered" content={source()} onLink={link.set} />
        <If when={!!link()}>
          <Text class={typography.muted}>{"已选择链接 · " + link()}</Text>
        </If>
      </Example>
    </View>
  )
}
