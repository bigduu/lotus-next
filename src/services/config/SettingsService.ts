/**
 * Settings Service
 *
 * Service for managing application settings, including provider configuration.
 */

import { credentialChange, type CredentialChange } from "@/lib/maskedSettingsValue";
import { apiClient } from "../api";
import type {
  ProviderInstance,
  CreateProviderInstanceRequest,
  UpdateProviderInstanceRequest,
} from "@shared/types/providerConfig";
import type { ProviderCatalog, ProviderModelDescriptor } from "@shared/types/providerModelRef";

export interface TailscaleAccessStatus {
  state: "not_installed" | "unavailable" | "disconnected" | "login_required"
    | "device_approval_required" | "password_required" | "https_required" | "ready"
    | "starting" | "active" | "port_in_use" | "tailnet_changed" | "serve_failed";
  enabled: boolean;
  tailnet: string | null;
  url: string | null;
  action_url: string | null;
}

export type TailscaleAccessAction = "connect" | "enable" | "disable";

export type PairingMode = "plan" | "default" | "acceptEdits" | "bypassPermissions";
export type PairingCommand =
  | { action: "invite"; address: string; cluster: string; advertise: boolean }
  | { action: "join"; link: string; fingerprint?: string; label: string; workspace: string; mode: PairingMode; allow_bypass?: true }
  | { action: "approve"; id: string; code: string }
  | { action: "revoke"; id: string }
  | { action: "stop" | "cancel" | "leave" };

// ── Fetch Models response types ─────────────────────────────────

export interface ProviderFetchResult {
  provider: string;
  models?: ProviderModelDescriptor[];
  error?: string;
  error_code?: string;
}

export interface FetchModelsResponse {
  fetched: ProviderFetchResult[];
}

// ── Env Vars types ──────────────────────────────────────────────

export interface EnvVarResponse {
  name: string;
  /** Plaintext for non-secrets; omitted entirely for secrets. */
  value?: string;
  secret: boolean;
  /** Whether a real value is configured (useful for secrets where value is masked). */
  has_value: boolean;
  description?: string;
}

export interface EnvVarsListResponse {
  /** Env section revision to bind to the next mutation. */
  revision: number;
  entries: EnvVarResponse[];
}

/** Typed section document plus the CAS revision it was read at. */
export interface TypedSectionEnvelope<T> {
  data: T
  revision: number
  loaded_at: string
  source_path: string
  source_kind: string
  status: string
  last_error: string | null
}

/** `core.json` `llm_retry` sub-object (initial-request retry policy). */
export interface LlmRetryConfig {
  max_attempts: number
  attempt_timeout_ms: number
  total_budget_ms: number
  base_delay_ms: number
  max_delay_ms: number
}

/** The `core` section fields this panel reads and preserves. */
export interface CoreSectionData {
  llm_retry?: LlmRetryConfig
  [key: string]: unknown
}

export interface UpsertEnvVarRequest {
  name: string;
  value: string;
  secret: boolean;
  description?: string;
}

function envMutation(entry: UpsertEnvVarRequest) {
  if (!entry.secret) return entry;
  const { value, ...metadata } = entry;
  return { ...metadata, credential_change: credentialChange(value, true) };
}

export interface ReplaceEnvVarsRequest {
  entries: UpsertEnvVarRequest[];
}

// ── Default session permission mode ─────────────────────────────
// The durable permission-policy seed stamped onto NEW sessions
// ("default" | "bypass" | "auto"), editable from Settings → Permissions.

export type SessionPermissionModeValue = "default" | "bypass" | "auto";

export interface DefaultSessionPermissionMode {
  mode: SessionPermissionModeValue;
  supervisor_approval_handoff_enabled?: boolean;
  /** Store revision for CAS on update. */
  revision: number;
  loaded_at: string;
  status: string;
  last_error?: string | null;
}

// ── Cluster Fabric types ────────────────────────────────────────
//
// Auth contains public metadata only. The editor reads status separately.
export type SshAuth =
  | { method: "system_ssh_config" }
  | { method: "password" }
  | { method: "private_key"; private_key_path?: string };

type SshField = "password" | "private_key" | "passphrase";
type SshStatus = Record<SshField, { state: "configured" | "from_env" | "missing" | "error" }>;

export type NodePlacement =
  | { type: "local" }
  | {
      type: "ssh";
      host: string;
      port: number;
      username: string;
      auth: SshAuth;
      host_key_fingerprint?: string;
    };

export type TrustLevel = "trusted" | "untrusted";

export type NodeStatus =
  | "not_deployed"
  | "deploying"
  | "running"
  | "unreachable"
  | "stopped"
  | "failed";

export interface DeployProfile {
  artifact_path?: string;
  artifact_sha256?: string;
  remote_dir?: string;
  default_role?: string;
  model?: string;
  workspace?: string;
  /** Auto-redeploy this node when the health monitor finds its worker gone. */
  auto_recover?: boolean;
}

export type NodeAction = "test" | "echo" | "deploy" | "stop";

export interface NodeState {
  status: NodeStatus;
  worker_id?: string;
  remote_pid?: number;
  log_path?: string;
  deployed_at?: string;
  last_health?: string;
  last_error?: string;
}

export interface FabricNode {
  credentials?: SshStatus;
  id: string;
  label: string;
  placement: NodePlacement;
  trust_level: TrustLevel;
  deploy: DeployProfile;
  state?: NodeState | null;
  enabled: boolean;
}

export interface FabricCluster {
  name: string;
  description?: string;
  node_ids: string[];
}

export interface FabricListResponse {
  credential_status: Record<string, SshStatus>;
  nodes: FabricNode[];
  clusters: FabricCluster[];
}

export interface NodeUpsertRequest {
  expected_revision: number;
  credential_changes: Record<SshField, CredentialChange>;
  label: string;
  placement: NodePlacement;
  trust_level?: TrustLevel;
  deploy?: DeployProfile;
  enabled?: boolean;
}

export interface ClusterUpsertRequest {
  expected_revision: number;
  name: string;
  description?: string;
  node_ids: string[];
}

/**
 * Settings Service
 *
 * Handles all settings-related API calls to the backend.
 */
export class SettingsService {
  getTailscaleAccess(signal?: AbortSignal): Promise<TailscaleAccessStatus> {
    return apiClient.getOnce("/bamboo/tailscale", { signal });
  }

  setTailscaleAccess(action: TailscaleAccessAction): Promise<TailscaleAccessStatus> {
    return apiClient.postOnce("/bamboo/tailscale", { action }, { logicalTimeoutMs: 25_000 });
  }

  /**
   * Reload configuration (apply changes)
   */
  async reloadConfig(): Promise<void> {
    return apiClient.post<void>("/bamboo/settings/reload");
  }

  /**
   * Get the configured "always ask" permission rules — tool-call patterns that
   * force a user confirmation even under bypass mode (e.g. "Bash(rm -rf *)").
   */
  async getPermissionAskRules(): Promise<string[]> {
    const response = await apiClient.get<{ rules: string[] }>("/bamboo/permission/ask-rules");
    return response.rules;
  }

  /**
   * Replace the "always ask" permission rules. Returns the persisted list
   * (blank entries are dropped server-side).
   */
  async updatePermissionAskRules(rules: string[]): Promise<string[]> {
    const response = await apiClient.put<{ rules: string[] }>("/bamboo/permission/ask-rules", {
      rules,
    });
    return response.rules;
  }

  /**
   * Get the default session permission mode stamped onto NEW sessions
   * ("default" | "bypass" | "auto") from the durable permission policy.
   */
  async getDefaultSessionPermissionMode(): Promise<DefaultSessionPermissionMode> {
    return apiClient.get<DefaultSessionPermissionMode>("/bamboo/permission/default-session-mode", { cache: "no-store" });
  }

  /**
   * Replace the default session permission mode. Send the revision from GET
   * to keep the store-level CAS; a conflict rejects with an error.
   */
  async updateDefaultSessionPermissionMode(
    mode: SessionPermissionModeValue,
    expectedRevision?: number,
  ): Promise<DefaultSessionPermissionMode> {
    return apiClient.put<DefaultSessionPermissionMode>("/bamboo/permission/default-session-mode", {
      mode,
      expected_revision: expectedRevision,
    });
  }

  async updateSupervisorApprovalHandoff(
    enabled: boolean,
    expectedRevision: number,
  ): Promise<DefaultSessionPermissionMode> {
    return apiClient.put<DefaultSessionPermissionMode>("/bamboo/permission/supervisor-handoff", {
      enabled,
      expected_revision: expectedRevision,
    });
  }

  /**
   * Fetch the full provider catalog (used by ProviderModelPicker).
   */
  async getProviderCatalog(): Promise<ProviderCatalog> {
    return apiClient.get<ProviderCatalog>("/bamboo/provider-catalog");
  }

  /**
   * Fetch model lists from one or all providers via the catalog.
   *
   * If `provider` is specified, fetches models for that single provider.
   * If omitted, fetches models from all configured providers.
   */
  async fetchCatalogModels(provider?: string): Promise<FetchModelsResponse> {
    const body = provider ? { provider } : {};
    return apiClient.post<FetchModelsResponse>("/bamboo/provider-catalog/fetch-models", body);
  }

  // ── Provider Instances (multi-instance) ──────────────────────────

  /** Get the canonical provider instances and model preferences snapshot. */
  async getProviderInstances(): Promise<unknown> {
    return apiClient.get<unknown>("/bamboo/settings/provider-instances", { cache: "no-store" });
  }

  /**
   * Create a new provider instance.
   */
  async createProviderInstance(request: CreateProviderInstanceRequest): Promise<ProviderInstance> {
    return apiClient.postOnce<ProviderInstance>("/bamboo/settings/provider-instances", request);
  }

  async getProviderCreateOperation(operationId: string): Promise<unknown> {
    return apiClient.get(
      `/bamboo/settings/provider-instances/operations/${encodeURIComponent(operationId)}`,
      { cache: "no-store" },
    );
  }

  /**
   * Update an existing provider instance.
   */
  async updateProviderInstance(
    instanceId: string,
    request: UpdateProviderInstanceRequest,
  ): Promise<ProviderInstance> {
    return apiClient.put<ProviderInstance>(
      `/bamboo/settings/provider-instances/${encodeURIComponent(instanceId)}`,
      request,
    );
  }

  /**
   * Delete a provider instance.
   */
  async deleteProviderInstance(instanceId: string): Promise<void> {
    return apiClient.delete<void>(
      `/bamboo/settings/provider-instances/${encodeURIComponent(instanceId)}`,
    );
  }

  // ── Env Vars ────────────────────────────────────────────────────

  /** Read the current validated section, including its health. */
  async getTypedSection<T>(section: string): Promise<TypedSectionEnvelope<T>> {
    return apiClient.get<TypedSectionEnvelope<T>>(
      `/bamboo/config/sections/${encodeURIComponent(section)}`,
    );
  }

  /** The base contains the original values of the edited fields only. */
  async patchTypedSection<T>(section: string, base: unknown, changes: unknown): Promise<TypedSectionEnvelope<T>> {
    return apiClient.patch<TypedSectionEnvelope<T>>(
      `/bamboo/config/sections/${encodeURIComponent(section)}`, { base, changes },
    );
  }

  /**
   * List all environment variables (secrets are masked).
   */
  async getEnvVars(): Promise<EnvVarsListResponse> {
    return apiClient.get<EnvVarsListResponse>("/bamboo/env-vars");
  }

  /**
   * Create or update a single environment variable.
   */
  async upsertEnvVar(
    entry: UpsertEnvVarRequest,
    expectedRevision: number,
  ): Promise<EnvVarsListResponse> {
    return apiClient.post<EnvVarsListResponse>("/bamboo/env-vars", {
      expected_revision: expectedRevision,
      ...envMutation(entry),
    });
  }

  /**
   * Delete an environment variable by name.
   */
  async deleteEnvVar(name: string, expectedRevision: number): Promise<EnvVarsListResponse> {
    return apiClient.delete<EnvVarsListResponse>(
      `/bamboo/env-vars/${encodeURIComponent(name)}?expected_revision=${expectedRevision}`,
    );
  }

  /**
   * Replace the entire env vars list (bulk save).
   */
  async replaceEnvVars(
    entries: UpsertEnvVarRequest[],
    expectedRevision: number,
  ): Promise<EnvVarsListResponse> {
    return apiClient.post<EnvVarsListResponse>("/bamboo/env-vars/replace", {
      expected_revision: expectedRevision,
      entries: entries.map(envMutation),
    });
  }

  // ── Cluster Fabric ────────────────────────────────────────────

  placementDecision(signal: AbortSignal) {
    return apiClient.getOnce<unknown>("/bamboo/settings/placement-decision", { signal, cache: "no-store" });
  }

  pairingStatus(signal: AbortSignal) {
    return apiClient.getOnce<unknown>("/bamboo/settings/pairing", { signal, cache: "no-store" });
  }

  discoverPairingHosts(signal: AbortSignal) {
    return apiClient.postOnce<unknown>("/bamboo/settings/pairing/discover", {}, { signal, logicalTimeoutMs: 10_000 });
  }

  updatePairing({ action, ...request }: PairingCommand, revision: string, signal: AbortSignal) {
    return apiClient.postOnce<unknown>(`/bamboo/settings/pairing/${action}`, {
      ...request, expected_revision: revision,
    }, { signal, logicalTimeoutMs: 15_000 });
  }

  async listNodes() {
    const { data, revision } = await this.getTypedSection<FabricListResponse>("cluster-fabric");
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid cluster revision");
    const nodes = data.nodes.map((node): FabricNode => {
      const target = node.placement;
      const status = data.credential_status[node.id];
      if (target.type === "local") return node;
      // Never retain inline SSH values from a malformed or older response.
      const auth: SshAuth = target.auth.method === "private_key"
        ? { method: "private_key", private_key_path: target.auth.private_key_path }
        : { method: target.auth.method };
      if (!status || !status.password || !status.passphrase || !status.private_key) {
        throw new Error("SSH credential status is unavailable");
      }
      return { ...node, placement: { ...target, auth }, credentials: status };
    });
    return { nodes, clusters: data.clusters, revision };
  }

  async createNode(req: NodeUpsertRequest): Promise<void> {
    await apiClient.postOnce("/bamboo/settings/nodes", req);
  }

  async updateNode(id: string, req: NodeUpsertRequest): Promise<void> {
    await apiClient.putOnce(`/bamboo/settings/nodes/${encodeURIComponent(id)}`, req);
  }

  async deleteNode(id: string, revision: number): Promise<void> {
    await apiClient.deleteOnce(`/bamboo/settings/nodes/${encodeURIComponent(id)}?expected_revision=${revision}`);
  }

  async createCluster(req: ClusterUpsertRequest): Promise<void> {
    await apiClient.postOnce("/bamboo/settings/clusters", req);
  }

  async updateCluster(name: string, req: ClusterUpsertRequest): Promise<void> {
    await apiClient.putOnce(`/bamboo/settings/clusters/${encodeURIComponent(name)}`, req);
  }

  async deleteCluster(name: string, revision: number): Promise<void> {
    await apiClient.deleteOnce(`/bamboo/settings/clusters/${encodeURIComponent(name)}?expected_revision=${revision}`);
  }

  /** The Host verifies an echo worker during deployment. Never replay a deployment or stop. */
  async nodeAction(id: string, action: NodeAction, revision: number): Promise<void> {
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid cluster revision");
    const endpoint = action === "echo" ? "deploy" : action;
    const query = new URLSearchParams({ expected_revision: String(revision) });
    if (action === "echo") query.set("echo", "true");
    const result = await apiClient.postOnce<{
      id: string; revision: number; ok?: boolean; preflight?: string; state?: NodeState;
    }>(`/bamboo/settings/nodes/${encodeURIComponent(id)}/${endpoint}?${query}`, {}, { logicalTimeoutMs: 120_000 });
    const confirmed = action === "test"
      ? result.ok === true && typeof result.preflight === "string" && result.revision === revision
      : action === "stop"
        ? result.state?.status === "stopped"
        : result.state?.status === "running" && typeof result.state.worker_id === "string" && result.state.worker_id.trim();
    if (!confirmed || result.id !== id || !Number.isSafeInteger(result.revision) || result.revision < revision) {
      throw new Error("Unconfirmed node action");
    }
  }

  /** Read a node's persisted lifecycle state. */
  async nodeStatus(id: string): Promise<{ id: string; enabled: boolean; state: NodeState | null }> {
    return apiClient.get(`/bamboo/settings/nodes/${encodeURIComponent(id)}/status`);
  }

  /** Tail a node worker's log (last `lines` lines). */
  async nodeLogs(id: string, lines = 200): Promise<{ id: string; logs: string }> {
    return apiClient.get(`/bamboo/settings/nodes/${encodeURIComponent(id)}/logs?lines=${lines}`);
  }
}

/**
 * Singleton instance
 */
export const settingsService = new SettingsService();
