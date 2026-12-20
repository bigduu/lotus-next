import { cleanup, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, DialogFrame, IconButton } from "../lotus-kit"
import { pathId } from "./CatalogService"
import { ensure, object } from "./ProviderAPI"
import { sendRequest } from "./Transport"
import { text } from "./preferences"

// Keep only the recent text requested by the operator. Never render response
// metadata, escape sequences, private keys or lines likely to contain credentials.
export function nodeLogText(input: unknown, id: string) {
  ensure(object(input) && input.id === id && typeof input.logs === "string" && input.logs.length <= 1024 * 1024)
  const sensitive =
    /password|passphrase|private.?key|api.?key|secret|authorization|bearer\s|cookie|token|credential|:\/\/[^/\s]+@|[?&][^&\s]+=|\b(?:sk-|ghp_|AKIA|eyJ)[a-zA-Z0-9_-]{8,}/i
  let privateKey = false
  return input.logs
    .replace(/\p{Cc}\[[0-9;?]*[A-Za-z]/gu, (sequence) => (sequence.charCodeAt(0) === 27 ? "" : sequence))
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (ch) => (ch === "\t" || ch === "\n" ? ch : ""))
    .split("\n")
    .map((line) => {
      if (/-----BEGIN .*KEY-----/.test(line)) privateKey = true
      const hide = privateKey || sensitive.test(line)
      if (/-----END .*KEY-----/.test(line)) privateKey = false
      return hide ? "[redacted]" : line.slice(0, 2048)
    })
    .slice(-200)
    .join("\n")
    .slice(-65536)
    .trim()
}

export function RuntimeNodeLogs(props: { base: string; id: string; label: string; disabled: boolean }) {
  const open = signal(false),
    loading = signal(false),
    failed = signal(false),
    content = signal("")
  let request: AbortController | undefined
  function reset() {
    request?.abort()
    request = undefined
    content.set("")
    open.set(false)
    loading.set(false)
  }
  cleanup(reset)
  async function read() {
    if (request || props.disabled) return
    const base = props.base,
      id = props.id
    const controller = new AbortController()
    request = controller
    const current = () => request === controller && base === props.base && id === props.id
    open.set(true)
    loading.set(true)
    failed.set(false)
    content.set("")
    try {
      const response = await sendRequest(base + "/api/v1/bamboo/settings/nodes/" + pathId(id) + "/logs?lines=200", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        headers: { "Cache-Control": "no-store" },
      })
      ensure(response.ok)
      const data = await response.json()
      if (current()) content.set(nodeLogText(data, id))
    } catch {
      if (current()) failed.set(true)
    } finally {
      if (current()) {
        loading.set(false)
        request = undefined
      }
    }
  }
  const load = () => void read()
  return (
    <View>
      <Button
        compact
        id={"node-logs-" + props.id}
        label={text("logs_7dbac1c2")}
        disabled={props.disabled}
        onPress={load}
      />
      <If when={open()}>
        <DialogFrame title={text("logs_8a81380a") + " " + props.label} width={672} onDismiss={reset}>
          <View class="shrink gap-3 rounded-xl border border-border bg-background p-4 shadow-xl">
            <View class="flex-row items-center gap-2">
              <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
                {text("logs_8a81380a") + " " + props.label}
              </Text>
              <IconButton id="node-log-dismiss" icon="close" label={text("close_3fd47edc")} onPress={reset} />
            </View>
            <Scroll class="min-h-0 shrink rounded-lg bg-muted p-3" style={{ maxHeight: windowSize().height * 0.6 }}>
              <Text class="font-mono text-xs leading-5 text-foreground" testID="node-log-content">
                {loading()
                  ? text("loading_4927a53b")
                  : failed()
                    ? text("could_not_read_logs_c9d4f6cd")
                    : content() || text("no_log_output_yet_fcfbdb9a")}
              </Text>
            </Scroll>
            <View class="flex-row justify-end gap-2">
              <Button id="node-log-close" label={text("close_3fd47edc")} onPress={reset} />
              <Button
                id="node-log-refresh"
                variant="primary"
                label={text("refresh_aee88743")}
                disabled={loading() || props.disabled}
                onPress={load}
              />
            </View>
          </View>
        </DialogFrame>
      </If>
    </View>
  )
}
