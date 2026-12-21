/**
 * Plugin Service
 *
 * Talks to bamboo's `/api/v1/plugins` endpoints. Every response is
 * parsed defensively (never trust the raw JSON shape), mirroring the
 * normalize* pattern in mcp/McpService.ts.
 */
import { isRecord, nonemptyString, parseJianduSetup, parseNovaAppSetup } from "./setupValidation";
export { parseJianduSetup, parseNovaAppSetup } from "./setupValidation";
import { isStableVersion } from "../../lib/settings/officialPlugins";
import { isRegistryName } from "./npmSource";
import { apiClient, isApiError } from "../api";
import type {
  InstalledPluginView,
  JianduSetupReport,
  NovaAppSetupReport,
  PluginApiRecord,
  PluginListResponse,
  PluginSourceSpec,
  PluginStatus,
  RegisteredResources,
} from "./types";

const parseStatus = (value: unknown): PluginStatus => {
  return value === "installing" ? "installing" : "installed";
};

const normalizeStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const filtered = value.filter((item): item is string => typeof item === "string");
  return filtered.length > 0 ? filtered : undefined;
};

/** Sub-arrays are omitted (not empty-array) by the backend when unused — keep that contract. */
const normalizeRegistered = (value: unknown): RegisteredResources => {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  const registered: RegisteredResources = {};
  const mcpServerIds = normalizeStringArray(record.mcp_server_ids);
  const presetIds = normalizeStringArray(record.preset_ids);
  const skillDirs = normalizeStringArray(record.skill_dirs);
  const workflowFilenames = normalizeStringArray(record.workflow_filenames);
  if (mcpServerIds) registered.mcp_server_ids = mcpServerIds;
  if (presetIds) registered.preset_ids = presetIds;
  if (skillDirs) registered.skill_dirs = skillDirs;
  if (workflowFilenames) registered.workflow_filenames = workflowFilenames;
  return registered;
};

const normalizeSource = (value: unknown): PluginSourceSpec => {
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "local_dir" && typeof record.path === "string") {
      return { type: "local_dir", path: record.path };
    }
    if (record.type === "local_archive" && typeof record.path === "string") {
      return { type: "local_archive", path: record.path };
    }
    if (record.type === "npm" && nonemptyString(record.package) && nonemptyString(record.version)) {
      const registry = isRecord(record.bundle) ? record.bundle.registry : undefined;
      return { type: "npm", package: record.package, version: record.version,
        ...(isRegistryName(registry) ? { registry } : {}) };
    }
    if (record.type === "url" && typeof record.url === "string") {
      return {
        type: "url",
        url: record.url,
        sha256: typeof record.sha256 === "string" ? record.sha256 : undefined,
      };
    }
  }
  // Malformed/missing source — fall back rather than throw so the list still renders.
  return { type: "local_dir", path: "" };
};

const normalizePlugin = (record: PluginApiRecord): InstalledPluginView => ({
  id: typeof record.id === "string" ? record.id : "",
  name: typeof record.name === "string" ? record.name : undefined,
  version: typeof record.version === "string" ? record.version : "",
  source: normalizeSource(record.source),
  status: parseStatus(record.status),
  registered: normalizeRegistered(record.registered),
});

/**
 * Extract the backend's finite failure reason from an official desktop rejection.
 *
 * The server normally answers `409 {"error":{"type":"official_nova_unavailable","reason":"…"}}`.
 * `ApiError.message` only carries the generic HTTP status text for that shape, so
 * the reason has to be read from the preserved raw body. Without it the UI can
 * only say "not confirmed", which hides the one actionable fact — e.g. a release
 * asset whose bytes no longer match the accepted checksum.
 */
export const desktopActionReason = (app: "nova" | "jiandu", error: unknown): string | null => {
  if (!isApiError(error) || typeof error.body !== "string") return null;
  try {
    const body = JSON.parse(error.body) as { error?: { type?: unknown; reason?: unknown } };
    // Older Nova installers sent only the checksum reason on conflict.
    if (app === "nova" && error.status === 409 && body.error?.type === undefined
        && body.error?.reason === "archive_checksum_mismatch") return body.error.reason;
    if (body.error?.type !== `official_${app}_unavailable`) return null;
    const reason = body.error.reason;
    // The Nova installer returns 400 for an artifact that changed before submission.
    if (error.status !== 409 && !(app === "nova" && error.status === 400 && reason === "artifact_changed")) return null;
    // Reasons are short, stable identifiers — never render arbitrary server text.
    return typeof reason === "string" && /^[a-z0-9_]{1,64}$/.test(reason) ? reason : null;
  } catch {
    return null;
  }
};

// Three authorized mirrors can take 110s plus probes and staging. Never replay a POST.
const installOptions = { logicalTimeoutMs: 180_000 };
// Desktop staging may also include launch verification, one repair and rollback.
const desktopOptions = { logicalTimeoutMs: 360_000 };

function novaLaunchReceipt(value: unknown) {
  return isRecord(value) && value.launch_result !== undefined ? parseNovaAppSetup(value) : undefined;
}

export class PluginService {
  async getOfficialVersion(id: "nova" | "jiandu"): Promise<string> {
    const result = await apiClient.getOnce<unknown>(`plugins/official/${id}/release`, { cache: "no-store" });
    if (!isRecord(result) || result.id !== id || !isStableVersion(result.version)) {
      throw new Error("Invalid plugin release");
    }
    return result.version;
  }

  async trustOfficialJiandu(report: JianduSetupReport): Promise<void> {
    const action = parseJianduSetup(report).trust_action;
    if (!action?.available) throw new Error("Jiandu publisher trust could not be verified.");
    await apiClient.post<unknown>("plugins/official/jiandu/trust", {
      expected_revision: action.expected_revision,
      expected_public_key: action.publisher.public_key,
    });
  }

  async getNovaAppSetup(): Promise<NovaAppSetupReport> {
    return parseNovaAppSetup(await apiClient.get<unknown>("plugins/nova/app", { cache: "no-store" }));
  }

  async startNovaApp(report: NovaAppSetupReport): Promise<void> {
    if (!report.start?.available || !report.observation || !report.app?.version) {
      throw new Error("Nova app start could not be verified.");
    }
    const result = await apiClient.post<unknown>("plugins/nova/app/start", {
      observed_at: report.observation.observed_at,
      app_version: report.app.version,
    });
    if (!isRecord(result) || result.action !== "start_requested") {
      throw new Error("Nova app start could not be confirmed.");
    }
    parseNovaAppSetup(result.setup);
  }

  async installNovaApp(artifactId: string) {
    const result = await apiClient.postOnce<unknown>("plugins/nova/app/install", { artifact_id: artifactId }, desktopOptions);
    return novaLaunchReceipt(result);
  }

  async updateNovaApp(report: NovaAppSetupReport) {
    const { update, app, artifact } = parseNovaAppSetup(report);
    if (!update?.available || !app?.version || !artifact) {
      throw new Error("Nova app update could not be verified.");
    }
    // The host must compare these with its own current state before replacing the app.
    const result = await apiClient.postOnce<unknown>("plugins/nova/app/update", {
      artifact_id: artifact.artifact_id,
      app_version: app.version,
    }, desktopOptions);
    return novaLaunchReceipt(result);
  }

  async getJianduSetup(): Promise<JianduSetupReport> {
    return parseJianduSetup(await apiClient.get<unknown>("plugins/jiandu/setup", { cache: "no-store" }));
  }

  async changeJianduApp(report: JianduSetupReport, action: "install" | "update") {
    const { desktop } = parseJianduSetup(report);
    if (!desktop?.[action]?.available || !desktop.artifact || !desktop.app) {
      throw new Error("Jiandu app action could not be verified.");
    }
    // Never use the npm installer or forward paths, download locations or signing options.
    const result = await apiClient.postOnce<unknown>(`plugins/jiandu/app/${action}`, {
      artifact_id: desktop.artifact.artifact_id,
      ...(action === "update" ? { app_version: desktop.app.version } : {}),
    }, desktopOptions);
    return isRecord(result) && isRecord(result.desktop) && result.desktop.launch_result !== undefined
      ? parseJianduSetup(result).desktop : undefined;
  }

  async installOfficialJiandu(version: string): Promise<void> {
    // The source-fixed installer returns InstalledPluginView (201), not setup.
    // Only a subsequent fresh setup GET can authorize external-client copying.
    await apiClient.postOnce<unknown>("plugins/official/jiandu/install", { version }, installOptions);
  }

  async listPlugins(): Promise<InstalledPluginView[]> {
    const response = await apiClient.get<PluginListResponse>("plugins");
    const ids = new Set<string>();
    if (!Array.isArray(response?.plugins) || !response.plugins.every((plugin) => {
      if (!plugin || typeof plugin.id !== "string" || !plugin.id.trim() || ids.has(plugin.id) ||
        (plugin.status !== "installed" && plugin.status !== "installing")) return false;
      ids.add(plugin.id);
      return true;
    })) throw new Error("Plugin inventory could not be verified.");
    return response.plugins.map(normalizePlugin);
  }

  async installPlugin(source: PluginSourceSpec): Promise<InstalledPluginView> {
    const view = await apiClient.postOnce<PluginApiRecord>("plugins/install", { source }, installOptions);
    return normalizePlugin(view ?? {});
  }

  async updatePlugin(id: string, source: PluginSourceSpec): Promise<InstalledPluginView> {
    const view = await apiClient.postOnce<PluginApiRecord>(
      `plugins/${encodeURIComponent(id)}/update`,
      { source }, installOptions,
    );
    return normalizePlugin(view ?? {});
  }

  async removePlugin(id: string): Promise<void> {
    await apiClient.delete<unknown>(`plugins/${encodeURIComponent(id)}`);
  }
}

export const pluginService = new PluginService();
