import { uiText } from "@shared/i18n/text"
import {
  DEFAULT_HEALTHCHECK_INTERVAL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
  DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
  type McpImportRequest,
  type McpImportResult,
  type McpServer,
  type McpServerConfig,
} from "./types";

import {
  parseMcpImportLocalized, isMcpRecord, mcpIdsKey,
  isMcpString as string, isMcpStringArray as strings, isMcpInteger as integer,
  type McpImportPreviewServer, type McpImportValidation,
} from "./importParser"
export {
  MAX_MCP_IMPORT_BYTES, isMcpRecord, mcpIdsKey, previewMcpImport,
  type McpImportPreviewServer, type McpImportValidation, type ParsedMcpImport,
} from "./importParser"
export function parseMcpImport(text:string):McpImportValidation {
  return parseMcpImportLocalized(text,uiText)
}

const sortedStrings = (values: Iterable<string>) => [...new Set(values)].sort();
const stringKeys = (value: unknown): string[] => isMcpRecord(value) ? Object.keys(value) : [];
const headerNames = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((header) => isMcpRecord(header) && typeof header.name === "string" ? [header.name] : []);
  }
  return stringKeys(value);
};
const reconnectShape = (value: unknown) => {
  const reconnect = isMcpRecord(value) ? value : {};
  return {
    enabled: typeof reconnect.enabled === "boolean" ? reconnect.enabled : true,
    initial_backoff_ms: typeof reconnect.initial_backoff_ms === "number" ? reconnect.initial_backoff_ms : 1000,
    max_backoff_ms: typeof reconnect.max_backoff_ms === "number" ? reconnect.max_backoff_ms : 30_000,
    max_attempts: typeof reconnect.max_attempts === "number" ? reconnect.max_attempts : 0,
  };
};

function comparableImportedServer(
  raw: Record<string, unknown>,
  preview: McpImportPreviewServer,
) {
  const internal = isMcpRecord(raw.transport);
  const transport = internal ? raw.transport as Record<string, unknown> : raw;
  const common = {
    name: typeof raw.name === "string" ? raw.name : null,
    enabled: preview.enabled,
    request_timeout_ms: typeof raw.request_timeout_ms === "number" ? raw.request_timeout_ms : DEFAULT_REQUEST_TIMEOUT_MS,
    healthcheck_interval_ms: typeof raw.healthcheck_interval_ms === "number" ? raw.healthcheck_interval_ms : DEFAULT_HEALTHCHECK_INTERVAL_MS,
    reconnect: reconnectShape(raw.reconnect),
    allowed_tools: sortedStrings(Array.isArray(raw.allowed_tools) ? raw.allowed_tools.filter(string) : []),
    denied_tools: sortedStrings(Array.isArray(raw.denied_tools) ? raw.denied_tools.filter(string) : []),
  };
  if (preview.transport === "stdio") {
    return { ...common, transport: {
      type: "stdio",
      command: transport.command,
      args: Array.isArray(transport.args) ? transport.args : [],
      cwd: typeof transport.cwd === "string" ? transport.cwd : null,
      env_names: sortedStrings([
        ...stringKeys(transport.env),
        ...stringKeys(transport.env_encrypted),
        // Credential values are intentionally unverifiable, but their names
        // remain safe metadata when the backend exposes them.
        ...stringKeys(transport.env_credential_refs),
      ]),
      startup_timeout_ms: typeof transport.startup_timeout_ms === "number"
        ? transport.startup_timeout_ms
        : DEFAULT_STDIO_STARTUP_TIMEOUT_MS,
    } };
  }
  return { ...common, transport: {
    type: preview.transport,
    url: transport.url,
    header_names: sortedStrings([
      ...headerNames(transport.headers),
      ...stringKeys(raw.headers_encrypted),
      ...stringKeys(raw.header_credential_refs),
    ]),
    connect_timeout_ms: typeof transport.connect_timeout_ms === "number"
      ? transport.connect_timeout_ms
      : DEFAULT_HTTP_CONNECT_TIMEOUT_MS,
  } };
}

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

/**
 * Check whether an uncertain import's desired public configuration is already
 * reflected by an authoritative list read. Secret values stay redacted; only
 * their safe key/header names participate in reconciliation.
 */
export function isMcpImportReflected(request: McpImportRequest, current: McpServer[]): boolean {
  let parsed: McpImportValidation;
  try {
    parsed = parseMcpImport(JSON.stringify({ mcpServers: request.mcpServers }));
  } catch {
    return false;
  }
  if (!parsed.ok) return false;
  const incomingIds = parsed.value.servers.map((server) => server.id);
  if (request.mode === "replace" && mcpIdsKey(current.map((server) => server.id)) !== mcpIdsKey(incomingIds)) {
    return false;
  }
  const currentById = new Map(current.map((server) => [server.id, server]));
  return parsed.value.servers.every((preview) => {
    const raw = request.mcpServers[preview.id];
    const actual = currentById.get(preview.id);
    return isMcpRecord(raw) && actual !== undefined &&
      JSON.stringify(comparableImportedServer(raw, preview)) === JSON.stringify(observableMcpConfig(actual.config));
  });
}

export type McpImportFailureKind = "busy" | "rejected" | "uncertain" | "not_applied" | "list_changed" | "list_unavailable";
export class McpImportFailure extends Error {
  constructor(public readonly kind: McpImportFailureKind) {
    super({
      busy: uiText("an_import_is_already_in_progress_wait_for_completion_th_fb46ceab"),
      rejected: uiText("the_server_rejected_the_import_without_committing_confi_32d442f4"),
      uncertain: uiText("the_import_result_cannot_be_confirmed_yet_further_opera_2d04c1a1"),
      not_applied: uiText("the_actual_list_was_checked_automatically_this_configur_99fce191"),
      list_changed: uiText("the_server_list_has_changed_review_the_preview_and_conf_2e03f9bc"),
      list_unavailable: uiText("the_current_server_list_could_not_be_confirmed_refresh__986de92b"),
    }[kind]);
    this.name = "McpImportFailure";
  }
}

export function readMcpImportResult(raw: unknown, request: McpImportRequest): McpImportResult {
  const ids = Object.keys(request.mcpServers);
  if (!isMcpRecord(raw) || raw.mode !== request.mode || !integer(raw.added) || !integer(raw.updated) || !integer(raw.removed) ||
    (raw.added as number) + (raw.updated as number) !== ids.length || (request.mode === "merge" && raw.removed !== 0) ||
    !strings(raw.server_ids) || mcpIdsKey(raw.server_ids as string[]) !== mcpIdsKey(ids) ||
    (raw.start_errors !== undefined && (!Array.isArray(raw.start_errors) || raw.start_errors.length > 0))) {
    throw new McpImportFailure("uncertain");
  }
  return { mode: request.mode, added: raw.added as number, updated: raw.updated as number, removed: raw.removed as number, server_ids: ids.sort() };
}
