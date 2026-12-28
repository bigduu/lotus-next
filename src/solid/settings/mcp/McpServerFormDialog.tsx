import { createSignal, For, Show, untrack } from "solid-js"
import type { JSX } from "@solidjs/web"
import { Braces, ChevronRight, Globe, Plus, Terminal, X } from "@lucide/solid"
import {
  createDefaultMcpServerConfig, DEFAULT_HTTP_CONNECT_TIMEOUT_MS, DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
  type McpServerConfig, type TransportConfig,
} from "@services/mcp"
import { MCP_SERVER_ID_PATTERN } from "@services/mcp/types"
import { isMaskedSecret } from "@/lib/maskedSettingsValue"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Textarea } from "../../ui/textarea"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { initializationRejected, UnconfirmedEdit } from "./mcpState"

export type McpFormMode = "create" | "edit"
type Entry = { key: string; value: string; saved?: string }

function suggestedId(name: string, kind: TransportConfig["type"], url: string, command: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "")
  if (slug) return slug
  if (kind === "stdio") {
    const executable = command.trim()
    if (!/^[\w./\\:-]+$/.test(executable)) return ""
    return executable.split(/[\\/]/).pop()?.replace(/[^a-zA-Z0-9_-]+/g, "-") ?? ""
  }
  try {
    return new URL(url).hostname.split(".").slice(0, 2).join("-").replace(/[^a-z0-9_-]/g, "")
  } catch { return "" }
}

function entry(key: string): Entry {
  return { key, value: "", saved: key }
}

function retainsSecret(row: Entry) {
  return row.saved === row.key.trim()
}

function Field(props: { label: string; hint?: string; children: JSX.Element }) {
  return <label class="block min-w-0">
    <span class="mb-1.5 block text-[13px] font-medium">{props.label}
      <Show when={props.hint}><span class="ms-1.5 text-xs font-normal text-muted-foreground">{props.hint}</span></Show>
    </span>
    {props.children}
  </label>
}

function KeyValueEditor(props: {
  title: string
  entries: Entry[]
  onChange: (entries: Entry[]) => void
}) {
  const text = createUiText()
  const edit = (index: number, patch: Partial<Entry>) =>
    props.onChange(props.entries.map((row, i) => i === index ? { ...row, ...patch } : row))
  return <div>
    <div class="mb-1.5 flex items-center justify-between">
      <span class="text-xs font-medium text-muted-foreground">{props.title}</span>
      <Button type="button" size="sm" variant="secondary" class="h-7 px-2 text-xs"
        onClick={() => props.onChange([...props.entries, { key: "", value: "" }])}>
        <Plus class="size-3.5" /> {text("add_7a8a11ea")}
      </Button>
    </div>
    <Show when={props.entries.length > 0} fallback={<p class="text-xs text-muted-foreground/70">{text("none_484d5561")}</p>}>
      <div class="space-y-1.5">
        <For each={props.entries} keyed={false}>
          {(row, index) => <div class="flex items-center gap-1.5">
            <Input class="h-8 flex-1 font-mono text-xs" aria-label={text("name_d44e9b3d")} placeholder={text("name_d44e9b3d")} value={row().key}
              onInput={(event) => edit(index, { key: event.currentTarget.value })} />
            <Input class="h-8 flex-1 font-mono text-xs" type="password" autocomplete="new-password" aria-label={text("value_cda1d55c")}
              placeholder={retainsSecret(row()) ? text("configured_leave_blank_to_keep_f3805ede") : text("value_cda1d55c")}
              value={row().value} onInput={(event) => edit(index, { value: event.currentTarget.value })} />
            <button type="button" onClick={() => props.onChange(props.entries.filter((_, i) => i !== index))}
              aria-label={text("remove_6135d415")} class="shrink-0 rounded p-1 text-muted-foreground hover:text-destructive">
              <X class="size-3.5" />
            </button>
          </div>}
        </For>
      </div>
    </Show>
  </div>
}

export function McpServerFormDialog(props: {
  mode: McpFormMode
  initial?: McpServerConfig | null
  existingIds: string[]
  onCancel: () => void
  onImport?: () => void
  onSubmit: (config: McpServerConfig) => Promise<void>
}) {
  const text = createUiText()
  const initial = untrack(() => props.mode === "edit" ? props.initial : null)
  const transport = initial?.transport
  const [manualId, setManualId] = createSignal(initial?.id)
  const [name, setName] = createSignal(initial?.name ?? "")
  const [advanced, setAdvanced] = createSignal(false)
  const [kind, setKind] = createSignal<TransportConfig["type"]>(transport?.type ?? "streamable_http")
  const [command, setCommand] = createSignal(transport?.type === "stdio" ? transport.command : "")
  const [argsText, setArgsText] = createSignal(transport?.type === "stdio" ? transport.args.join("\n") : "")
  const [cwd, setCwd] = createSignal(transport?.type === "stdio" ? transport.cwd ?? "" : "")
  const [envEntries, setEnvEntries] = createSignal(transport?.type === "stdio"
    ? Object.keys(transport.env ?? {}).map(entry) : [])
  const [url, setUrl] = createSignal(transport?.type === "streamable_http" ? transport.url : "")
  const [headerEntries, setHeaderEntries] = createSignal(transport?.type === "streamable_http"
    ? transport.headers.map((header) => entry(header.name)) : [])
  const id = () => manualId() ?? suggestedId(name(), kind(), url(), command())
  const entries = () => kind() === "stdio" ? envEntries() : headerEntries()
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  let saving = false

  const validate = (): string | null => {
    if (props.mode === "create") {
      const serverId = id().trim()
      if (!serverId) return text("server_id_is_required_ce4bc4a2")
      if (!MCP_SERVER_ID_PATTERN.test(serverId)) return text("server_ids_may_contain_only_letters_digits_and_15c859fe")
      if (props.existingIds.includes(serverId)) return text("this_server_id_already_exists_e06921d5")
    }
    if (kind() === "stdio") {
      if (!command().trim()) return text("command_is_required_eddb4f63")
    } else {
      if (!url().trim()) return text("url_is_required_b0a85a80")
      try {
        if (!["http:", "https:"].includes(new URL(url().trim()).protocol)) {
          return text("remote_urls_must_use_http_or_https_290c9d54")
        }
      } catch { return text("invalid_url_format_aed7aaa6") }
    }
    if (entries().some((row) => {
      if (!row.key.trim()) return Boolean(row.saved || row.value)
      if (!row.value) return !retainsSecret(row)
      return !row.value.trim() || isMaskedSecret(row.value)
    })) {
      setAdvanced(true)
      return text("mcp_invalid_credential")
    }
    return null
  }

  const buildConfig = (enabled: boolean): McpServerConfig => {
    const serverId = initial?.id ?? id().trim()
    const base = initial ?? createDefaultMcpServerConfig(serverId)
    const nextTransport: TransportConfig = kind() === "stdio" ? {
      type: "stdio", command: command().trim(), args: argsText().split("\n").map((arg) => arg.trim()).filter(Boolean),
      cwd: cwd().trim() || undefined,
      env: Object.fromEntries(envEntries().filter((row) => row.key.trim())
        .map((row) => [row.key.trim(), row.value])),
      startup_timeout_ms: transport?.type === "stdio" ? transport.startup_timeout_ms : DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
    } : {
      type: "streamable_http", url: url().trim(),
      headers: headerEntries().filter((row) => row.key.trim()).map((row) => ({ name: row.key.trim(), value: row.value })),
      connect_timeout_ms: transport?.type === "streamable_http" ? transport.connect_timeout_ms : DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
    }
    return { ...base, id: serverId, name: name().trim() || undefined, enabled: initial?.enabled ?? enabled, transport: nextTransport }
  }

  const save = async (enabled: boolean) => {
    if (saving) return
    const problem = validate()
    if (problem) { setError(problem); return }
    saving = true
    setBusy(true)
    setError(null)
    try { await props.onSubmit(buildConfig(enabled)) }
    catch (failure) {
      setError(initializationRejected(failure)
        ? text(props.mode === "create" && enabled ? "mcp_add_rejected" : "mcp_edit_rejected")
        : failure instanceof UnconfirmedEdit ? text("mcp_edit_uncertain")
        : text("could_not_save_please_try_again_f42a1238"))
    }
    finally { saving = false; setBusy(false) }
  }
  const cancel = () => { if (!saving) props.onCancel() }

  return (
    <ResponsiveDialog open onOpenChange={(open) => { if (!open) cancel() }}>
      <ResponsiveDialogContent class="sm:max-w-lg" dismissable={!busy()}>
        <div class="px-4 pt-5 pe-12 sm:ps-6">
          <ResponsiveDialogTitle class="text-lg">{text(props.mode === "edit" ? "mcp_edit_config" : "mcp_add_app")}</ResponsiveDialogTitle>
        </div>
        <fieldset disabled={busy()} class="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 sm:px-6 sm:pb-5"
          onInput={() => setError(null)}>
          <div role="group" aria-label={text("mcp_transport")} class="mcp-methods flex gap-1 rounded-xl bg-muted p-1">
            <Button type="button" variant="ghost" aria-pressed={kind() === "streamable_http" ? "true" : "false"}
              onClick={() => { setKind("streamable_http"); setError(null) }}>
              <Globe />{text("mcp_remote")}
            </Button>
            <Button type="button" variant="ghost" aria-pressed={kind() === "stdio" ? "true" : "false"}
              onClick={() => { setKind("stdio"); setError(null) }}>
              <Terminal />{text("mcp_local")}
            </Button>
            <Show when={props.mode === "create" && props.onImport}>
              <Button type="button" variant="ghost" onClick={() => props.onImport?.()}>
                <Braces />{text("import_json_8f6e8682")}
              </Button>
            </Show>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <Field label={text("mcp_app_name")}>
              <Input value={name()} autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
            </Field>
            <Field label={text("mcp_app_id")}>
              <Input class="font-mono" required spellcheck={false} value={id()} disabled={props.mode === "edit"}
                autocomplete="off" onInput={(event) => setManualId(event.currentTarget.value)} />
            </Field>
          </div>
          <Show when={kind() === "stdio"} fallback={
            <Field label={text("mcp_endpoint")} hint="Streamable HTTP">
              <Input type="url" required spellcheck={false} placeholder="https://example.com/mcp" value={url()}
                autocomplete="off" onInput={(event) => setUrl(event.currentTarget.value)} />
            </Field>
          }>
            <Field label={text("command_928f87d4")}>
              <Input class="font-mono" required spellcheck={false} value={command()} autocomplete="off"
                onInput={(event) => setCommand(event.currentTarget.value)} />
            </Field>
            <Field label={text("arguments_one_per_line_243b43f4")}>
              <Textarea class="min-h-20 resize-y border border-input bg-background font-mono text-xs" spellcheck={false}
                value={argsText()} onInput={(event) => setArgsText(event.currentTarget.value)} />
            </Field>
          </Show>
          <button type="button" class="flex items-center gap-1 rounded-md text-[13px] font-medium hover:text-primary"
            aria-expanded={advanced() ? "true" : "false"} onClick={() => setAdvanced(!advanced())}>
            <ChevronRight class={advanced() ? "size-4 rotate-90" : "size-4"} />
            {text("mcp_advanced")}
            <span class="ms-1 text-xs font-normal text-muted-foreground">
              {text(kind() === "stdio" ? "environment_variables_ae27b474" : "request_headers_70378530")}
              <Show when={entries().length > 0}> ({entries().length})</Show>
            </span>
          </button>
          <Show when={advanced()}>
            <div class="space-y-3 rounded-lg bg-muted/50 p-3">
              <Show when={kind() === "stdio"} fallback={
                <KeyValueEditor title={text("request_headers_70378530")} entries={headerEntries()} onChange={setHeaderEntries} />
              }>
                <Field label={text("working_directory_cwd_optional_dd5ce4a1")}>
                  <Input class="font-mono" spellcheck={false} value={cwd()} autocomplete="off"
                    onInput={(event) => setCwd(event.currentTarget.value)} />
                </Field>
                <KeyValueEditor title={text("environment_variables_ae27b474")} entries={envEntries()} onChange={setEnvEntries} />
              </Show>
            </div>
          </Show>
        </fieldset>
        <div class="border-t p-4 sm:px-6 sm:pb-5">
          <Show when={error()}><p class="mb-2 text-xs break-words text-destructive" role="alert">{error()}</p></Show>
          <div class="flex flex-wrap justify-end gap-2.5">
            <Show when={props.mode === "edit"} fallback={
              <Button type="button" variant="outline" onClick={() => void save(false)} disabled={busy()}>{text("mcp_add_only")}</Button>
            }>
              <Button type="button" variant="outline" onClick={cancel} disabled={busy()}>{text("cancel_2cd0f3be")}</Button>
            </Show>
            <Button type="button" onClick={() => void save(true)} disabled={busy()}>
              {text(busy() ? "saving_ff509c9b" : props.mode === "edit" ? "save_a3030bf8" : "mcp_add_enable")}
            </Button>
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
