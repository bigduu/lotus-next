import {
  cleanup,
  computed,
  effect,
  keymap,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type InputRef,
  type ViewRef,
} from "nsh"
import { TextField } from "../lotus-kit"
import type { Member } from "./DiscussionService"

const normalize = (value: string) => value.normalize("NFKC").toLowerCase()
export function mentionAt(value: string, caret: number) {
  if (caret < 0 || caret > value.length) return
  const prefix = value.slice(0, caret)
  const start = Math.max(prefix.lastIndexOf("@"), prefix.lastIndexOf("＠"))
  if (start < 0 || /[A-Za-z0-9._%+@＠/\\-]/.test(prefix[start - 1] ?? "")) return
  const query = prefix.slice(start + 1)
  if (query.length > 96 || /[\n\r]/.test(query)) return
  return { start, caret, query: normalize(query.trim()) }
}

interface InputProps {
  id: string
  value: string
  label: string
  placeholder: string
  readonly: boolean
  members: Member[]
  selected: string[]
  multiple: boolean
  onChange: (text: string, ids: string[]) => void
  send: () => void
}

export function DiscussionInput(p: InputProps) {
  let ref: InputRef | undefined
  const caret = signal(-1),
    index = signal(0),
    focused = signal(false),
    composing = signal(false)
  const query = computed(() =>
    p.readonly || !focused() || composing() || p.selected.length >= 24 ? undefined : mentionAt(p.value, caret()),
  )
  const items = computed(() => {
    const current = query()
    return current
      ? p.members.filter(
          (m) => !p.selected.includes(m.id) && [m.name, m.role].some((v) => normalize(v).includes(current.query)),
        )
      : []
  })
  const refs = new Map<string, ViewRef>()
  const active = () => items()[Math.min(index(), items().length - 1)]
  function move(delta: number) {
    if (!items().length) return
    index.set((index() + items().length + delta) % items().length)
    const item = active()
    if (item) refs.get(item.id)?.reveal({ vertical: "nearest", animated: false })
  }
  function choose(member?: Member) {
    const match = query()
    if (!match || !member || !items().some((item) => item.id === member.id)) return
    const value = p.value.slice(0, match.start) + p.value.slice(match.caret)
    caret.set(-1)
    p.onChange(value, p.multiple ? [...p.selected, member.id] : [member.id])
    ref?.focus()
    ref?.setSelection(match.start)
  }
  effect(() => {
    if (!items().length) return
    cleanup(
      keymap.bind(
        { up: () => move(-1), down: () => move(1), escape: () => caret.set(-1), tab: () => choose(active()) },
        { when: "always", forFocus: true, overFocused: true },
      ),
    )
  })
  return (
    <>
      <If when={!!items().length}>
        <Scroll
          class="shrink rounded-xl border border-border bg-popover p-1"
          style={{ maxHeight: Math.max(50, Math.min(156, windowSize().height / 4)) }}
        >
          <Each of={items()} key={(m) => m.id}>
            {(member) => {
              const id = member().id
              cleanup(() => refs.delete(id))
              return (
                <View
                  role="option"
                  focusable={false}
                  accessible
                  accessibilityLabel={"@" + member().name}
                  accessibilityState={{ selected: active()?.id === id }}
                  testID={p.id + "-suggest-" + id}
                  ref={(view) => refs.set(id, view)}
                  onPress={() => choose(member())}
                  class={
                    active()?.id === id
                      ? "h-8 flex-row items-center gap-2 rounded-lg bg-accent px-2"
                      : "h-8 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent"
                  }
                >
                  <Text class="text-sm font-medium text-foreground">{"@" + member().name}</Text>
                  <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{member().role}</Text>
                </View>
              )
            }}
          </Each>
        </Scroll>
      </If>
      <TextField
        testID={p.id}
        ref={(v) => {
          ref = v
        }}
        multiline
        submitBehavior="submit"
        readonly={p.readonly}
        accessibilityLabel={p.label}
        placeholder={p.placeholder}
        value={p.value}
        variant="plain"
        class="h-16"
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onSelectionChange={(e) => {
          caret.set(e.start === e.end ? e.start : -1)
          index.set(0)
        }}
        onCompositionChange={(e) => composing.set(e.composing)}
        onSubmit={() => {
          if (composing() || p.readonly) return
          if (items().length) choose(active())
          else p.send()
        }}
        onChange={(e) => {
          if (!p.readonly && e.value !== p.value) {
            p.onChange(e.value, p.selected)
            caret.set(e.value.length)
            index.set(0)
          }
        }}
      />
    </>
  )
}
