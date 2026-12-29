import { Check, ChevronRight, Columns2, CornerDownLeft, FileDiff, GitBranch, Rows3, WrapText } from "@lucide/solid"
import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { reviewExcerpt } from "@/lib/chat/reviewExcerpt"
import { displayFileChangePath } from "@/lib/chat/fileChangePresentation"
import { summarizeSessionFileChangeGroups, type SessionFileChangeGroup } from "@/lib/sessionFileChanges"
import { DiffBody } from "../ui/DiffBody"
import { cn } from "@/lib/utils"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { ChangePager, FileBrowser } from "./review/FileBrowser"

export { DiffBody }

const CHANGES_PER_PAGE = 10
const MAX_INLINE_FILES = 8

type FileSelection = { id: string; changeId?: string; request?: number }

function FileChanges(props: {
  group: SessionFileChangeGroup
  workspace?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: () => void
  selected: boolean
  selection?: FileSelection
  single: boolean
  reviewed: boolean
  onToggleReviewed: () => void
  onDiscuss?: () => void
}) {
  const text = createUiText()
  const [wide, setWide] = createSignal(false)
  const [compare, setCompare] = createSignal(false)
  const [wrapLines, setWrapLines] = createSignal(false)
  const [mode, setMode] = createSignal<"before" | "after" | "diff">("after")
  const excerpt = createMemo(() => props.open ? reviewExcerpt(props.group) : null)
  const preview = () => mode() !== "diff" && excerpt()
  const sample = () => mode() === "before" ? excerpt()?.before : excerpt()?.after
  const path = () => displayFileChangePath(props.group.filePath, "relative", props.workspace)
  const extension = () => path().match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase()
  const [anchor, setAnchor] = createSignal<string | undefined>(() => props.selection?.changeId)
  const start = createMemo(() => {
    const changes = props.group.changes
    const id = anchor()
    const index = id ? changes.findIndex(change => change.id === id) : -1
    return Math.floor(Math.max(0, index < 0 ? changes.length - 1 : index) / CHANGES_PER_PAGE) * CHANGES_PER_PAGE
  })
  const visibleChanges = createMemo(() => props.group.changes.slice(start(), start() + CHANGES_PER_PAGE))
  let scroll: HTMLDivElement | undefined
  const goToPage = (offset: number) => {
    const changes = props.group.changes
    setAnchor(offset + CHANGES_PER_PAGE >= changes.length ? undefined : changes[offset].id)
    if (scroll) scroll.scrollTop = 0
  }
  let details!: HTMLDetailsElement

  onSettled(() => {
    const check = () => { setWide(details.getBoundingClientRect().width >= 720) }
    check()
    const resize = new ResizeObserver(check)
    resize.observe(details)
    return () => resize.disconnect()
  })
  createEffect(wide, (value) => { if (!value) setCompare(false) })
  createEffect(() => props.open && props.selection?.changeId && props.selection, selection => {
    if (!selection) return
    const frame = requestAnimationFrame(() => {
      scroll?.querySelector("section[aria-current=true]")?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  })
  createEffect(() => props.single ? undefined : props.selection?.request, (request) => {
    if (request === undefined) return
    untrack(() => props.onOpenChange(true))
    const frame = requestAnimationFrame(() => details.scrollIntoView({ block: "start" }))
    return () => cancelAnimationFrame(frame)
  })

  return (
    <details ref={(element) => { details = element }} open={props.open}
      onToggle={(event) => props.onOpenChange(event.currentTarget.open)}
      class={cn("scroll-mt-3 overflow-clip rounded-xl border", props.selected && "border-[color:var(--workspace-accent,var(--primary))]")}>
      <summary aria-current={props.selected ? "true" : undefined} onClick={() => { if (!details.open) props.onSelect() }}
        class="sticky top-0 z-20 flex cursor-pointer select-none items-center gap-2 bg-sidebar px-3 py-2.5 text-[13px] font-medium hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" class="file-disclosure size-3.5 shrink-0" />
        <Show when={props.reviewed} fallback={
          <Show when={extension()} fallback={<FileDiff class="size-3.5 shrink-0 text-muted-foreground" />}>
            <span aria-hidden="true" class="text-[10px] font-semibold text-blue-600 dark:text-blue-400">{extension()}</span>
          </Show>
        }>
          <Check class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-label={text("review_seen")} />
        </Show>
        <span class="min-w-0 flex-1 truncate text-left" dir="rtl" title={props.group.filePath}><bdi dir="ltr">{path()}</bdi></span>
        <Show when={props.group.changes.length > 1}>
          <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {text("count_changes", { count: props.group.changes.length })}
          </span>
        </Show>
        <Show when={props.group.truncated}>
          <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{text("truncated_4fb9aa6e")}</span>
        </Show>
        <span class="shrink-0 font-mono text-xs font-normal">
          <span class="text-emerald-700 dark:text-emerald-400">+{props.group.addedLines}</span>{" "}
          <span class="text-red-600 dark:text-red-400">−{props.group.removedLines}</span>
        </span>
      </summary>
      <Show when={props.open}>
        <div>
          <div data-review-modes="" class="flex flex-wrap items-center gap-1 bg-muted/30 px-2 py-1">
            <Show when={excerpt()}>
              <For each={["before", "after", "diff"] as const}>{item =>
                <Button size="sm" variant={mode() === item ? "secondary" : "ghost"} class="h-7 px-2 text-xs"
                  aria-pressed={mode() === item ? "true" : "false"} onClick={() => setMode(item)}>
                  {text(item === "before" ? "review_before" : item === "after" ? "review_after" : "review_code")}
                </Button>
              }</For>
            </Show>
            <Show when={!preview()}>
              <Button size="sm" variant={compare() ? "ghost" : "secondary"} class="h-7 px-2 text-xs"
                aria-pressed={compare() ? "false" : "true"} onClick={() => setCompare(false)}>
                <Rows3 class="size-3.5" />{text("unified_a1108b48")}
              </Button>
              <Button size="sm" variant={compare() ? "secondary" : "ghost"} class="h-7 px-2 text-xs"
                aria-pressed={compare() ? "true" : "false"} disabled={!wide()} onClick={() => setCompare(true)}
                title={wide() ? text("side_by_side_872790ee") : text("expand_the_panel_to_compare_side_by_side_e4c4ced4")}>
                <Columns2 class="size-3.5" />{text("compare_e182fb40")}
              </Button>
              <div class="flex-1" />
              <Button size="sm" variant={wrapLines() ? "secondary" : "ghost"} class="h-7 px-2 text-xs"
                aria-pressed={wrapLines() ? "true" : "false"} onClick={() => setWrapLines((value) => !value)}>
                <WrapText class="size-3.5" />{text("wrap_bd609a8e")}
              </Button>
            </Show>
          </div>
          <Show when={props.group.changes.length > CHANGES_PER_PAGE}>
            <ChangePager edits start={start()} total={props.group.changes.length} size={CHANGES_PER_PAGE} onJump={goToPage} />
          </Show>
          <div ref={element => { scroll = element }} style={{ "max-height": "min(50dvh, 32rem)" }} class="space-y-2 overflow-y-auto focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_[role=row]]:leading-6"
            data-review-scroll tabindex={0} role="group" aria-label={path()}>
            <For each={visibleChanges()} keyed={(change) => change.id}>{(change, index) => (
              <section aria-label={text("change_1d9f6496", { v0: path(), v1: start() + index() + 1 })}
                aria-current={props.selection?.changeId === change().id ? "true" : undefined}
                class="aria-[current=true]:border-s-2 aria-[current=true]:border-[color:var(--workspace-accent,var(--primary))]">
                <Show when={props.group.changes.length > 1 || change().source}>
                  <div class="flex items-center gap-2 bg-muted/30 px-2.5 py-1 text-[10px] text-muted-foreground">
                    <Show when={props.group.changes.length > 1}>
                      <span>{start() + index() + 1} / {props.group.changes.length}</span>
                      <span>{change().payload.operation}</span>
                    </Show>
                    <Show when={change().source}>
                      {(source) => <span class="min-w-0 truncate">{text("review_subagent_change_source", { title: source().title })}</span>}
                    </Show>
                  </div>
                </Show>
                <Show when={preview()} fallback={
                  <DiffBody value={change().payload.diff.unified} path={path()} wrap={wrapLines()} split={compare()} />
                }>{value =>
                  <div class="p-3 text-sm">
                    <div class="mb-2 text-xs text-muted-foreground">{text("review_excerpt")}</div>
                    <Show when={value().kind !== "text"} fallback={
                      <div class="whitespace-pre-wrap break-words leading-relaxed">{sample()}</div>
                    }>
                      <div class="flex min-h-24 items-center justify-center gap-3 rounded-lg bg-muted p-4">
                        <Show when={value().kind === "color"}>
                          <span class="size-10 shrink-0 rounded-lg border" style={{ "background-color": sample() }} />
                        </Show>
                        <span class={value().kind === "button" ? "min-w-0 break-words rounded-lg border bg-background px-4 py-2 shadow-xs" : "font-mono"}>{sample()}</span>
                      </div>
                    </Show>
                  </div>
                }</Show>
              </section>
            )}</For>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-1 px-1.5 py-1">
            <Show when={props.onDiscuss}>
              <Button size="sm" variant="ghost" class="text-xs text-[color:var(--workspace-accent,var(--primary))]" onClick={() => props.onDiscuss?.()}>
                <CornerDownLeft class="size-3.5" />{text("review_discuss")}
              </Button>
            </Show>
            <Show when={!props.group.truncated}>
              <Button size="sm" variant={props.reviewed ? "secondary" : "ghost"} class="review-mark ml-auto text-xs"
                aria-pressed={props.reviewed ? "true" : "false"} onClick={props.onToggleReviewed}>
                <Check class={cn("size-3.5", props.reviewed && "text-green-700 dark:text-green-400")} />{text(props.reviewed ? "review_seen" : "review_mark")}
              </Button>
            </Show>
          </div>
        </div>
      </Show>
    </details>
  )
}

export function ReviewPane(props: {
  sessionId: string | null
  seen?: Map<string, SessionFileChangeGroup>
  onDiscuss?: (id: string, group: SessionFileChangeGroup) => void
  groups: readonly SessionFileChangeGroup[]
  targetFile?: string | null
  targetChange?: string
  request?: number
  incomplete?: boolean
  workspace?: string | null
  historyStatus?: string
  status?: JSX.Element
}) {
  const text = createUiText()
  const summary = createMemo(() => summarizeSessionFileChangeGroups(props.groups))
  const local = new Map<string, SessionFileChangeGroup>()
  const [revision, setRevision] = createSignal(0)
  const seen = () => props.seen ?? local
  const key = (group: SessionFileChangeGroup) => JSON.stringify([props.sessionId, group.id])
  // History and live events can rebuild a group or amend the same tool call.
  // Only keep a mark for the exact set of edits the user saw.
  const reviewed = (group: SessionFileChangeGroup) => {
    revision()
    const saved = seen().get(key(group))
    return !!saved && !group.truncated && saved.changes.length === group.changes.length
      && saved.changes.every((entry, i) => entry.id === group.changes[i].id
        && entry.payload.diff.unified === group.changes[i].payload.diff.unified)
  }
  const count = createMemo(() => props.groups.filter(reviewed).length)
  const toggle = (group: SessionFileChangeGroup) => {
    if (reviewed(group)) seen().delete(key(group))
    else seen().set(key(group), group)
    setRevision(value => value + 1)
  }
  const browse = createMemo(() => props.groups.length > MAX_INLINE_FILES)
  const fileListId = createUniqueId()
  const [showFiles, setShowFiles] = createSignal(() => {
    void props.sessionId
    void props.request
    return !props.targetFile
  })
  const [selection, choose] = createSignal<FileSelection | undefined>(() => {
    void props.sessionId
    const request = props.request ?? 0
    return props.targetFile ? { id: props.targetFile, changeId: props.targetChange, request } : undefined
  })
  const defaultId = createMemo(() => {
    if (!browse() || !props.sessionId) return
    void props.request
    return untrack(() => props.groups.at(-1)?.id)
  })
  const target = createMemo(() => {
    const id = selection()?.id
    return id ? props.groups.find(group => group.id === id || group.filePath === id) : undefined
  })
  const visibleGroups = createMemo(() => {
    if (!browse()) return props.groups
    return [target() ?? props.groups.find(group => group.id === defaultId()) ?? props.groups.at(-1)!]
  })
  const selectedId = createMemo(() => browse() ? visibleGroups()[0].id : target()?.id)
  const populatedSession = createMemo(() => props.groups.length ? props.sessionId : null)
  // A history refresh must not reset disclosures the user has already changed.
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(() => {
    if (!populatedSession()) return new Set<string>()
    if (browse()) {
      void props.request
      return new Set([selectedId()!])
    }
    return untrack(() => new Set([selectedId() ?? props.groups.at(-1)!.id]))
  })
  const setOpen = (id: string, open: boolean) => setExpanded(current => {
    if (current.has(id) === open) return current
    const next = new Set(current)
    if (open) next.add(id)
    else next.delete(id)
    return next
  })
  const anyOpen = createMemo(() => props.groups.some(group => expanded().has(group.id)))
  const toggleAll = () => setExpanded(new Set(anyOpen() ? [] : props.groups.map(group => group.id)))
  return (
    <Show when={props.sessionId} keyed fallback={
      <div class="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {text("open_a_session_to_view_changes_7de76304")}
      </div>
    }>
      <Show when={props.groups.length} fallback={
        <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
          <FileDiff class="size-6 opacity-60" />
          {props.status}
          {props.historyStatus || (!props.incomplete && text("this_session_has_no_file_changes_to_review_yet_062e5342"))}
        </div>
      }>
        <div class="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-5 pb-8 sm:px-5">
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <h2 class="font-semibold">{text("file_changes_4d016b2f")}</h2>
            <span aria-hidden="true" class="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">{summary().fileCount}</span>
            <Show when={!browse()} fallback={
              <Button size="sm" variant="ghost" class="ml-auto text-xs" aria-controls={fileListId}
                aria-expanded={showFiles() ? "true" : "false"} onClick={() => setShowFiles(value => !value)}>
                {text(showFiles() ? "review_hide_files" : "review_switch_file")}
                <ChevronRight class={cn("size-3.5", showFiles() && "rotate-90")} aria-hidden="true" />
              </Button>
            }>
              <Button size="sm" variant="ghost" class="ml-auto px-1.5 text-xs text-muted-foreground" onClick={toggleAll}>
                {text(anyOpen() ? "review_collapse_all" : "review_expand_all")}
              </Button>
            </Show>
          </div>
          <div class="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Show when={props.workspace}>{workspace => <>
              <GitBranch class="size-3.5 shrink-0" aria-hidden="true" />
              <span class="max-w-1/3 truncate" title={workspace()}>{displayFileChangePath(workspace(), "basename")}</span>
              <span aria-hidden="true">/</span>
            </>}</Show>
            <span>{text("count_files", { count: summary().fileCount })} · {text("count_changes", { count: summary().editCount })}</span>
            <Show when={count()}>
              <span>{text("review_seen")} {count()} / {summary().fileCount}</span>
            </Show>
            <span class="ml-auto shrink-0 font-mono">
              <span class="text-emerald-700 dark:text-emerald-400">+{summary().addedLines}</span>{" "}
              <span class="text-red-600 dark:text-red-400">−{summary().removedLines}</span>
            </span>
          </div>
          <Show when={props.historyStatus}>
            <p role="status" class="mb-3 text-xs text-muted-foreground">{props.historyStatus}</p>
          </Show>
          {props.status}
          <div class="space-y-4">
            <Show when={browse()}>
              <div id={fileListId} hidden={!showFiles()}>
                <FileBrowser groups={props.groups} workspace={props.workspace} sessionId={props.sessionId}
                  compact pageSize={4} selectedId={selectedId()} reviewed={reviewed} request={props.request}
                  onSelect={(id, changeId) => { choose({ id, changeId }); setOpen(id, true) }} />
              </div>
            </Show>
            <For each={visibleGroups()} keyed={group => group.id}>{(group) => (
              <FileChanges group={group()} workspace={props.workspace ?? undefined}
                reviewed={reviewed(group())} onToggleReviewed={() => toggle(group())}
                onDiscuss={props.onDiscuss ? () => { if (props.sessionId) props.onDiscuss?.(props.sessionId, group()) } : undefined}
                open={expanded().has(group().id)} onOpenChange={open => setOpen(group().id, open)}
                onSelect={() => choose({ id: group().id })} selected={selectedId() === group().id}
                single={browse()} selection={target()?.id === group().id ? selection() : undefined} />
            )}</For>
          </div>
        </div>
      </Show>
    </Show>
  )
}
