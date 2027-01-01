import { createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js"
import { getBackendStorageScope } from "@services/api"
import { jianduMemoryApi, type JianduMemoryListItem, type JianduProjectContext } from "@services/memory/jianduMemoryApi"
import type { ProjectManifest } from "@services/project"
import { readAssignmentSessionAccess } from "@services/tickets/assignmentSessions"
import type { ProjectBoardPage, ProjectBoardTicket } from "@services/tickets/projectBoard"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { SubmissionReport } from "./SubmissionReport"
import type { OpenWorkSession } from "./WorkDetails"
import {
  artifactReference, checkScope, confirmProject, decision, memoryContext, projectFiles,
  readResult, ScopeChanged, sourceError, sourceKey, type SourceScope,
} from "./readProjectSources"

export interface SourceActions {
  sourceSession?: string | null
  sourceBirth?: string
  onPreviewSource?: (path: string) => void
  onReuseSource?: (reference: string) => boolean
}

interface SourceProps extends SourceActions {
  project: ProjectManifest
  page: ProjectBoardPage | null
  open: (ticket: string) => void
  onOpenSession?: OpenWorkSession
}

export function ProjectSources(props: SourceProps) {
  const text = createUiText()
  const [expanded, setExpanded] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [search, setSearch] = createSignal({ query: "" })
  const key = createMemo(() => JSON.stringify([sourceKey(props.project), props.sourceSession, props.sourceBirth]))
  const scope = createMemo(() => ({ key: key(), page: props.page, search: search() }))
  return <details class="min-w-0 text-xs text-muted-foreground open:w-full" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary class="w-fit cursor-pointer rounded py-1.5 hover:text-foreground">{text("project_sources_title")}</summary>
    <Show when={expanded()}>
      <p class="my-2 leading-5">{text("project_sources_hint")}</p>
      <form class="mb-2 flex min-w-0 gap-1" onSubmit={event => {
        event.preventDefault()
        setSearch({ query: query().trim() })
      }}>
        <input class="min-w-0 flex-1 rounded border bg-background px-2 text-base text-foreground" type="search"
          aria-label={text("project_sources_title")} maxlength={512} value={query()} onInput={event => setQuery(event.currentTarget.value)} />
        <Button type="submit" size="sm" variant="outline">{text("search_44ce7ae9")}</Button>
      </form>
      <Show when={scope()} keyed>{snapshot =>
        <SourceResults {...props} query={snapshot.search.query} current={() => scope() === snapshot && expanded()} />
      }</Show>
    </Show>
  </details>
}

type Result = { ticket: ProjectBoardTicket; record: Awaited<ReturnType<typeof readResult>> | null }

function SourceResults(props: SourceProps & { query: string; current: () => boolean }) {
  const text = createUiText()
  const lifetime = new AbortController()
  // The keyed parent replaces this result set on a new search, page or source identity.
  const { project, sourceSession, page, query } = untrack(() => ({
    project: props.project, sourceSession: props.sourceSession, page: props.page, query: props.query,
  }))
  const scope: SourceScope = { project, session: sourceSession ?? null,
    host: getBackendStorageScope(), signal: lifetime.signal }
  const matches = (value: string) => value.toLowerCase().includes(query.toLowerCase())
  const tickets = page?.data.project_id === scope.project.id ? page.data.rows.map(row => row.ticket)
    .filter(ticket => !ticket.archived && (ticket.accepted_submission || ticket.current_submission)
      && [ticket.id, ticket.contract.title, ticket.accepted_submission, ticket.current_submission].some(s => s && matches(s))) : null
  const [files, setFiles] = createSignal<string[]>()
  const [limit, setLimit] = createSignal(12)
  const [results, setResults] = createSignal<Result[]>([])
  const [memories, setMemories] = createSignal<JianduMemoryListItem[]>([])
  const [detail, setDetail] = createSignal<Awaited<ReturnType<typeof decision>>>()
  const [cursor, setCursor] = createSignal<string>()
  const [fileError, setFileError] = createSignal<ReturnType<typeof sourceError>>()
  const [memoryError, setMemoryError] = createSignal<ReturnType<typeof sourceError>>()
  const [error, setError] = createSignal<ReturnType<typeof sourceError> | "project_sources_draft">()
  const [reading, setReading] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const viewedVersions = new Map<string, string>()
  let context: JianduProjectContext | undefined
  onCleanup(() => lifetime.abort())

  const current = () => props.current() && !lifetime.signal.aborted && scope.host === getBackendStorageScope()
  const invalidate = (failure: unknown) => {
    setError(sourceError(failure))
    lifetime.abort()
  }
  const loadFiles = async () => {
    try {
      const names = await projectFiles(scope)
      if (current()) setFiles(names.filter(matches))
    } catch (failure) {
      if (current()) setFileError(sourceError(failure))
    }
  }
  const loadResults = async () => {
    if (!tickets || !page) return
    const batch = tickets.slice(results().length, results().length + 8)
    const next = await Promise.all(batch.map(async ticket => {
      try { return { ticket, record: await readResult(scope, page, ticket) } }
      catch { return { ticket, record: null } }
    }))
    if (current()) setResults(previous => [...previous, ...next])
  }
  const loadMemories = async () => {
    if (!scope.session) return
    try {
      context = await memoryContext(scope, context)
      const records = await jianduMemoryApi.queryProjectMemories(context, {
        query, cursor: cursor(), filters: { status: ["active"], type: ["project"] },
      })
      await memoryContext(scope, context)
      if (!current()) return
      setMemories(previous => [...new Map([...previous, ...records.items.filter(item =>
        item.status === "active" && item.type === "project")].map(item => [item.id, item])).values()])
      setCursor(records.nextCursor)
    } catch (failure) {
      if (current()) setMemoryError(sourceError(failure))
    }
  }
  const run = async (action: () => Promise<void>) => {
    if (!current() || busy()) return
    setBusy(true)
    setError(undefined)
    try {
      await confirmProject(scope)
      if (current()) await action()
    } catch (failure) {
      if (props.current()) invalidate(failure)
    } finally {
      setBusy(false)
    }
  }
  onSettled(() => {
    void run(async () => {
      await Promise.all([loadFiles(), loadResults(), loadMemories()])
      if (current()) setReading(false)
    })
  })
  const reuse = (resolve: () => Promise<string>) => (
    <Button type="button" variant="ghost" size="sm" disabled={busy() || !props.onReuseSource}
      onClick={() => void run(async () => {
        const reference = await resolve()
        await confirmProject(scope)
        if (current() && !props.onReuseSource?.(reference)) setError("project_sources_draft")
      })}>{text("project_sources_reuse")}</Button>
  )
  const more = (action: () => Promise<void>) => (
    <Button type="button" variant="ghost" size="sm" disabled={busy()} onClick={() => void run(action)}>{text("project_sources_more")}</Button>
  )
  const readFile = async (name: string) => {
    if (!(await projectFiles(scope)).includes(name)) throw new Error()
    // A new chat may use a different worktree from the main folder.
    const root = scope.project.project_path!
    const separator = /[\\/]$/.test(root) ? "" : root.includes("\\") ? "\\" : "/"
    return "@" + root + separator + name
  }
  const readMemory = async (id: string) => {
    if (!context) throw new ScopeChanged()
    const record = await decision(scope, context, id)
    const version = JSON.stringify([record.createdAt, record.updatedAt])
    if (memories().find(item => item.id === id)?.title !== record.title
      || viewedVersions.has(id) && viewedVersions.get(id) !== version) throw new ScopeChanged()
    viewedVersions.set(id, version)
    return record
  }
  const openSession = (session: NonNullable<NonNullable<Result["record"]>["session"]>) => run(async () => {
    if (!await props.onOpenSession?.(session.session_id, async () =>
      (await readAssignmentSessionAccess(session, scope.project.id, lifetime.signal, session.createdAt)).access === "accessible", current)
      && current()) throw new ScopeChanged()
  })
  const unavailable = () => <p>{text("project_sources_unavailable")}</p>
  const empty = () => <li>{text("project_sources_empty")}</li>

  return <div class="grid min-w-0 gap-3 pb-3 leading-5 wrap-anywhere" aria-busy={busy() ? "true" : "false"}>
    <Show when={error()}>{message => <p role="alert" class="text-destructive">{text(message())}</p>}</Show>
    <Show when={!error() || error() === "project_sources_draft"}>
      <Show when={reading()}><p role="status">{text("loading_4927a53b")}</p></Show>
      <section>
        <h3 class="font-medium text-foreground">{text("project_sources_files")}</h3>
        <Show when={fileError()}>{key => <p>{text(key())}</p>}</Show>
        <Show when={files()}>{names => <>
          <ul>
            <For each={names().slice(0, limit())} fallback={empty()}>{name =>
              <li data-source="file" class="flex min-w-0 flex-wrap items-center gap-x-2">
                <span class="min-w-0 flex-1 font-mono">{name}</span>
                <Show when={props.onPreviewSource}>
                  <button class="underline" disabled={busy()} onClick={() => void run(async () => {
                    await readFile(name)
                    if (current()) props.onPreviewSource?.(name)
                  })}>{text("preview_13d61fea")}</button>
                </Show>
                {reuse(() => readFile(name))}
              </li>}
            </For>
          </ul>
          <Show when={limit() < names().length}>{more(async () => { setLimit(n => n + 12) })}</Show>
        </>}</Show>
      </section>
      <section>
        <h3 class="font-medium text-foreground">{text("project_sources_results")}</h3>
        <Show when={tickets && page} fallback={unavailable()}>
          <ul>
            <For each={results()} keyed={item => item.ticket.id} fallback={!reading() && empty()}>{item =>
              <li class="space-y-1 py-1" data-source="ticket">
                <button class="text-start text-foreground underline" onClick={() => props.open(item().ticket.id)}>
                  {item().ticket.contract.title} · {item().ticket.id}
                </button>
                <Show when={item().record} fallback={unavailable()}>{record => <>
                  <p>{record().id} · v{item().ticket.generation}</p>
                  <Show when={record().session}>{session =>
                    <button class="underline" disabled={busy() || !props.onOpenSession} onClick={() => void openSession(session())}>
                      {session().session_id}
                    </button>
                  }</Show>
                  <Show when={record().hashes.length} fallback={unavailable()}>
                    <For each={record().hashes}>{hash =>
                      <div class="flex min-w-0 flex-wrap items-center gap-x-2">
                        <code title={hash}>{hash.slice(0, 12)}</code>
                        <SubmissionReport hash={hash} />
                        {reuse(() => artifactReference(scope, page!, item().ticket, hash))}
                      </div>}
                    </For>
                  </Show>
                </>}</Show>
              </li>}
            </For>
          </ul>
          <Show when={!reading() && results().length < (tickets?.length ?? 0)}>{more(loadResults)}</Show>
        </Show>
      </section>
      <section>
        <h3 class="font-medium text-foreground">{text("project_sources_decisions")}</h3>
        <Show when={scope.session} fallback={<p>{text("project_sources_session")}</p>}>
          <Show when={!memoryError()} fallback={<p>{text(memoryError() ?? "project_sources_unavailable")}</p>}>
            <ul>
              <For each={memories()} keyed={item => item.id} fallback={!reading() && empty()}>{item =>
                <li data-source="memory" class="py-1">
                  <p class="text-foreground">{item().title}</p>
                  <p>{item().summary}</p>
                  <button class="underline" disabled={busy()} onClick={() => void run(async () => {
                    const record = await readMemory(item().id)
                    checkScope(scope)
                    if (current()) setDetail(record)
                  })}>{text("project_sources_read")}</button>
                  {reuse(async () => {
                    const record = await readMemory(item().id)
                    return JSON.stringify({ project_id: scope.project.id, jiandu_memory_id: record.id, updated_at: record.updatedAt })
                  })}
                  <Show when={detail()?.id === item().id && detail()}>{record =>
                    <p class="whitespace-pre-wrap">{record().updatedAt} · {record().body}{record().bodyTruncated ? "…" : ""}</p>
                  }</Show>
                </li>}
              </For>
            </ul>
            <Show when={cursor()}>{more(loadMemories)}</Show>
          </Show>
        </Show>
      </section>
    </Show>
  </div>
}
