import { hint, Icon } from "../lotus-kit"
import {
  batch,
  cleanup,
  computed,
  effect,
  keymap,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type ViewRef,
  type InputRef,
} from "nsh"
import { files, skills, insertCandidate, triggerAt, type Candidate } from "./ComposerCandidates"
import type { Conversation } from "./conversation"
import type { createDraftCompletion } from "./draftCompletion"

type Host = Conversation & {
  contextOpen?: () => boolean
  owner?: () => boolean
  workspacePath?: () => string
  projectId?: () => string
  features?: () => string[]
  skillIds?: { (): string[]; set: (next: string[]) => void }
  prompt?: () => string
  images?: { items: () => unknown[] }
}
function builtins(c: Host): Candidate[] {
  if (!c.selected()) return []
  const ordinary = c.selected() !== "bamboo-default-supervisor"
  const choices: Candidate[] = []
  function add(id: string, detail: string) {
    choices.push({ kind: "builtin", id, label: id, detail })
  }
  if (ordinary) {
    add("goal", "设置会话目标")
    add("compact", "压缩当前上下文")
    add("loop", "安排循环任务")
  }
  add("workflow", "查看工作流")
  if (c.features?.().includes("session_side_chat")) add("side", "围绕当前会话侧聊")
  return choices
}
export function createComposerSuggestions(c: Host, completion: ReturnType<typeof createDraftCompletion>) {
  const loadedFor = signal("")
  const cursor = signal(-1),
    index = signal(0),
    dismissed = signal(""),
    remote = signal<Candidate[]>([]),
    loading = signal(false),
    failed = signal(false)
  let input: InputRef | undefined, selectionEnd = -1
  const refs = new Map<string, ViewRef>()
  const key = (item: Candidate) => item.kind + "-" + item.id
  const workspace = () => (c.selected() ? (c.info()?.workspace ?? "") : (c.workspacePath?.() ?? ""))
  const owner = () => c.owner?.() === true
  const scope = computed(() => JSON.stringify([c.base(), c.selected(), c.projectId?.(), workspace(), owner(), c.editor?.visit()]))
  effect(() => { scope(); selectionEnd = -1 })
  const signature = computed(() => JSON.stringify([scope(), c.draft(), cursor()]))
  const trigger = computed(() => {
    if (
      c.localText?.() ||
      !c.base() ||
      c.contextOpen?.() ||
      !completion.focused() ||
      completion.composing() ||
      c.busy() ||
      c.retention?.editingBlocked() ||
      c.connecting() ||
      dismissed() === signature()
    )
      return null
    const marker = triggerAt(c.draft(), cursor())
    if (marker?.kind === "file" && (!workspace() || !owner())) return null
    return marker
  })
  const inventory = computed(() => {
    const kind = trigger()?.kind
    if (!kind || !owner() || (kind === "command" && !c.skillIds)) return ""
    return JSON.stringify([kind, scope()])
  })
  effect(() => {
    const value = inventory()
    const base = c.base(),
      root = workspace()
    loadedFor.set("")
    remote.set([])
    failed.set(false)
    loading.set(!!value)
    if (!value) return
    let current = true
    const query = untracked(() => trigger()?.kind)
    const load = query === "file" ? files(base, root) : skills(base)
    void load
      .then((rows) => {
        if (current && inventory() === value)
          batch(() => {
            remote.set(rows)
            loadedFor.set(value)
          })
      })
      .catch(() => {
        if (current) failed.set(true)
      })
      .finally(() => {
        if (current) loading.set(false)
      })
    cleanup(() => {
      current = false
    })
  })
  const entries = computed(() => {
    const marker = trigger()
    if (!marker) return []
    const loaded = loadedFor() === inventory() ? remote() : []
    const options = marker.kind === "file" ? loaded : [...builtins(c), ...loaded]
    const matches = options.filter((item) => {
      if (item.kind === "skill" && (c.running() || c.skillIds?.().includes(item.id))) return false
      return [item.id, item.label, item.detail].join(" ").toLowerCase().includes(marker.filter)
    })
    const exact = matches.find((m) => m.kind === "builtin" && m.id === marker.filter)
    return exact ? [exact] : matches.slice(0, 8)
  })
  const active = () => entries()[Math.min(index(), entries().length - 1)]
  const open = () => !!trigger() && !!(entries().length || loading() || failed() || trigger()?.kind === "file")
  effect(() => {
    const next = signature()
    if (dismissed() && dismissed() !== next) dismissed.set("")
    index.set(0)
  })
  function dismiss() {
    dismissed.set(signature())
  }
  function pick(item: Candidate | undefined) {
    const marker = trigger()
    if (!marker || !item || !entries().some((other) => key(other) === key(item))) return
    const inserted = insertCandidate(c.draft(), marker, item)
    if (item.kind === "skill") {
      if (!c.skillIds || c.running() || c.skillIds().includes(item.id)) return
      c.skillIds.set([...c.skillIds(), item.id])
    }
    batch(() => {
      c.draft.set(inserted.text)
      cursor.set(inserted.caret)
      completion.selection({ start: inserted.caret, end: inserted.caret })
      dismissed.set(JSON.stringify([scope(), inserted.text, inserted.caret]))
    })
    input?.focus()
    input?.setSelection(inserted.caret)
  }
  function submit() {
    if (completion.composing() || c.contextOpen?.()) return
    if (!open()) {
      void c.send()
      return
    }
    const row = active()
    if (!row) {
      dismiss()
      return
    }
    // An explicit, complete typed command uses the existing guarded submit path.
    if (row.kind === "builtin" && c.draft().toLowerCase() === "/" + row.id && row.id !== "loop") {
      dismiss()
      void c.send()
      return
    }
    pick(row)
  }
  function move(offset: number) {
    const list = entries()
    if (!list.length) return
    index.set((index() + offset + list.length) % list.length)
    const chosen = active()
    if (chosen) refs.get(key(chosen))?.reveal({ vertical: "nearest", animated: false })
  }
  effect(() => {
    completion.paused.set(open())
    if (!open()) return
    cleanup(
      keymap.bind(
        {
          up: () => move(-1),
          down: () => move(1),
          escape: dismiss,
          tab: () => pick(active()),
        },
        { when: "always", forFocus: true, overFocused: true },
      ),
    )
  })
  cleanup(() => {
    input = undefined
    completion.paused.set(false)
  })
  return {
    startEditor() {
      input = undefined
      cursor.set(-1)
      dismissed.set("")
      completion.reset()
    },
    entries,
    active,
    index,
    open,
    submit,
    pick,
    loading,
    failed,
    trigger,
    dismiss,
    key,
    refs,
    selectionEnd: () => selectionEnd,
    canInsert: () => !!input && !completion.composing(),
    insertPaths: (value: { at: number; caret: number; insert: string; text: string }) => {
      input?.focus()
      input?.setSelection(value.at)
      input?.insertText(value.insert)
      input?.setSelection(value.caret)
      selectionEnd = value.caret
      cursor.set(value.caret)
      completion.selection({ start: value.caret, end: value.caret })
      dismissed.set(JSON.stringify([scope(), value.text, value.caret]))
    },
    focus: () => {
      input?.focus()
      input?.setSelection(c.draft().length)
    },
    ref: (value: InputRef) => {
      input = value
      completion.ref(value)
    },
    selection: (e: { start: number; end: number }) => {
      selectionEnd = Math.max(e.start, e.end)
      cursor.set(e.start === e.end ? e.start : -1)
      completion.selection(e)
    },
  }
}
export function ComposerSuggestions(props: { model: ReturnType<typeof createComposerSuggestions> }) {
  const m = props.model
  return (
    <If when={m.open()}>
      <View testID="composer-suggestions" class="mx-1 mb-1 gap-1 rounded-xl border border-border bg-popover p-1">
        <Scroll class="shrink" style={{ maxHeight: Math.max(72, Math.min(240, windowSize().height * 0.3)) }}>
          <Each of={m.entries()} key={m.key}>
            {(row, index) => {
              const key = m.key(row())
              cleanup(() => m.refs.delete(key))
              return (
                <View
                  role="button"
                  accessible
                  focusable={false}
                  ref={(ref) => m.refs.set(key, ref)}
                  testID={"suggestion-" + index()}
                  accessibilityLabel={row().label}
                  accessibilityState={{ selected: m.active() === row() }}
                  class={
                    m.active() === row()
                      ? "h-8 flex-row items-center gap-2 rounded-lg bg-accent px-2"
                      : "h-8 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent"
                  }
                  tooltip={row().kind === "file" ? hint(row().id) : undefined}
                  onPress={() => m.pick(row())}
                >
                  <Icon name={row().kind === "file" ? "page" : row().kind === "skill" ? "blocks" : "stars"} size={14} />
                  <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                    {(row().kind === "file" ? "@" : "/") + row().label}
                  </Text>
                  <If when={row().kind !== "file"}>
                    <Text class="text-xs text-muted-foreground">{row().detail}</Text>
                  </If>
                  <If when={m.active() === row()}>
                    <Text class="text-xs text-muted-foreground">Tab</Text>
                  </If>
                </View>
              )
            }}
          </Each>
          <If when={!m.entries().length}>
            <Text class="px-2 py-1 text-xs text-muted-foreground">
              {m.loading() ? "正在读取…" : m.failed() ? "暂时无法读取候选项，按 Esc 关闭" : "没有匹配的文件"}
            </Text>
          </If>
        </Scroll>
      </View>
    </If>
  )
}
