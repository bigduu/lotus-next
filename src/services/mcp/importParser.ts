import type { uiEnUs } from "../../shared/i18n/resources/ui-en-US"
import { MCP_SERVER_ID_PATTERN, type McpImportRequest, type TransportConfig } from "./types"
type Text = (key:keyof typeof uiEnUs, values?:{v0:number;v1:string})=>string

export const MAX_MCP_IMPORT_BYTES = 1024 * 1024;
const MAX_SERVERS = 500;
export const isMcpRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const has = (object: Record<string, unknown>, key: string) => Object.hasOwn(object, key);
const only = (object: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(object).every((key) => keys.includes(key));
const string = (value: unknown) => typeof value === "string";
const boolean = (value: unknown) => typeof value === "boolean";
const strings = (value: unknown) => Array.isArray(value) && value.every(string);
const stringMap = (value: unknown) => isMcpRecord(value) && Object.values(value).every(string);
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const optional = (object: Record<string, unknown>, key: string, valid: (value: unknown) => boolean, nullable = false) =>
  !has(object, key) || (nullable && object[key] === null) || valid(object[key]);
const commonKeys = ["id", "name", "enabled", "request_timeout_ms", "healthcheck_interval_ms", "reconnect", "allowed_tools", "denied_tools"];
const stdioKeys = ["command", "args", "cwd", "env", "env_encrypted", "env_credential_refs", "startup_timeout_ms"];
const remoteKeys = ["url", "headers", "connect_timeout_ms"];
const flatKeys = [...commonKeys, ...stdioKeys, ...remoteKeys, "disabled", "transport_kind", "headers_encrypted", "header_credential_refs"];

function validHeaders(value: unknown, flat: boolean): boolean {
  if (flat && (value === null || stringMap(value))) return true;
  return Array.isArray(value) && value.every((header) => isMcpRecord(header) &&
    only(header, ["name", "value", "value_encrypted", "credential_ref"]) &&
    typeof header.name === "string" && Boolean(header.name.trim()) &&
    optional(header, "value", string) && optional(header, "value_encrypted", string, true) &&
    optional(header, "credential_ref", string, true));
}

function validCommon(entry: Record<string, unknown>, flat: boolean): boolean {
  if (!optional(entry, "name", string, true) || !optional(entry, "enabled", boolean, flat) ||
    !optional(entry, "allowed_tools", strings) || !optional(entry, "denied_tools", strings) ||
    !optional(entry, "request_timeout_ms", integer, flat) ||
    !optional(entry, "healthcheck_interval_ms", integer, flat)) return false;
  if (!has(entry, "reconnect") || (flat && entry.reconnect === null)) return true;
  const reconnect = entry.reconnect;
  return isMcpRecord(reconnect) && only(reconnect, ["enabled", "initial_backoff_ms", "max_backoff_ms", "max_attempts"]) &&
    optional(reconnect, "enabled", boolean) && optional(reconnect, "initial_backoff_ms", integer) &&
    optional(reconnect, "max_backoff_ms", integer) &&
    optional(reconnect, "max_attempts", (value) => integer(value) && (value as number) <= 0xffff_ffff);
}

export interface McpImportPreviewServer {
  id: string;
  transport: TransportConfig["type"];
  enabled: boolean;
}
export interface ParsedMcpImport {
  mcpServers: Record<string, unknown>;
  servers: McpImportPreviewServer[];
}
export type McpImportValidation = { ok: true; value: ParsedMcpImport } | { ok: false; error: string };

/** Mirrors only the supported map shapes. Never returns parser text or secret values. */
export function parseMcpImportLocalized(text: string,uiText:Text): McpImportValidation {
  const fail = (error: string): McpImportValidation => ({ ok: false, error });
  if (!text.trim()) return fail(uiText("provide_a_complete_json_configuration_containing_a_mcps_2e2c18b7"));
  if (text.length > MAX_MCP_IMPORT_BYTES || new TextEncoder().encode(text).length > MAX_MCP_IMPORT_BYTES) {
    return fail(uiText("json_configuration_must_be_at_most_1_mib_9939f15a"));
  }
  let root: unknown;
  try { root = JSON.parse(text); } catch { return fail(uiText("invalid_json_check_quotes_commas_and_brackets_error_det_f1e650ac")); }
  if (!isMcpRecord(root) || !only(root, ["mcpServers"]) || !isMcpRecord(root.mcpServers)) {
    return fail(uiText("only_a_complete_mcpservers_server_id_object_is_supporte_afa6183d"));
  }
  const entries = Object.entries(root.mcpServers);
  if (!entries.length) return fail(uiText("mcpservers_cannot_be_empty_import_cannot_clear_all_serv_570ab194"));
  if (entries.length > MAX_SERVERS) return fail(uiText("import_at_most_500_servers_at_a_time_4dd89598"));
  if (has(root.mcpServers, "servers")) return fail(uiText("legacy_servers_lists_are_unsupported_servers_is_a_reser_47c104f7"));
  const servers: McpImportPreviewServer[] = [];
  for (const [index, [id, raw]] of entries.entries()) {
    const invalid = (reason: string) => fail(uiText("entry_82cdfe37", { v0: index + 1, v1: reason }));
    // Unlike form input, map keys cannot be trimmed without changing the target ID.
    if (id !== id.trim() || !MCP_SERVER_ID_PATTERN.test(id)) return invalid(uiText("server_ids_may_contain_only_letters_digits_and_without__ab6bab76"));
    if (!isMcpRecord(raw)) return invalid(uiText("server_configuration_must_be_an_object_8ae12c4c"));
    const internal = has(raw, "transport");
    if (internal && has(raw, "disabled")) return invalid(uiText("use_enabled_for_internal_transport_configuration_the_ba_83e877c7"));
    if (!only(raw, internal ? [...commonKeys, "transport"] : flatKeys)) {
      return invalid(uiText("unsupported_or_mixed_fields_for_http_use_transport_kind_7577394c"));
    }
    if (!validCommon(raw, !internal) || !optional(raw, "disabled", boolean)) return invalid(uiText("invalid_types_for_enabled_state_tool_list_or_timeout_se_c69275c8"));
    const transport = internal ? raw.transport : raw;
    if (!isMcpRecord(transport)) return invalid(uiText("transport_must_be_an_object_1b0b3231"));
    let kind: TransportConfig["type"];
    if (internal) {
      if (transport.type !== "stdio" && transport.type !== "streamable_http") return invalid(uiText("unsupported_transport_type_5751fa29"));
      kind = transport.type;
      if (!only(transport, ["type", ...(kind === "stdio" ? stdioKeys : remoteKeys)])) return invalid(uiText("transport_contains_unsupported_fields_379bbbcd"));
    } else {
      const command = raw.command !== undefined && raw.command !== null;
      const url = raw.url !== undefined && raw.url !== null;
      if (command === url) return invalid(uiText("provide_either_command_or_url_not_both_c8e9f37c"));
      if (raw.transport_kind !== undefined && raw.transport_kind !== null &&
        (command || raw.transport_kind !== "streamable_http")) return invalid(uiText("transport_kind_supports_only_remote_sse_or_streamable_h_647a07bf"));
      kind = command ? "stdio" : "streamable_http";
      if (!only(raw, [...commonKeys, "disabled", ...(kind === "stdio" ? stdioKeys : [...remoteKeys, "transport_kind", "headers_encrypted", "header_credential_refs"])])) {
        return invalid(uiText("do_not_mix_fields_from_different_transport_types_0c9b1f51"));
      }
    }
    if (kind === "stdio") {
      if (typeof transport.command !== "string" || !transport.command.trim() ||
        !optional(transport, "args", strings) || !optional(transport, "cwd", string, true) ||
        !optional(transport, "startup_timeout_ms", integer, !internal)) return invalid(uiText("invalid_stdio_command_arguments_working_directory_or_st_d88fa0a6"));
      for (const key of ["env", "env_encrypted", "env_credential_refs"]) {
        if (!optional(transport, key, stringMap)) return invalid(uiText("environment_variables_and_credential_references_must_be_aa85c455"));
      }
    } else {
      try {
        if (typeof transport.url !== "string" || !["http:", "https:"].includes(new URL(transport.url).protocol)) return invalid(uiText("remote_urls_must_use_http_or_https_290c9d54"));
      } catch { return invalid(uiText("invalid_remote_url_format_161cb180")); }
      if (!optional(transport, "headers", (value) => validHeaders(value, !internal)) ||
        !optional(transport, "connect_timeout_ms", integer, !internal) ||
        !optional(raw, "headers_encrypted", stringMap) || !optional(raw, "header_credential_refs", stringMap)) return invalid(uiText("invalid_headers_or_connection_timeout_header_values_mus_ac9684fd"));
    }
    // Internal enabled defaults true; flat enabled overrides !disabled. Map ID wins.
    servers.push({ id, transport: kind, enabled: typeof raw.enabled === "boolean" ? raw.enabled : internal || !raw.disabled });
  }
  return { ok: true, value: { mcpServers: root.mcpServers, servers } };
}

export const mcpIdsKey = (ids: readonly string[]) => JSON.stringify([...ids].sort());
export function previewMcpImport(incomingIds: string[], existingIds: string[], mode: McpImportRequest["mode"]) {
  const incoming = new Set(incomingIds);
  const existing = new Set(existingIds);
  return {
    added: incomingIds.filter((id) => !existing.has(id)),
    updated: incomingIds.filter((id) => existing.has(id)),
    removed: mode === "replace" ? existingIds.filter((id) => !incoming.has(id)).sort() : [],
  };
}

export { string as isMcpString, strings as isMcpStringArray, integer as isMcpInteger }
