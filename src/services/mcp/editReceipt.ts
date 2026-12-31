import { isMcpRecord } from "./importParser"
import {
  DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
  DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
  type McpServer,
  type McpServerConfig,
} from "./types"

export const sortedStrings = (values: Iterable<string>) => [...new Set(values)].sort();
export const reconnectShape = (value: unknown) => {
  const reconnect = isMcpRecord(value) ? value : {};
  return {
    enabled: typeof reconnect.enabled === "boolean" ? reconnect.enabled : true,
    initial_backoff_ms: typeof reconnect.initial_backoff_ms === "number" ? reconnect.initial_backoff_ms : 1000,
    max_backoff_ms: typeof reconnect.max_backoff_ms === "number" ? reconnect.max_backoff_ms : 30_000,
    max_attempts: typeof reconnect.max_attempts === "number" ? reconnect.max_attempts : 0,
  };
};

// List reads expose credential names only. Never retain or compare submitted values.
export function observableMcpConfig(config: McpServerConfig) {
  const common = {
    name: typeof config.name === "string" ? config.name : null,
    enabled: config.enabled,
    request_timeout_ms: config.request_timeout_ms,
    healthcheck_interval_ms: config.healthcheck_interval_ms,
    reconnect: reconnectShape(config.reconnect),
    allowed_tools: sortedStrings(config.allowed_tools),
    denied_tools: sortedStrings(config.denied_tools),
  };
  if (config.transport.type === "stdio") {
    return { ...common, transport: {
      type: "stdio",
      command: config.transport.command,
      args: config.transport.args,
      cwd: config.transport.cwd ?? null,
      env_names: sortedStrings(Object.keys(config.transport.env)),
      startup_timeout_ms: config.transport.startup_timeout_ms ?? DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
    } };
  }
  return { ...common, transport: {
    type: config.transport.type,
    url: config.transport.url,
    header_names: sortedStrings(config.transport.headers.map((header) => header.name)),
    connect_timeout_ms: config.transport.connect_timeout_ms ?? DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
  } };
}

function editSettings(config: McpServerConfig) {
  // The Host omits empty task permissions. Edits preserve these even though imports don't accept them.
  return JSON.stringify({ ...observableMcpConfig(config), task_tools: [...new Set(config.task_tools)].sort() })
}

export function acknowledgedEdit(config: McpServerConfig) {
  return { id: config.id, name: config.name ?? config.id, enabled: config.enabled, expected: editSettings(config) }
}

export function editMatches(edit: ReturnType<typeof acknowledgedEdit>, servers: McpServer[]) {
  const app = servers.find((row) => row.id === edit.id)
  return app?.name === edit.name && app.enabled === edit.enabled &&
    editSettings(app.config) === edit.expected
}
