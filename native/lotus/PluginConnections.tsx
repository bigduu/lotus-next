import { Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { statusLabels } from "../../src/services/mcp/connection"
import { text } from "./preferences"
import { nativeText } from "./locales/native"
import type { Entry } from "./CatalogService"

export function PluginConnections(props: {
  app: Entry
  disabled: boolean
  onChange: (server: Entry) => void
}) {
  const rows = () => props.app.connections ?? []
  const known = (server?: Entry) => !!server?.toggle && !!server.connectionState && server.connectionState !== "unknown"
  const status = (server?: Entry) => {
    const state = server?.connectionState
    if (!state || state === "unknown") return text("plugin_connection_unknown")
    if (state === "degraded") return text("plugin_degraded")
    return text(statusLabels[state])
  }
  return (
    <View class="gap-2 rounded-xl bg-muted p-3">
      <Text class="text-sm font-medium text-foreground">{text("plugin_connections")}</Text>
      <If when={!rows().length || rows().some(item => !known(item.server))}>
        <Text class="text-xs text-muted-foreground">{text("plugin_connections_unknown")}</Text>
      </If>
      <Each of={rows()} key={item => item.id}>
        {(item) => {
          const server = () => item().server
          const name = () => server() && server()?.title !== item().id
            ? server()!.title + " · " + item().id : item().id
          return (
            <View class="gap-1">
              <Text class="text-sm text-foreground">{name()}</Text>
              <View class="flex-row flex-wrap items-center gap-2">
                <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{status(server())}</Text>
                <If when={known(server())}>
                  <Button
                    compact
                    id={"plugin-connection-" + item().id}
                    label={nativeText(server()?.toggle?.enabled ? "disconnect" : "connect") + " · " + item().id}
                    disabled={props.disabled}
                    onPress={() => {
                      const row = server()
                      if (row && known(row) && !props.disabled) props.onChange(row)
                    }}
                  />
                </If>
              </View>
            </View>
          )
        }}
      </Each>
      <Text class="text-xs leading-5 text-muted-foreground">
        {text(props.app.id === "nova" ? "plugin_connection_scope" : "plugin_mcp_scope")}
      </Text>
    </View>
  )
}
