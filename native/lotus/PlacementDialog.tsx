import { cleanup, computed, signal, View, Text } from "nsh"
import { Input } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import type { Conversation } from "./conversation"
import {
  normalizeLabel,
  originOf,
  readPlacement,
  writePlacement,
  type Placement,
  type Origin,
  type PlacementKind,
} from "./SessionPlacement"

export function PlacementDialog(props: {
  chat: Conversation
  origin: Origin
  kind: PlacementKind
  title: string
  close: () => void
}) {
  const c = props.chat,
    origin = props.origin,
    kind = props.kind
  const section = kind === "section",
    label = section ? "项目分组" : "分类",
    empty = section ? "未分组" : "未分类"
  const observed = signal<Placement | null>(null),
    choice = signal(""),
    draft = signal(""),
    status = signal(""),
    loading = signal(false),
    saving = signal(false),
    undo = signal<{ previous: string | null; etag: string } | null>(null)
  let alive = true
  cleanup(() => {
    alive = false
  })
  const active = () =>
    alive &&
    origin.base === c.base() &&
    c
      .list()
      .some((item) => item.id === origin.session && JSON.stringify(originOf(c.base(), item)) === JSON.stringify(origin))
  const disabled = () => !active() || loading() || saving() || c.busy() || c.connecting()
  const options = computed(() => [
    { value: "none", label: empty },
    { value: "new", label: "新建" + label },
    ...(observed()?.options ?? []).map((o) => ({ ...o, value: "saved:" + o.value })),
  ])
  const create = () => (choice() === "new" ? normalizeLabel(draft()) : null)
  const selected = () => (choice().startsWith("saved:") ? choice().slice(6) : null)
  const invalid = () =>
    choice() === "new" &&
    (!create() || (section && observed()?.options.some((o) => o.label.toLowerCase() === create()?.toLowerCase())))
  const changed = () => !!observed() && !invalid() && (create() ?? selected()) !== observed()?.current
  async function load(message = "") {
    loading.set(true)
    observed.set(null)
    status.set("")
    try {
      const result = await readPlacement(origin, kind, active)
      if (!active()) return
      observed.set(result)
      choice.set(result.current ? "saved:" + result.current : "none")
      draft.set("")
      status.set(message)
    } catch {
      if (active()) status.set("无法读取当前" + label + "，请确认权限后重试。")
    } finally {
      if (alive) loading.set(false)
    }
  }
  async function save(revert = false) {
    const before = observed(),
      last = undo()
    if (disabled() || !before || (revert ? !last || before.etag !== last.etag : !changed())) return
    const value = revert ? last!.previous : selected()
    saving.set(true)
    c.busy.set(true)
    undo.set(null)
    try {
      const restoreName = revert && value && !before.options.some((o) => o.value === value) ? value : null
      await writePlacement(before, restoreName ? null : value, revert ? restoreName : create(), active)
      if (active()) {
        await load(revert ? "已撤销" : "已保存")
        const saved = observed()
        if (
          !section &&
          !revert &&
          saved &&
          saved.current !== before.current &&
          BigInt(saved.etag.slice(1, -1)) === BigInt(before.etag.slice(1, -1)) + 1n
        )
          undo.set({ previous: before.current, etag: saved.etag })
        if (active() && c.selected() === origin.session)
          (c as Conversation & { refreshCurrent?: () => void }).refreshCurrent?.()
        else if (active()) await c.refreshList()
      }
    } catch {
      if (active()) await load("保存未确认，已重新核对当前状态。")
    } finally {
      c.busy.set(false)
      if (alive) saving.set(false)
    }
  }
  void load()
  return (
    <Modal
      title={"移动到" + label}
      compact
      action={saving() ? "保存中…" : changed() ? "保存" : "完成"}
      disabled={disabled() || !!invalid()}
      cancel={() => {
        if (!saving()) props.close()
      }}
      confirm={() => {
        if (changed()) void save()
        else props.close()
      }}
    >
      <Text class="truncate text-sm text-foreground">{props.title}</Text>
      <If when={!!observed()}>
        <Text class="text-xs text-muted-foreground">
          {(observed()?.project?.name ? observed()?.project?.name + " · " : "") +
            "当前" +
            label +
            " · " +
            (observed()?.options.find((o) => o.value === observed()?.current)?.label ?? empty)}
        </Text>
        <SelectField
          id="placement-choice"
          label={"选择" + label}
          value={choice()}
          options={options()}
          searchable
          disabled={disabled()}
          onChange={(v) => choice.set(v)}
        />
        <If when={choice() === "new"}>
          <Input
            testID="placement-name"
            class="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
            accessibilityLabel={label + "名称"}
            placeholder="输入名称，最多 80 个字符"
            value={draft()}
            onChange={(e) => draft.set(e.value)}
            readonly={disabled()}
          />
        </If>
        <If when={invalid() && !!draft()}>
          <Text class="text-xs text-destructive">请检查名称长度、重复或无效字符。</Text>
        </If>
      </If>
      <If when={!!status() || loading()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-xs text-muted-foreground">{loading() ? "读取中…" : status()}</Text>
          <If when={!observed() && !loading()}>
            <Button id="placement-retry" label="重新读取" compact disabled={disabled()} onPress={() => void load()} />
          </If>
          <If when={!!undo()}>
            <Button id="placement-undo" label="撤销" compact disabled={disabled()} onPress={() => void save(true)} />
          </If>
        </View>
      </If>
    </Modal>
  )
}
