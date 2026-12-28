import { Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, FileDiff, Search } from "@lucide/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"
import type { SessionFileChangeGroup } from "@/lib/sessionFileChanges"
import { createUiText } from "../../shell/uiText"
import "./file-browser.css"

export const FILE_PREVIEW_SIZE = 5

export function ChangeCounts(props: { added: number; removed: number }) {
  return <span class="inspector-delta">
    <span>{props.added ? "+" + props.added : "–"}</span>
    <span>{props.removed ? "−" + props.removed : "–"}</span>
  </span>
}

export function FileBrowser(props: {
  sessionId: string | null
  groups: readonly SessionFileChangeGroup[]
  workspace?: string | null
  selectedId?: string
  onSelect?: (id: string, changeId?: string) => void
  reviewed?: (group: SessionFileChangeGroup) => boolean
  pageSize?: number
  request?: number
  compact?: boolean
}) {
  const text = createUiText()
  const limit = () => props.pageSize ?? FILE_PREVIEW_SIZE
  const searchable = createMemo(() => props.groups.length > limit())
  const [query, setQuery] = createSignal(() => {
    void props.sessionId
    void props.request
    void searchable()
    return ""
  })
  const [unseen, setUnseen] = createSignal(() => {
    void props.sessionId
    void props.request
    return false
  })
  const term = createMemo(() => query().trim().toLowerCase().replaceAll("\\", "/"))
  const matchingEdit = (group: SessionFileChangeGroup) => {
    const key = term()
    if (!key || group.filePath.toLowerCase().includes(key)) return
    return group.changes.findLast(({ source }) => source && (source.title.toLowerCase().includes(key)
      || source.sessionId.toLowerCase().includes(key)))
  }
  const select = (group: SessionFileChangeGroup) => {
    const edit = matchingEdit(group)
    if (edit) props.onSelect?.(group.id, edit.id)
    else props.onSelect?.(group.id)
  }
  const results = createMemo(() => {
    if (!searchable()) return props.groups
    const key = term()
    return props.groups.filter(group => {
      if (unseen() && props.reviewed?.(group)) return false
      return !key || group.filePath.toLowerCase().includes(key) || matchingEdit(group)
    }).reverse()
  })
  const [pageAnchorId, setPageAnchorId] = createSignal(() => {
    void props.sessionId
    void props.request
    return query() || unseen() ? undefined : props.selectedId
  })
  const start = createMemo(() => {
    const id = pageAnchorId()
    const index = id ? results().findIndex(group => group.id === id) : -1
    return Math.floor(Math.max(0, index) / limit()) * limit()
  })
  const rows = createMemo(() => results().slice(start(), start() + limit()))
  return <div class="file-browser" data-compact={props.compact ? "" : undefined}>
    <Show when={searchable()}>
      <div class="file-search">
        <label class="workbench-search">
          <Search aria-hidden="true" />
          <input type="search" aria-label={text("review_search_changes")} placeholder={text("review_search_changes")}
            value={query()} onInput={e => setQuery(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === "Escape" && query()) { e.stopPropagation(); e.preventDefault(); setQuery("") }
              if (e.key === "Enter" && !e.isComposing && rows().length) select(rows()[0])
            }} />
        </label>
        <Show when={props.reviewed}>
          <button type="button" aria-pressed={unseen() ? "true" : "false"} onClick={() => setUnseen(value => !value)}>
            {text("review_unseen")}
          </button>
        </Show>
      </div>
    </Show>
    <For each={rows()} keyed={group => group.id} fallback={
      <p role="status" class="py-4 text-center text-xs text-muted-foreground">{text("review_no_matches")}</p>
    }>{group => {
      const path = createMemo(() => displayFileChangePath(group().filePath, "relative", props.workspace ?? undefined))
      const name = () => path().slice(path().lastIndexOf("/") + 1)
      const parent = () => path().includes("/") ? path().slice(0, path().lastIndexOf("/")) || "/" : ""
      const extension = () => name().match(/\.([a-z0-9]{1,4})$/i)?.[1]
      const hint = createMemo(() => {
        const match = matchingEdit(group())
        const source = (match ?? group().changes.at(-1))?.source
        const title = source?.title || source?.sessionId
        return (match ? [title, parent()] : [parent(), title]).filter(Boolean).join(" · ")
      })
      return <button type="button" class="inspector-file" disabled={!props.onSelect}
        data-file-id={group().id} aria-current={group().id === props.selectedId ? "true" : undefined}
        onClick={() => select(group())} title={text("view_in_review_93af0688", { v0: path() })}>
        <span class="inspector-file-type">
          <Show when={props.reviewed?.(group())} fallback={
            <Show when={extension()} fallback={<FileDiff aria-hidden="true" />}>{suffix => <span aria-hidden="true">{suffix()}</span>}</Show>
          }><Check aria-label={text("review_seen")} /></Show>
        </span>
        <span class="inspector-file-name" title={group().filePath}>
          <span class="truncate">{name()}</span>
          <Show when={hint()}>{folder => <small class="truncate" title={folder()}>{folder()}</small>}</Show>
        </span>
        <Show when={group().changes.length > 1}>
          <small>{text("count_changes", { count: group().changes.length })}</small>
        </Show>
        <ChangeCounts added={group().addedLines} removed={group().removedLines} />
      </button>
    }}</For>
    <Show when={searchable() && results().length}>
      <ChangePager start={start()} total={results().length} size={limit()} onJump={offset => setPageAnchorId(results()[offset].id)} />
    </Show>
  </div>
}

export function ChangePager(props: {
  start: number
  total: number
  size: number
  edits?: boolean
  onJump: (offset: number) => void
}) {
  const text = createUiText()
  const last = () => Math.floor((props.total - 1) / props.size) * props.size
  const firstLabel = () => text(props.edits ? "review_oldest_changes" : "review_first_page")
  const lastLabel = () => text(props.edits ? "review_latest_changes" : "review_last_page")
  const end = () => Math.min(props.start + props.size, props.total)
  return <div role="group" aria-label={text(props.edits ? "count_changes" : "count_files", { count: props.total })}
    class={props.edits ? "file-pager px-2" : "file-pager"}>
    <span role="status">{props.start + 1}<Show when={props.start + 1 !== end()}>–{end()}</Show> / {props.total}</span>
    <Show when={props.total > props.size}>
      <button type="button" aria-label={firstLabel()} title={firstLabel()}
        disabled={!props.start} onClick={() => props.onJump(0)}><ChevronsLeft /></button>
      <button type="button" aria-label={text("subagent_previous_page")} title={text("subagent_previous_page")}
        disabled={!props.start} onClick={() => props.onJump(props.start - props.size)}><ChevronLeft /></button>
      <button type="button" aria-label={text("subagent_next_page")} title={text("subagent_next_page")}
        disabled={props.start >= last()} onClick={() => props.onJump(props.start + props.size)}><ChevronRight /></button>
      <button type="button" aria-label={lastLabel()} title={lastLabel()}
        disabled={props.start >= last()} onClick={() => props.onJump(last())}><ChevronsRight /></button>
    </Show>
  </div>
}
