import { createMemo, createSignal, For, Show, useContext, untrack } from "solid-js"
import type { Message } from "@shared/types/chatMessages"
import type { SessionFileChangeGroup } from "@/lib/sessionFileChanges"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"
import { DiffBody } from "../../../ui/DiffBody"
import { FileReviewContext } from "../../../chat/history/fileReviewContext"
import { turnCommands } from "../activity/evidence"
import type { MarkdownText } from "../../text"
import { InlineDiff, readInlineDiff } from "./InlineDiff"

type Entry = {
  id: string
  label: string
  group?: SessionFileChangeGroup
  git?: string
}

/** Keep plain standalone invocations. Never interpret a command or fetch a path. */
export function gitEntries(sources: Message[][]): Entry[] {
  return turnCommands(sources).flatMap(run => {
    const label = run.command.trim()
    if (run.truncated || run.exitCode !== 0 || run.state !== "completed" ||
      !/^git[ \t]+diff(?:[ \t]+[a-zA-Z0-9._/@,:=+^~-]+)*$/.test(label) ||
      !run.output.startsWith("diff --git ") || run.output.includes("\x1b")) return []
    return [{ id: run.id, label, git: run.output }]
  })
}

type Directory = { folders: Map<string, Directory>; files: Entry[] }

function directory(): Directory {
  return { folders: new Map(), files: [] }
}

function asTree(entries: Entry[]) {
  const root = directory()
  for (const entry of entries) {
    const parts = entry.label.split("/")
    let folder = root
    // Preserve deeper prefixes in the leaf. Bound the nested disclosure depth.
    const depth = Math.min(parts.length - 1, 8)
    for (let i = 0; i < depth; i++) {
      const name = parts[i] || "/"
      if (!folder.folders.has(name)) folder.folders.set(name, directory())
      folder = folder.folders.get(name)!
    }
    folder.files.push({ ...entry, label: parts.slice(depth).join("/") })
  }
  return root
}

type BranchProps = {
  node: Directory
  open: string
  select: (id: string) => void
}

function Entries(props: BranchProps) {
  return <>
    <For each={Array.from(props.node.folders)} keyed={pair => pair[0]}>{pair =>
      <details class="lv-folder" open>
        <summary>{pair()[0]}</summary>
        <div><Entries node={pair()[1]} open={props.open} select={props.select} /></div>
      </details>}
    </For>
    <For each={props.node.files} keyed={entry => entry.id}>{entry =>
      <button type="button" class="lv-file" title={entry().group?.filePath ?? entry().label}
        aria-expanded={props.open === entry().id ? "true" : "false"} onClick={() => props.select(entry().id)}>
        <bdi>{entry().label}</bdi>
        <Show when={entry().group}>{group =>
          <span><span class="text-green-700 dark:text-green-400">+{group().addedLines}</span>
            {" "}<span class="text-red-700 dark:text-red-400">−{group().removedLines}</span></span>}
        </Show>
      </button>}
    </For>
  </>
}

// Bound DOM work even if a tool returns a very large patch. Never cut a line in half.
function displayPatch(entry: Entry) {
  const body = entry.group ? entry.group.changes.map(({ payload }) => {
    // The recorded file already has a workspace-relative caption. Remove
    // only Bamboo's matching path headers. Keep rename and Git metadata.
    const header = "--- a/" + payload.file_path + "\n+++ b/" + payload.file_path + "\n"
    const patch = payload.diff.unified
    return patch.startsWith(header) ? patch.slice(header.length) : patch
  }) : [entry.git!]
  const patches: string[] = []
  let remaining = 600
  let chars = 65536
  for (const raw of body) {
    const lines = raw.slice(0, chars).split("\n", remaining)
    if (raw.length > chars) lines.pop()
    const patch = lines.join("\n")
    if (patch.trim()) patches.push(patch)
    if (patch.length !== raw.length) return { patches, truncated: true }
    remaining -= lines.length
    chars -= patch.length
  }
  return { patches, truncated: entry.group?.truncated }
}

export function Changes(props: {
  groups: SessionFileChangeGroup[]
  compact?: boolean
  workspace?: string
  git?: Entry[]
  tree: boolean
  split?: boolean
  text: MarkdownText
}) {
  const review = useContext(FileReviewContext)
  const [split, setSplit] = createSignal(untrack(() => !!props.split))
  const [wrap, setWrap] = createSignal(true)
  const [selected, select] = createSignal<string>()
  const [limit, setLimit] = createSignal(40)
  const entries = createMemo<Entry[]>(() => props.git ?? props.groups.map(group => ({
    id: group.id, label: displayFileChangePath(group.filePath, "relative", props.workspace), group,
  })))
  const directoryView = createMemo(() => {
    const files = entries().slice(0, limit())
    return props.tree ? asTree(files) : { folders: new Map<string, Directory>(), files }
  })
  const current = createMemo(() => selected() === undefined && !props.tree
    ? entries()[0] : entries().find(entry => entry.id === selected()))
  const toggle = (id: string) => select(current()?.id === id ? "" : id)
  const patch = createMemo(() => current() ? displayPatch(current()!) : null)
  const inline = createMemo(() => {
    if (!props.compact || props.tree || entries().length !== 1) return null
    const group = current()?.group
    const data = patch()
    if (!group || group.changes.length !== 1 || group.addedLines !== 1 || group.removedLines !== 1 ||
      !data || data.truncated || data.patches.length !== 1) return null
    const diff = readInlineDiff(data.patches[0])
    return diff && { diff, path: current()!.label }
  })
  const detail = () => (
    <Show when={current()}>{entry =>
      <div class="lv-detail">
        <div class="lv-controls">
          <bdi title={entry().group?.filePath}>{entry().label}</bdi>
          <button type="button" aria-pressed={!split() ? "true" : "false"} onClick={() => setSplit(false)}>{props.text("unified_a1108b48")}</button>
          <button type="button" aria-pressed={split() ? "true" : "false"} onClick={() => setSplit(true)}>{props.text("side_by_side_872790ee")}</button>
          <button type="button" aria-pressed={wrap() ? "true" : "false"} onClick={() => setWrap(value => !value)}>{props.text("wrap_bd609a8e")}</button>
          <Show when={review && entry().group}>{group =>
            <button type="button" aria-label={props.text("view_in_review_93af0688", { v0: entry().label })}
              onClick={() => review?.(group().changes[0].payload)}>{props.text("ui_review_open")}</button>}
          </Show>
        </div>
        <div class="lv-patch" role="group" aria-label={entry().label} tabindex={0}>
          <For each={patch()?.patches} keyed={false}>{(value, index) =>
            <div>
              <Show when={(patch()?.patches.length ?? 0) > 1}>
                <span>{index + 1} / {patch()?.patches.length}</span>
              </Show>
              <DiffBody path={entry().label} value={value()} headers split={split()} wrap={wrap()} />
            </div>}
          </For>
          <Show when={!patch()?.patches.length && !patch()?.truncated}>{props.text("ui_review_only_text")}</Show>
          <Show when={patch()?.truncated}><span role="status">{props.text("truncated_4fb9aa6e")}</span></Show>
        </div>
      </div>}
    </Show>
  )
  const files = () => <Show when={entries().length} fallback={
    <span role="status">{props.text(props.git ? "ui_review_no_git" : "ui_review_no_files")}</span>
  }>
    <div class="lv-files">
      <Entries node={directoryView()} open={current()?.id ?? ""} select={toggle} />
      <Show when={entries().length > limit()}>
        <button type="button" onClick={() => setLimit(value => value + 40)}>{props.text("ui_review_show_more")}</button>
      </Show>
    </div>
    {detail()}
  </Show>
  return <Show when={inline()} fallback={files()}>{data =>
    <InlineDiff data={data().diff} path={data().path} text={props.text}>
      {detail()}
    </InlineDiff>}
  </Show>
}
