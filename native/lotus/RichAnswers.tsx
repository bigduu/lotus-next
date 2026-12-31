import { signal, Text, View, type JSX } from "nsh"
import { Button, typography, type MarkdownProps } from "../lotus-kit"
import type { AnswerLayout, TaskBlock } from "../../src/solid/markdown/answerLayout"
import type { ComposedBlock } from "../../src/solid/markdown/library/v4/model"
import type { Value } from "../../src/solid/markdown/library/v5/types"
import { answerDocument } from "./AnswerDocument"
import { Flow, JsxControl, layoutControls } from "./AnswerControls"
import { AnswerTable, answerEdits, type AnswerEdits } from "./AnswerData"
import { taskProjection } from "./AnswerTasks"
import { text as tr } from "./preferences"
import type { Conversation } from "./conversation"

function hasTasks(node: TaskBlock | ComposedBlock): boolean {
  return "children" in node ? node.children.some(hasTasks) : "source" in node && node.source === "session.tasks"
}

function JsonView(p: { id: string; chat: Conversation; layout: AnswerLayout; edits: AnswerEdits }) {
  const layout = p.layout
  if (layout.version === 1) return <AnswerTable id={p.id} table={layout.data} />
  const tasks = taskProjection(p.chat)
  const showTasks = layout.version === 2 || layout.blocks.some(hasTasks)
  const render = layoutControls(layout.version === 4 ? layout.blocks : [], tasks, p.edits)
  return (
    <View class="gap-2">
      <If when={showTasks}>{tasks.header(p.id)}</If>
      <Flow count={layout.blocks.length} render={i => render(layout.blocks[i], p.id + "-" + i)} />
    </View>
  )
}

function Region(p: { id: string; fallback: () => JSX.Element; children: JSX.Element }) {
  const source = signal(false)
  return (
    <View class="w-full min-w-0 gap-2 rounded-xl border border-border bg-card p-3">
      <View class="flex-row flex-wrap items-center gap-2">
        <Text class={typography.muted}>{tr("jsx_local")}</Text>
        <Button compact id={p.id + "-source"} label={tr(source() ? "collapse_afd4b783" : "comparison_source")}
          onPress={() => source.set(!source())} />
      </View>
      {p.children}
      <If when={source()}>{p.fallback()}</If>
    </View>
  )
}

// A lifetime key, independent of normal status polling. Never share values across
// sessions, replaced Root instances, outgoing drafts or a changed message body.
export function answerScope(chat: Conversation) {
  const current = chat.info(), info = current ?? chat.interruptedSession?.()
  if (!info || (!current && !info.birth && !info.created)) return ""
  return JSON.stringify([chat.base(), chat.selected(), info.birth, info.created, info.rootMode?.epoch,
    info.projectId, info.workspace, chat.owner(), chat.connecting(), chat.localText()])
}

let nextDocument = 0
export function richAnswers(chat: Conversation, id: string, raw: string, images: boolean, scope: string): MarkdownProps["enhanced"] {
  const parsed = answerDocument(raw, images)
  if (!parsed) return
  const { document, regions, jsx } = parsed
  const current = () => !!chat.info() && chat.sessionAccess?.() !== false && scope === answerScope(chat)
  const edits = answerEdits(current)
  const trees = signal(jsx?.initial ?? []), warning = signal(false)
  const prefix = "lotus-answer-" + ++nextDocument + "-"
  for (const block of document.blocks) {
    if (block.type === "codeBlock" && block.id && regions.has(block.id)) block.id = prefix + block.id
  }
  function update(key: string, value?: Value) {
    if (!current()) return
    const next = jsx?.dispatch(key, value)
    warning.set(!next)
    if (next) trees.set(next)
  }
  return {
    document,
    render(block, fallback) {
      if (!block.id?.startsWith(prefix)) return fallback()
      const key = block.id.slice(prefix.length), entry = regions.get(key)
      const name = id + "-" + key
      if (!entry || (entry.version === 5 && !jsx)) return (
        <View class="gap-1">
          <Text class={typography.muted} testID={name + "-unavailable"}>{tr("jsx_unavailable")}</Text>
          {fallback()}
        </View>
      )
      if (entry.version === 5) return (
        <Region id={name} fallback={fallback}>
          <JsxControl id={name} node={trees()[entry.index]} update={update} />
          <If when={warning()}><Text class={typography.muted}>{tr("ui_value_unavailable")}</Text></If>
        </Region>
      )
      return (
        <Region id={name} fallback={fallback}>
          <JsonView id={name} layout={entry} chat={chat} edits={edits} />
        </Region>
      )
    },
  }
}
