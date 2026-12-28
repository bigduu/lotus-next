import { observeSettings } from "@services/config/settingsChanges"
import { createMemo, createSignal, For, Match, onSettled, Show, Switch as Conditions, untrack } from "solid-js"
import { Plus, RefreshCw, Search, X } from "@lucide/solid"
import { mcpService, ServerStatus, type McpActionResponse, type McpServer, type McpServerConfig } from "@services/mcp"
import { isMcpImportReflected, McpImportFailure, mcpIdsKey, previewMcpImport } from "@services/mcp/importConfig"
import type { McpImportRequest } from "@services/mcp/types"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { McpImportDialog, type McpImportCompletion } from "./McpImportDialog"
import { McpServerFormDialog, type McpFormMode } from "./McpServerFormDialog"
import { McpSkillSettings } from "./McpSkillSettings"
import { McpAppRow } from "./McpAppRow"
import {
  acknowledgedEdit, canReconnect, connection, editMatches, initializationRejected, matchesFilter,
  UnconfirmedEdit, type AppAction, type AppFilter, type AppTab,
} from "./mcpState"
import "./mcp.css"

const filters = ["all", "ready", "attention", "off"] as const
type Notice = { kind: "added"; name: string } | { kind: "disabled"; server: McpServer }
const POLL_MS = 10_000
type Inventory = { servers: McpServer[]; confirmed: boolean; revision: number }
type Form = { mode: McpFormMode; initial: McpServerConfig | null }
let mutationInFlight = false

// The server may serialize its environment map in a different key order.
function reconnectConfig(config: McpServerConfig) {
  const transport = config.transport
  if (transport.type !== "stdio") return JSON.stringify(config)
  const env = Object.keys(transport.env).sort().map((key) => [key, transport.env[key]])
  return JSON.stringify({ ...config, transport: { ...transport, env } })
}

function confirmedMutation(id: string, result: McpActionResponse) {
  if (result?.server_id !== id || result.error) throw new Error("Unconfirmed MCP server mutation")
}

export function SettingsMcp(props: { headingId?: string }) {
  const text = createUiText()
  const [inventory, setInventory] = createSignal<Inventory>({ servers: [], confirmed: false, revision: 0 })
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal<string | null>(null)
  const [checkingEdit, setCheckingEdit] = createSignal<string | null>(null)
  const [edits, setEdits] = createSignal<ReturnType<typeof acknowledgedEdit>[]>([])
  const [form, setForm] = createSignal<Form | null>(null)
  const [deleting, setDeleting] = createSignal<McpServer | null>(null)
  const [deleteBusy, setDeleteBusy] = createSignal(false)
  const [deleteError, setDeleteError] = createSignal<string | null>(null)
  const [rejection, setRejection] = createSignal<{ id: string; message: string } | null>(null)
  const [pending, setPending] = createSignal<{ id: string; action: AppAction } | null>(null)
  const [expanded, setExpanded] = createSignal<{ id: string; tab: AppTab } | null>(null)
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal<AppFilter>("all")
  const [notice, setNotice] = createSignal<Notice | null>(null)
  let noticeTimer: number | undefined
  let page: HTMLDivElement | undefined
  const [toolsVersion, setToolsVersion] = createSignal(0)
  const [importOpen, setImportOpen] = createSignal(false)
  const [writing, setWriting] = createSignal(false)
  let addTrigger: HTMLButtonElement | undefined
  let readGeneration = 0
  let readInFlight: number | null = null
  let mounted = true

  const ids = () => inventory().servers.map((server) => server.id)
  const locked = () => writing() || !inventory().confirmed
  const counts = createMemo(() => {
    const current = inventory()
    const totals = { all: current.servers.length, ready: 0, attention: 0, off: 0, tools: 0, failed: 0 }
    for (const server of current.servers) {
      const state = connection(server, current.confirmed)
      if (state === ServerStatus.Ready) {
        totals.ready++
        totals.tools += server.runtime?.tool_count ?? 0
      } else if (state === "off") totals.off++
      else if (matchesFilter(state, "attention")) {
        totals.attention++
        if (state === ServerStatus.Error) totals.failed++
      }
    }
    return totals
  })
  const filterLabel = (key: AppFilter) => {
    if (key === "ready") return text("mcp_connected")
    if (key === "off") return text("mcp_disabled")
    if (key === "attention") return text(counts().failed && counts().failed === counts().attention ? "mcp_failed" : "mcp_attention")
    return text("mcp_all")
  }
  const visible = createMemo(() => {
    const needle = query().trim().toLowerCase()
    return inventory().servers.filter((server) =>
      matchesFilter(connection(server, inventory().confirmed), filter()) &&
      (!needle || server.id.toLowerCase().includes(needle) || server.name.toLowerCase().includes(needle)))
  })
  const clearFilters = () => { setFilter("all"); setQuery("") }
  const notify = (value: Notice) => {
    window.clearTimeout(noticeTimer)
    setNotice(value)
    noticeTimer = window.setTimeout(() => setNotice(null), 8000)
  }
  const reload = async (silent = false): Promise<McpServer[] | null> => {
    const generation = ++readGeneration
    readInFlight = generation
    try {
      const list = await mcpService.getServers()
      if (!mounted || generation !== readGeneration) return null
      setEdits((pending) => pending.filter((edit) => !editMatches(edit, list)))
      // Keep a confirmed rejection visible across silent polls until this row changes.
      const rejected = rejection()
      if (rejected) {
        const before = inventory().servers.find((app) => app.id === rejected.id)
        const after = list.find((app) => app.id === rejected.id)
        if (!silent || !before || !after || before.enabled !== after.enabled ||
          connection(before, true) !== connection(after, true) ||
          reconnectConfig(before.config) !== reconnectConfig(after.config)) setRejection(null)
      }
      setInventory((previous) => ({
        servers: list,
        confirmed: true,
        revision: previous.revision + Number(!previous.confirmed ||
          mcpIdsKey(previous.servers.map((server) => server.id)) !== mcpIdsKey(list.map((server) => server.id))),
      }))
      if (!list.some((entry) => entry.id === expanded()?.id)) setExpanded(null)
      setError(null)
      return list
    } catch {
      if (!mounted || generation !== readGeneration) return null
      setRejection(null)
      setInventory((previous) => ({ ...previous, confirmed: false, revision: previous.revision + 1 }))
      if (!edits().length && (!silent || inventory().servers.length)) setError(text("the_mcp_server_list_could_not_be_confirmed_refresh_and__b682cec6"))
      return null
    } finally {
      if (generation === readInFlight) readInFlight = null
      if (mounted && generation === readGeneration) setLoading(false)
    }
  }

  onSettled(() => {
    void reload()
    const stop = observeSettings(({ type, section }) => {
      if (section && section !== "mcp") return
      if (type === "config.invalid") setError(text("settings_invalid_file"))
      else if (!mutationInFlight) void reload(true)
    })
    // Tool connectivity also changes without a file write.
    const timer = window.setInterval(() => {
      if (!mutationInFlight && readInFlight === null) void reload(true)
    }, POLL_MS)
    return () => {
      mounted = false
      ++readGeneration
      stop()
      window.clearInterval(timer)
      window.clearTimeout(noticeTimer)
    }
  })

  const takeMutation = () => {
    if (mutationInFlight || !mounted) return false
    setNotice(null)
    setRejection(null)
    mutationInFlight = true
    ++readGeneration
    setWriting(true)
    return true
  }
  const finishMutation = () => {
    mutationInFlight = false
    if (mounted) setWriting(false)
  }
  const refreshVisibleTools = (serverIds: string[]) => {
    const view = expanded()
    if (mounted && view?.tab === "tools" && serverIds.includes(view.id)) setToolsVersion((v) => v + 1)
  }

  const submitImport = async (request: McpImportRequest, expectedIds: string[]): Promise<McpImportCompletion> => {
    if (!takeMutation()) throw new McpImportFailure("busy")
    try {
      if (request.mode === "replace") {
        const current = await reload(true)
        if (!current) throw new McpImportFailure("list_unavailable")
        if (mcpIdsKey(current.map((server) => server.id)) !== mcpIdsKey(expectedIds)) throw new McpImportFailure("list_changed")
      }
      if (!mounted) throw new McpImportFailure("list_unavailable")
      const result = await mcpService.importServers(request)
      const list = await reload(true)
      clearFilters()
      refreshVisibleTools(result.server_ids)
      return { result, refreshed: list !== null }
    } catch (failure) {
      throw failure instanceof McpImportFailure ? failure : new McpImportFailure("uncertain")
    } finally {
      finishMutation()
    }
  }

  const reconcileImport = async (request: McpImportRequest, expectedIds: string[]): Promise<McpImportCompletion> => {
    if (!takeMutation()) throw new McpImportFailure("busy")
    try {
      const current = await reload(true)
      if (!current) throw new McpImportFailure("uncertain")
      if (!isMcpImportReflected(request, current)) throw new McpImportFailure("not_applied")
      const serverIds = Object.keys(request.mcpServers).sort()
      const preview = previewMcpImport(serverIds, expectedIds, request.mode)
      clearFilters()
      refreshVisibleTools(serverIds)
      return {
        result: { mode: request.mode, added: preview.added.length, updated: preview.updated.length, removed: preview.removed.length, server_ids: serverIds },
        refreshed: true, reconciled: true,
      }
    } finally {
      finishMutation()
    }
  }

  const rowMutation = async (server: McpServer, action: AppAction) => {
    if (!inventory().confirmed || importOpen() || form() || deleting() || !takeMutation()) return
    const id = server.id
    let failed = false
    let rejected = false
    let sent = false
    try {
      if (action === "reconnect" || action === "undo") {
        // /connect enables and force-restarts its target. Verify the state the user acted on.
        const current = (await reload(true))?.find((entry) => entry.id === id)
        if (!mounted) return
        if (!current || reconnectConfig(current.config) !== reconnectConfig(server.config) ||
          (action === "undo" ? current.enabled : !canReconnect(current))) {
          setError(text(action === "undo" ? "mcp_undo_stale" : "mcp_reconnect_unconfirmed"))
          return
        }
      }
      sent = true
      setPending({ id, action })
      if (action === "refresh") {
        confirmedMutation(id, await mcpService.refreshTools(id))
        refreshVisibleTools([id])
      } else if (action === "disable") {
        confirmedMutation(id, await mcpService.disconnectServer(id))
      } else {
        confirmedMutation(id, await mcpService.connectServer(id))
        refreshVisibleTools([id])
      }
    } catch (failure) {
      failed = true
      rejected = initializationRejected(failure)
    } finally {
      if (mounted && sent) {
        const current = (await reload(true))?.find((entry) => entry.id === id)
        if (mounted) {
          setPending(null)
          if (action === "refresh") {
            if (failed || !current) setError(text("could_not_refresh_server_tools_check_the_server_state_e_9f6d5c48"))
          } else if (rejected && current && reconnectConfig(current.config) === reconnectConfig(server.config) &&
            (action === "reconnect" ? canReconnect(current) : (action === "enable" || action === "undo") && !current.enabled)) {
            setRejection({ id, message: text(action === "reconnect" ? "mcp_reconnect_rejected" : "mcp_enable_rejected") })
          } else if (action === "reconnect" && (failed || !current?.enabled ||
              (current.runtime?.status !== ServerStatus.Ready && current.runtime?.status !== ServerStatus.Connecting))) {
            setError(text("mcp_reconnect_unconfirmed"))
          } else if (failed || !current || current.enabled !== (action !== "disable")) {
            setError(text("mcp_toggle_failed"))
          } else {
            if (!matchesFilter(connection(current, true), filter())) setFilter("all")
            if (action === "disable") notify({ kind: "disabled", server: current })
          }
        }
      }
      finishMutation()
    }
  }

  const submitForm = async (config: McpServerConfig) => {
    const target = form()
    if (!target || !takeMutation()) throw new Error("MCP server settings are busy")
    try {
      const current = await reload(true)
      if (!current || !mounted) throw new Error("Unconfirmed MCP server list")
      if (target.mode === "edit") {
        const latest = current.find((server) => server.id === config.id)
        if (!latest || target.initial?.id !== config.id || reconnectConfig(target.initial) !== reconnectConfig({
          ...latest.config, name: latest.config.name ?? latest.name, enabled: latest.enabled,
        })) throw new Error(text("settings_field_conflict"))
        try {
          confirmedMutation(config.id, await mcpService.updateServer(config.id, config))
        } catch (failure) {
          if (initializationRejected(failure)) throw failure
          throw new UnconfirmedEdit()
        }
        if (!mounted) return
        setCheckingEdit(config.id)
        setEdits((pending) => [...pending.filter((edit) => edit.id !== config.id), acknowledgedEdit(config)])
        setForm(null)
        await reload(true)
        if (mounted) setCheckingEdit(null)
        return
      }
      if (current.some((server) => server.id === config.id)) throw new Error("MCP server already exists")
      confirmedMutation(config.id, await mcpService.addServer(config))
      if (!mounted) return
      setForm(null)
      const saved = (await reload(true))?.find((entry) => entry.id === config.id)
      if (!mounted) return
      if (!saved || saved.enabled !== config.enabled) setError(text("mcp_toggle_failed"))
      else {
        clearFilters()
        setExpanded(null)
        notify({ kind: "added", name: saved.name || saved.id })
        requestAnimationFrame(() => {
          const row = page?.querySelector<HTMLButtonElement>(`[data-server-id="${CSS.escape(saved.id)}"] .mcp-name`)
          row?.focus({ preventScroll: true })
          row?.scrollIntoView({ block: "nearest" })
        })
      }
    } finally {
      finishMutation()
    }
  }

  const confirmDelete = async () => {
    const target = deleting()
    if (!target || !takeMutation()) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      confirmedMutation(target.id, await mcpService.deleteServer(target.id))
      if (!mounted) return
      setDeleting(null)
      setEdits((pending) => pending.filter((edit) => edit.id !== target.id))
      await reload(true)
    } catch {
      if (mounted) setDeleteError(text("the_delete_result_could_not_be_confirmed_refresh_the_ac_3af86680"))
    } finally {
      if (mounted) setDeleteBusy(false)
      finishMutation()
    }
  }
  const closeDelete = () => { if (!mutationInFlight) setDeleting(null) }

  return (
    <div class="mcp-page" ref={(node) => { page = node }}>
      <div class="mcp-header">
        <h2 class="settings-title" id={props.headingId} tabindex={-1}>{text("mcp_apps")}</h2>
        <p class="settings-panel-hint">
          {inventory().confirmed && counts().all ? text("mcp_summary", { apps: counts().ready, tools: counts().tools }) : text("settings_hint_mcp")}
        </p>
        <div class="mcp-header-actions">
          <Button size="icon" variant="ghost" aria-label={text("refresh_mcp_list_7e60055b")}
            disabled={writing()} onClick={() => { if (!mutationInFlight) void reload() }}>
            <RefreshCw aria-hidden="true" />
          </Button>
          <Button ref={(node) => { addTrigger = node }} disabled={locked()}
            onClick={() => setForm({ mode: "create", initial: null })}>
            <Plus aria-hidden="true" />{text("mcp_add_app")}
          </Button>
        </div>
      </div>
      <For each={edits()}>{(edit) =>
        <p class="settings-help break-words" role="alert">
          {text(!inventory().confirmed ? "mcp_edit_unreadable" : checkingEdit() === edit.id ? "mcp_edit_checking" : "mcp_edit_mismatch", { id: edit.id })}
        </p>}
      </For>
      <Show when={error()}>
        <div class="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs break-all text-destructive" role="alert">{error()}</div>
      </Show>
      <Conditions>
        <Match when={loading()}><p role="status" class="settings-help">{text("loading_4927a53b")}</p></Match>
        <Match when={!counts().all}>
          <p class="mcp-empty">{text(inventory().confirmed ? "mcp_empty_apps" : "server_list_unconfirmed_please_refresh_07249978")}</p>
        </Match>
        <Match when={true}>
          <div class="mcp-toolbar">
            <div class="mcp-filters">
              <For each={filters}>{(key) => (
                <button type="button" aria-pressed={filter() === key ? "true" : "false"} onClick={() => setFilter(key)}>
                  {filterLabel(key)}<span>{counts()[key]}</span>
                </button>
              )}</For>
            </div>
            <label class="mcp-search">
              <Search aria-hidden="true" />
              <input type="search" value={query()} placeholder={text("mcp_search_apps")} aria-label={text("mcp_search_apps")}
                onInput={(event) => setQuery(event.currentTarget.value)} />
            </label>
          </div>
          <Show when={visible().length} fallback={
            <div class="mcp-empty"><p>{text("mcp_no_matches")}</p>
              <Button variant="link" onClick={clearFilters}>{text("mcp_reset_filters")}</Button>
            </div>
          }>
            <div class="mcp-list">
              <div class="mcp-columns mcp-labels" aria-hidden="true">
                <span>{text("mcp_app_name")}</span><span>{text("mcp_transport")}</span>
                <span>{text("mcp_state")}</span><span>{text("mcp_actions")}</span><span>{text("enabled_f4f0ead1")}</span>
              </div>
              <ul aria-label={text("mcp_apps")}>
                <For each={visible()} keyed={(app: McpServer) => app.id}>{(app) => {
                  const id = untrack(app).id
                  return <McpAppRow server={app()} confirmed={inventory().confirmed} locked={locked()}
                    rejection={rejection()?.id === id ? rejection()?.message : undefined}
                    pending={pending()?.id === id ? pending()?.action : undefined}
                    version={toolsVersion()}
                    tab={expanded()?.id === id ? expanded()?.tab : undefined}
                    onTab={(tab) => setExpanded(tab ? { id, tab } : null)}
                    onAction={(action) => void rowMutation(app(), action)}
                    onEdit={() => setForm({ mode: "edit", initial: {
                      ...app().config, name: app().config.name ?? app().name, enabled: app().enabled,
                    } })}
                    onDelete={() => { setDeleteError(null); setDeleting(app()) }} />
                }}</For>
              </ul>
            </div>
          </Show>
        </Match>
      </Conditions>
      <McpSkillSettings servers={inventory().servers} locked={locked()} />
      <Show when={notice()} keyed>{(value) =>
        <div role="status" class="mcp-notice">
          <span>{value.kind === "added" ? text("mcp_connection_saved", { name: value.name })
            : text("mcp_disabled_notice", { name: value.server.name || value.server.id })}</span>
          {value.kind === "disabled" && <button type="button" disabled={locked()}
            onClick={() => void rowMutation(value.server, "undo")}>{text("mcp_undo")}</button>}
          <button type="button" aria-label={text("close_3fd47edc")} onClick={() => setNotice(null)}><X aria-hidden="true" class="size-4" /></button>
        </div>
      }</Show>
      <Show when={importOpen()}>
        <McpImportDialog existingIds={ids()} listConfirmed={inventory().confirmed} listRevision={inventory().revision}
          onClose={() => setImportOpen(false)} onReturnFocus={() => addTrigger?.focus()}
          onImport={submitImport} onReconcile={reconcileImport} onReload={async () => (await reload()) !== null} />
      </Show>
      <Show when={form()} keyed>
        {(target) => <McpServerFormDialog mode={target.mode} initial={target.initial} existingIds={ids()}
          onImport={() => { setForm(null); setImportOpen(true) }}
          onCancel={() => {
            setForm(null)
            if (target.mode === "create") queueMicrotask(() => addTrigger?.focus())
          }} onSubmit={submitForm} />}
      </Show>
      <Show when={deleting()} keyed>
        {(target) => <ResponsiveDialog open onOpenChange={(open) => { if (!open) closeDelete() }}>
          <ResponsiveDialogContent showCloseButton={false} dismissable={!deleteBusy()} class="p-5">
            <ResponsiveDialogTitle class="[overflow-wrap:anywhere]">{text("mcp_remove_confirm", { name: target.name || target.id })}</ResponsiveDialogTitle>
            <p class="mt-2 text-sm leading-relaxed text-muted-foreground">{text("mcp_remove_warning")}</p>
            <Show when={deleteError()}><p class="mt-2 text-xs break-all text-destructive" role="alert">{deleteError()}</p></Show>
            <div class="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={closeDelete} disabled={deleteBusy()}>{text("cancel_2cd0f3be")}</Button>
              <Button size="sm" variant="destructive" onClick={() => void confirmDelete()} disabled={deleteBusy()}>
                {text(deleteBusy() ? "deleting_5e8e7af5" : "mcp_remove_app")}
              </Button>
            </div>
          </ResponsiveDialogContent>
        </ResponsiveDialog>}
      </Show>
    </div>
  )
}
