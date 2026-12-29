import { credentialChange, type CredentialChange } from "@/lib/maskedSettingsValue";
import { apiClient, isApiError } from "../api";
import { isMcpStringArray } from "./importParser";
import { isMcpRecord, McpImportFailure, readMcpImportResult } from "./importConfig";
import {
  createDefaultMcpServerConfig,
  createDefaultRuntimeInfo,
  isMcpServerPathId,
  DEFAULT_HEALTHCHECK_INTERVAL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
  DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
  ServerStatus,
  type McpActionResponse,
  type McpImportRequest,
  type McpImportResult,
  type McpServer,
  type McpServerApiRecord,
  type McpServerConfig,
  type McpToolInfo,
  type RuntimeInfo,
  type ServerListResponse,
  type ToolListResponse,
  type TransportConfig,
} from "./types";

function serverPath(id: string) {
  if (!isMcpServerPathId(id)) throw new Error("Invalid MCP server path");
  return `mcp/servers/${encodeURIComponent(id)}`;
}

const parseStatus = (value: unknown): ServerStatus => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  switch (normalized) {
    case ServerStatus.Connecting:
      return ServerStatus.Connecting;
    case ServerStatus.Ready:
      return ServerStatus.Ready;
    case ServerStatus.Degraded:
      return ServerStatus.Degraded;
    case ServerStatus.Error:
      return ServerStatus.Error;
    case ServerStatus.Stopped:
      return ServerStatus.Stopped;
    default:
      return value == null ? ServerStatus.Stopped : ServerStatus.Unknown;
  }
};

const toNumber = (value: unknown, fallback: number): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
};

const normalizeTransport = (value: unknown, fallback: TransportConfig): TransportConfig => {
  if (!value || typeof value !== "object") {
    return fallback;
  }

  const transport = value as Record<string, unknown>;
  if (transport.type === "streamablehttp" || transport.type === "streamable_http") {
    const headers = Array.isArray(transport.headers)
      ? transport.headers
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const pair = item as Record<string, unknown>;
            if (typeof pair.name !== "string" || (typeof pair.value !== "string" && typeof pair.configured !== "boolean")) {
              return null;
            }
            return {
              name: pair.name,
              value: "",
            };
          })
          .filter((item): item is { name: string; value: string } => Boolean(item))
      : [];

    return {
      type: "streamable_http",
      url: typeof transport.url === "string" ? transport.url : "",
      headers,
      connect_timeout_ms: toNumber(transport.connect_timeout_ms, DEFAULT_HTTP_CONNECT_TIMEOUT_MS),
    };
  }

  const args = Array.isArray(transport.args)
    ? transport.args.filter((item): item is string => typeof item === "string")
    : [];

  const envEntries =
    transport.env && typeof transport.env === "object"
      ? Object.entries(transport.env as Record<string, unknown>)
      : [];

  return {
    type: "stdio",
    command: typeof transport.command === "string" ? transport.command : "",
    args,
    cwd: typeof transport.cwd === "string" ? transport.cwd : undefined,
    env: envEntries.reduce<Record<string, string>>((acc, [key, value]) => {
      if (value === true || typeof value === "string") {
        acc[key] = "";
      }
      return acc;
    }, {}),
    startup_timeout_ms: toNumber(transport.startup_timeout_ms, DEFAULT_STDIO_STARTUP_TIMEOUT_MS),
  };
};

const normalizeServerConfig = (
  record: McpServerApiRecord,
  config: McpServerApiRecord["config"],
): McpServerConfig => {
  const base = createDefaultMcpServerConfig(record.id);
  const incoming = config ?? {};

  const merged: McpServerConfig = {
    ...base,
    ...incoming,
    id: record.id,
    name:
      typeof incoming.name === "string"
        ? incoming.name
        : typeof record.name === "string"
          ? record.name
          : undefined,
    enabled:
      typeof record.enabled === "boolean"
        ? record.enabled
        : typeof incoming.enabled === "boolean"
          ? incoming.enabled
          : true,
    request_timeout_ms: toNumber(incoming.request_timeout_ms, DEFAULT_REQUEST_TIMEOUT_MS),
    healthcheck_interval_ms: toNumber(
      incoming.healthcheck_interval_ms,
      DEFAULT_HEALTHCHECK_INTERVAL_MS,
    ),
    allowed_tools: Array.isArray(incoming.allowed_tools)
      ? incoming.allowed_tools.filter((item): item is string => typeof item === "string")
      : [],
    denied_tools: Array.isArray(incoming.denied_tools)
      ? incoming.denied_tools.filter((item): item is string => typeof item === "string")
      : [],
    reconnect:
      incoming.reconnect && typeof incoming.reconnect === "object"
        ? {
            enabled:
              typeof incoming.reconnect.enabled === "boolean" ? incoming.reconnect.enabled : true,
            initial_backoff_ms: toNumber(incoming.reconnect.initial_backoff_ms, 1000),
            max_backoff_ms: toNumber(incoming.reconnect.max_backoff_ms, 30_000),
            max_attempts: toNumber(incoming.reconnect.max_attempts, 0),
          }
        : undefined,
    transport: normalizeTransport(incoming.transport, base.transport),
  };

  const t = merged.transport;
  merged.configured = {
    env: t.type === "stdio" ? Object.keys(t.env) : [],
    headers: t.type === "streamable_http" ? t.headers.map((h) => h.name) : [],
  };
  return merged;
};

// Use the original names to distinguish a blank saved row (keep) from
// a removed row (clear), including when switching transports.
function serverMutation({ configured, ...config }: McpServerConfig) {
  const changes = (saved: string[] = [], rows: [string, string][]) => {
    const actions = new Map<string, CredentialChange>(saved.map((name) => [name, { action: "clear" }]));
    for (const [name, value] of rows) actions.set(name, credentialChange(value, saved.includes(name)));
    return Object.fromEntries(actions);
  };
  const t = config.transport;
  const env = changes(configured?.env, t.type === "stdio" ? Object.entries(t.env) : []);
  const headers = changes(configured?.headers, t.type === "streamable_http" ? t.headers.map((h) => [h.name, h.value]) : []);
  const transport = t.type === "stdio" ? { ...t, env: {} }
    : { ...t, headers: t.headers.filter(({ name }) => headers[name]?.action !== "clear").map(({ name }) => ({ name })) };
  return { config: { ...config, transport }, credential_changes: { env, headers } };
}

const normalizeRuntime = (record: McpServerApiRecord): RuntimeInfo => {
  const base = createDefaultRuntimeInfo();
  const runtime = record.runtime ?? {};

  const runtimeRecord = runtime as Record<string, unknown>;
  const statusCandidate = runtimeRecord.status ?? (record.status as unknown);

  return {
    status: parseStatus(statusCandidate),
    last_error:
      typeof runtimeRecord.last_error === "string"
        ? runtimeRecord.last_error
        : typeof record.last_error === "string"
          ? record.last_error
          : undefined,
    connected_at:
      typeof runtimeRecord.connected_at === "string" ? runtimeRecord.connected_at : undefined,
    disconnected_at:
      typeof runtimeRecord.disconnected_at === "string" ? runtimeRecord.disconnected_at : undefined,
    tool_count: toNumber(runtimeRecord.tool_count ?? record.tool_count, base.tool_count),
    restart_count: toNumber(
      runtimeRecord.restart_count ?? record.restart_count,
      base.restart_count,
    ),
    last_ping_at:
      typeof runtimeRecord.last_ping_at === "string" ? runtimeRecord.last_ping_at : undefined,
  };
};

const normalizeServer = (record: McpServerApiRecord): McpServer => {
  const config = normalizeServerConfig(record, record.config);
  return {
    id: record.id,
    name:
      typeof record.name === "string"
        ? record.name
        : typeof config.name === "string"
          ? config.name
          : record.id,
    enabled: typeof record.enabled === "boolean" ? record.enabled : config.enabled,
    config,
    runtime: normalizeRuntime(record),
  };
};

const buildAlias = (serverId: string, toolName: string): string => `mcp__${serverId}__${toolName}`;

const parseAlias = (value: string): { server_id: string; original_name: string } | null => {
  if (!value.startsWith("mcp__")) return null;
  const rest = value.slice("mcp__".length);
  const sep = rest.indexOf("__");
  if (sep <= 0) return null;
  const server_id = rest.slice(0, sep);
  const original_name = rest.slice(sep + 2);
  if (!server_id || !original_name) return null;
  return { server_id, original_name };
};

const normalizeToolInfo = (
  raw: unknown,
  serverIdFallback?: string,
  index = 0,
): McpToolInfo | null => {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;

  const aliasCandidate =
    typeof record.alias === "string"
      ? record.alias
      : typeof record.name === "string" && record.name.startsWith("mcp__")
        ? record.name
        : undefined;

  const parsedFromAlias =
    aliasCandidate && typeof aliasCandidate === "string" ? parseAlias(aliasCandidate) : null;

  const server_id =
    (typeof record.server_id === "string" ? record.server_id : undefined) ??
    (typeof record.serverId === "string" ? record.serverId : undefined) ??
    parsedFromAlias?.server_id ??
    serverIdFallback ??
    "";

  const original_name =
    (typeof record.original_name === "string" ? record.original_name : undefined) ??
    (typeof record.originalName === "string" ? record.originalName : undefined) ??
    parsedFromAlias?.original_name ??
    (typeof record.name === "string" ? record.name : undefined) ??
    "";

  const alias =
    aliasCandidate ?? (server_id && original_name ? buildAlias(server_id, original_name) : "");

  const description = typeof record.description === "string" ? record.description : "";

  const rec = record as Record<string, unknown>;
  const parameters =
    "parameters" in rec
      ? rec.parameters
      : "inputSchema" in rec
        ? rec.inputSchema
        : "input_schema" in rec
          ? rec.input_schema
          : undefined;

  const safeAlias = alias || original_name || `mcp_tool_${index}`;

  return {
    alias: safeAlias,
    server_id: server_id || "unknown",
    original_name: original_name || safeAlias,
    description,
    parameters,
  };
};

export class McpService {
  private importInFlight = false;

  async getServers(): Promise<McpServer[]> {
    const response = await apiClient.get<unknown>("mcp/servers");
    // An unknown inventory must never become an empty destructive-import preview.
    const ids = new Set<string>();
    if (!isMcpRecord(response) || !Array.isArray(response.servers) || !response.servers.every((record) => {
      if (!isMcpRecord(record) || typeof record.id !== "string" || !record.id.trim() || ids.has(record.id) ||
        typeof record.enabled !== "boolean" || !isMcpRecord(record.config) || !isMcpRecord(record.config.transport)) return false;
      const transport = record.config.transport;
      if (record.config.id !== undefined && record.config.id !== record.id) return false;
      if (record.config.task_tools !== undefined && !isMcpStringArray(record.config.task_tools)) return false;
      if (transport.type === "stdio") {
        if (typeof transport.command !== "string" || (transport.args !== undefined &&
          (!Array.isArray(transport.args) || !transport.args.every((arg) => typeof arg === "string"))) ||
          (transport.env !== undefined && (!isMcpRecord(transport.env) || !Object.values(transport.env).every((value) => typeof value === "string" || value === true)))) return false;
      } else if (["streamablehttp", "streamable_http"].includes(transport.type as string)) {
        if (typeof transport.url !== "string" || (transport.headers !== undefined && (!Array.isArray(transport.headers) ||
          !transport.headers.every((header) => isMcpRecord(header) && typeof header.name === "string" && (typeof header.value === "string" || typeof header.configured === "boolean"))))) return false;
      } else return false;
      ids.add(record.id);
      return true;
    })) throw new Error("MCP server list could not be verified.");
    return (response as unknown as ServerListResponse).servers.map(normalizeServer);
  }

  async addServer(config: McpServerConfig): Promise<McpActionResponse> {
    return apiClient.post<McpActionResponse>("mcp/servers", serverMutation(config));
  }

  async updateServer(serverId: string, config: McpServerConfig): Promise<McpActionResponse> {
    const payload: McpServerConfig = {
      ...config,
      id: serverId,
    };
    // Saving an enabled app forces a runtime restart, even for an unchanged
    // payload. A transport retry would replay the user's restart decision.
    return apiClient.putOnce<McpActionResponse>(serverPath(serverId), serverMutation(payload));
  }

  async deleteServer(serverId: string): Promise<McpActionResponse> {
    return apiClient.delete<McpActionResponse>(serverPath(serverId));
  }

  async connectServer(serverId: string): Promise<McpActionResponse> {
    return apiClient.post<McpActionResponse>(`${serverPath(serverId)}/connect`);
  }

  async disconnectServer(serverId: string): Promise<McpActionResponse> {
    return apiClient.post<McpActionResponse>(`${serverPath(serverId)}/disconnect`);
  }

  async refreshTools(serverId: string): Promise<McpActionResponse> {
    return apiClient.post<McpActionResponse>(`${serverPath(serverId)}/refresh`);
  }

  async getTools(serverId?: string): Promise<McpToolInfo[]> {
    const path = serverId === undefined ? "mcp/tools" : `${serverPath(serverId)}/tools`;
    const response = await apiClient.get<ToolListResponse>(path);
    const rawTools = Array.isArray(response.tools) ? response.tools : [];
    return rawTools
      .map((tool, index) => normalizeToolInfo(tool, serverId, index))
      .filter((tool): tool is McpToolInfo => Boolean(tool));
  }

  async importServers(payload: McpImportRequest): Promise<McpImportResult> {
    // This instance outlives dialogs: closing/reopening cannot overlap a POST.
    if (this.importInFlight) throw new McpImportFailure("busy");
    this.importInFlight = true;
    try {
      return readMcpImportResult(await apiClient.post<unknown>("mcp/servers/import", payload), payload);
    } catch (error) {
      if (error instanceof McpImportFailure) throw error;
      throw new McpImportFailure(isApiError(error) && error.status >= 400 && error.status < 500 ? "rejected" : "uncertain");
    } finally {
      this.importInFlight = false;
    }
  }
}

export const mcpService = new McpService();
