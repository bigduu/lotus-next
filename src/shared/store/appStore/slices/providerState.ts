import { createStore } from "zustand/vanilla";
import { getApiErrorCode, isApiError, isRequestError } from "@services/api/errors";
import {
  settingsService,
  type FetchModelsResponse,
} from "@services/config/SettingsService";
import { providerBaseUrlIssueFromResponse, type ProviderBaseUrlIssue } from "@services/config/providerBaseUrl";
import {
  parseProviderInstancesConfig,
  parseProviderInstance,
  findProviderSnapshotRelationIssues,
  ProviderSnapshotValidationError,
  type CreateProviderInstanceRequest,
  type ProviderInstance,
  type ProviderInstancesConfig,
  type ProviderSnapshotRelationIssue,
  type UpdateProviderInstanceRequest,
} from "@shared/types/providerConfig";
import type {
  ProviderModelRef,
  ProviderCatalog,
  ProviderModelDescriptor,
} from "@shared/types/providerModelRef";

export type ProviderStatus =
  | "idle"
  | "loading"
  | "ready"
  | "degraded"
  | "unavailable"
  | "incompatible";

export interface CreateProviderInstanceResult {
  /** The exact validated instance returned by Bamboo, or null for a malformed response. */
  instance: ProviderInstance | null;
  responseValid: boolean;
  /** False means creation succeeded but the canonical collection reload failed. */
  authorityRefreshed: boolean;
  /** True only when the refreshed collection contains the returned instance id. */
  instanceConfirmed: boolean;
}

export class UnconfirmedProviderCreate extends Error {
  constructor() { super("Failed to create provider instance"); }
}

export class ProviderInstanceMutationError extends Error {
  constructor(operation: "create" | "update" | "delete", readonly baseUrlIssue?: ProviderBaseUrlIssue, readonly conflict = false) {
    super(`Failed to ${operation} provider instance`);
  }
}

export interface ProviderCreateAttempt {
  scope: string;
  operationId: string | null;
  hasRequest: boolean;
  phase: "saving" | "checking" | "unconfirmed";
  verification: "unchecked" | "no-receipt" | "list-loaded";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isProviderModelDescriptor = (value: unknown): value is ProviderModelDescriptor => {
  if (!isRecord(value) || !isRecord(value.reference) || !isRecord(value.capabilities)) {
    return false;
  }
  return (
    typeof value.reference.provider === "string" &&
    value.reference.provider.trim().length > 0 &&
    typeof value.reference.model === "string" &&
    value.reference.model.trim().length > 0 &&
    typeof value.display_name === "string" &&
    typeof value.provider_display_name === "string" &&
    typeof value.capabilities.supports_tools === "boolean" &&
    typeof value.capabilities.supports_vision === "boolean" &&
    typeof value.capabilities.supports_reasoning === "boolean"
  );
};

const parseFetchedModels = (value: unknown): ProviderModelDescriptor[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isProviderModelDescriptor)) {
    throw new Error("Provider model refresh returned invalid models");
  }
  return value;
};

export type ProviderModelDiscoveryReason = "authentication" | "endpoint" | "network" | "unknown";

export class ProviderModelDiscoveryError extends Error {
  constructor(readonly reason: ProviderModelDiscoveryReason = "unknown") {
    super("Provider model discovery failed");
    this.name = "ProviderModelDiscoveryError";
  }
}

const discoveryReasonFromCode = (code: unknown): ProviderModelDiscoveryReason => {
  switch (code) {
    case "model_discovery_authentication":
      return "authentication";
    case "model_discovery_endpoint":
      return "endpoint";
    case "model_discovery_network":
      return "network";
    default:
      return "unknown";
  }
};

const filterCatalogModelsForInstance = (
  catalog: ProviderCatalog | null,
  instanceId: string,
): ProviderModelDescriptor[] => {
  if (!catalog?.models || !instanceId.trim()) return [];
  return catalog.models.filter((model) => model.reference.provider === instanceId);
};

export interface ProviderState {
  /** The only authoritative provider state accepted from Bamboo. */
  providerSnapshot: ProviderInstancesConfig | null;
  /** Structurally valid state exposed only to Settings while references are repaired. */
  providerRepairSnapshot: ProviderInstancesConfig | null;
  providerRepairIssues: ProviderSnapshotRelationIssue[];
  providerStatus: ProviderStatus;
  providerError: string | null;
  pendingProviderCreate: ProviderCreateAttempt | null;

  /** Cached provider catalog. It is supplementary server state, not provider authority. */
  catalog: ProviderCatalog | null;
  isCatalogFetching: boolean;
  /** Upstream suggestions awaiting explicit runtime admission. */
  discoveredModelsByProvider: Record<string, ProviderModelDescriptor[]>;

  loadProviderInstances: (background?: boolean) => Promise<ProviderInstancesConfig>;
  /** Revoke saved authority and all earlier supplementary reads after a configuration import. */
  invalidateProviderState: () => void;
  createProviderInstance: (
    request: CreateProviderInstanceRequest,
  ) => Promise<CreateProviderInstanceResult>;
  getProviderCreateOperation: (operationId: string) => Promise<{ instanceId: string; present: boolean } | null>;
  updateProviderInstance: (
    instanceId: string,
    request: UpdateProviderInstanceRequest,
  ) => Promise<ProviderInstancesConfig>;
  deleteProviderInstance: (instanceId: string) => Promise<ProviderInstancesConfig>;
  loadCatalog: () => Promise<void>;
  fetchCatalogModels: (provider?: string) => Promise<FetchModelsResponse>;

  getActiveModel: () => string | undefined;
  getFastModel: () => string | undefined;
  getVisionModel: () => string | undefined;
  isProviderModelRefEnabled: () => boolean;
  getFastModelRef: () => ProviderModelRef | null;
  getVisionModelRef: () => ProviderModelRef | null;
  getModelsForProvider: (instanceId: string) => ProviderModelDescriptor[];
  getProviderInstance: (instanceId: string) => ProviderInstance | undefined;
  getProviderDisplayLabel: (instanceId: string) => string;
}

let providerLoadRevision = 0;
let catalogLoadRevision = 0;
let catalogLoadPromise: Promise<void> | null = null;
let discoveryGeneration = 0;

// A refused original request has no create to recover. Transport failures,
// proxy timeouts, conflicts and server errors can hide a committed write.
const refusedCreateStatuses = new Set([400, 401, 403, 404, 405, 413, 415, 422, 428, 429]);

export const providerStore = createStore<ProviderState>((set, get) => {
  const mutateAndRefresh = async (
    operation: "update" | "delete",
    mutation: () => Promise<unknown>,
    changedConnection?: string,
  ): Promise<ProviderInstancesConfig> => {
    try {
      await mutation();
    } catch (error) {
      // Mutation requests may contain credentials. Never propagate a backend
      // error that could echo the submitted payload into UI state or logs.
      const baseUrlIssue = operation === "update" ? providerBaseUrlIssueFromResponse(error) : undefined;
      throw new ProviderInstanceMutationError(operation, baseUrlIssue, isApiError(error) && error.status === 409);
    }
    if (changedConnection) {
      // A model ID may have different limits on a different endpoint or account.
      // Retire in-flight reads before reloading the authoritative snapshot.
      catalogLoadRevision += 1;
      catalogLoadPromise = null;
      discoveryGeneration += 1;
      set(({ catalog, discoveredModelsByProvider }) => {
        const remaining = { ...discoveredModelsByProvider };
        delete remaining[changedConnection];
        return {
          isCatalogFetching: false,
          discoveredModelsByProvider: remaining,
          catalog: catalog && {
            ...catalog,
            providers: catalog.providers.filter((provider) => provider.id !== changedConnection),
            models: catalog.models.filter((model) => model.reference.provider !== changedConnection),
          },
        };
      });
    }
    return get().loadProviderInstances();
  };

  return {
    providerSnapshot: null,
    providerRepairSnapshot: null,
    providerRepairIssues: [],
    providerStatus: "idle",
    providerError: null,
    pendingProviderCreate: null,
    catalog: null,
    isCatalogFetching: false,
    discoveredModelsByProvider: {},

    invalidateProviderState: () => {
      providerLoadRevision += 1;
      catalogLoadRevision += 1;
      discoveryGeneration += 1;
      catalogLoadPromise = null;
      set({
        providerSnapshot: null, providerRepairSnapshot: null, providerRepairIssues: [],
        providerStatus: "loading", providerError: null,
        catalog: null, discoveredModelsByProvider: {}, isCatalogFetching: false,
      });
    },

    loadProviderInstances: async (background = false) => {
      const revision = ++providerLoadRevision;
      // Mutations revoke stale references immediately. Watcher refreshes
      // keep keyed editors mounted until a validated snapshot arrives.
      if (!background) set({
        providerSnapshot: null,
        providerRepairSnapshot: null,
        providerRepairIssues: [],
        providerStatus: "loading",
        providerError: null,
      });
      try {
        const response = await settingsService.getProviderInstances();
        const snapshot = parseProviderInstancesConfig(response);
        const repairIssues = findProviderSnapshotRelationIssues(snapshot);
        if (revision === providerLoadRevision) {
          const degraded = repairIssues.length > 0;
          set({
            providerSnapshot: degraded ? null : snapshot,
            providerRepairSnapshot: degraded ? snapshot : null,
            providerRepairIssues: repairIssues,
            providerStatus: degraded ? "degraded" : "ready",
            providerError: degraded
              ? `Provider routing or model preferences contain ${repairIssues.length} unknown instance reference${repairIssues.length === 1 ? "" : "s"}`
              : null,
          });
        }
        return snapshot;
      } catch (error) {
        const incompatible = error instanceof ProviderSnapshotValidationError;
        const publicError = incompatible ? error.message : "Provider settings are unavailable";
        // A newer watcher request also owns any pending foreground load.
        const { providerSnapshot, providerRepairSnapshot } = get();
        if (revision === providerLoadRevision && (!background || (!providerSnapshot && !providerRepairSnapshot))) {
          set({
            providerSnapshot: null,
            providerRepairSnapshot: null,
            providerRepairIssues: [],
            providerStatus: incompatible ? "incompatible" : "unavailable",
            providerError: publicError,
          });
        }
        if (incompatible) throw error;
        throw new Error(publicError);
      }
    },

    createProviderInstance: async (request) => {
      let response: unknown;
      try {
        response = await settingsService.createProviderInstance(request);
      } catch (error) {
        if (isApiError(error) && refusedCreateStatuses.has(error.status)) {
          throw new ProviderInstanceMutationError("create", providerBaseUrlIssueFromResponse(error));
        }
        throw new UnconfirmedProviderCreate();
      }
      let created: ProviderInstance | null = null;
      try {
        created = parseProviderInstance(response, "Created provider instance");
      } catch {
        // The HTTP mutation succeeded, so this is partial success even though
        // its malformed response cannot safely drive an instance-scoped fetch.
      }
      try {
        const refreshed = await get().loadProviderInstances();
        const confirmed = refreshed.instances.find((instance) => instance.id === created?.id);
        return {
          instance: confirmed ?? created,
          responseValid: created !== null,
          authorityRefreshed: true,
          instanceConfirmed: confirmed !== undefined,
        };
      } catch {
        // The create request has already committed. Preserve that outcome so
        // callers never invite a duplicate create after a refresh failure.
        return {
          instance: created,
          responseValid: created !== null,
          authorityRefreshed: false,
          instanceConfirmed: false,
        };
      }
    },

    getProviderCreateOperation: async (operationId) => {
      const receipt = await settingsService.getProviderCreateOperation(operationId);
      if (receipt === null) return null;
      if (!isRecord(receipt) || typeof receipt.instance_id !== "string" || !receipt.instance_id.trim()
        || typeof receipt.present !== "boolean") {
        throw new Error("Provider create receipt is invalid");
      }
      return { instanceId: receipt.instance_id, present: receipt.present };
    },

    updateProviderInstance: (instanceId, request) => {
      const config = request.config ?? {};
      const reconnect = ["base_url", "credential_change", "api_key", "target_provider", "request_overrides"]
        .some((key) => key in config);
      return mutateAndRefresh(
        "update",
        () => settingsService.updateProviderInstance(instanceId, request),
        reconnect ? instanceId : undefined,
      );
    },

    deleteProviderInstance: (instanceId) =>
      mutateAndRefresh("delete", () => settingsService.deleteProviderInstance(instanceId), instanceId),

    loadCatalog: () => {
      // StrictMode and provider-authority reloads can remount Settings content.
      // Share one in-flight initial catalog read instead of querying every
      // upstream provider again for the same visible Settings page.
      if (catalogLoadPromise) return catalogLoadPromise;

      const revision = ++catalogLoadRevision;
      let request: Promise<void>;
      request = Promise.resolve()
        .then(() => settingsService.getProviderCatalog())
        .then((catalog) => {
          // Only admitted catalog reads may update runtime model suggestions.
          if (revision === catalogLoadRevision) set({ catalog });
        })
        .catch(() => {
          // Catalog remains a best-effort supplementary cache in this slice.
        })
        .finally(() => {
          if (catalogLoadPromise === request) catalogLoadPromise = null;
        });
      catalogLoadPromise = request;
      return request;
    },

    fetchCatalogModels: async (provider) => {
      const generation = discoveryGeneration;
      set({ isCatalogFetching: true });
      try {
        const response = await settingsService.fetchCatalogModels(provider);
        if (generation !== discoveryGeneration) return response;
        if (!Array.isArray(response.fetched)) {
          throw new Error("Provider model refresh returned an invalid response");
        }
        if (provider) {
          const result = response.fetched.find(
            (item) => isRecord(item) && item.provider === provider,
          );
          if (!result) throw new ProviderModelDiscoveryError();
          if (result.error !== undefined && typeof result.error !== "string") {
            throw new ProviderModelDiscoveryError();
          }
          if (result.error_code !== undefined || result.error?.trim()) {
            throw new ProviderModelDiscoveryError(discoveryReasonFromCode(result.error_code));
          }

          const models = parseFetchedModels(result.models).filter(
            (model) => model.reference.provider === provider,
          );
          set((state) => ({
            discoveredModelsByProvider: {
              ...state.discoveredModelsByProvider,
              [provider]: models,
            },
          }));
          return response;
        }

        const successfulResults = response.fetched.filter(
          (result) =>
            isRecord(result) &&
            typeof result.provider === "string" &&
            result.error_code === undefined &&
            (result.error === undefined || typeof result.error === "string") &&
            !result.error?.trim(),
        );
        const discoveries = Object.fromEntries(successfulResults.map((result) => [
          result.provider,
          parseFetchedModels(result.models).filter(
            (model) => model.reference.provider === result.provider,
          ),
        ]));
        set((state) => ({
          discoveredModelsByProvider: {
            ...state.discoveredModelsByProvider,
            ...discoveries,
          },
        }));
        return response;
      } catch (failure) {
        // Older Hosts can include upstream details in their error message.
        // Use only known codes and typed transport failures.
        if (failure instanceof ProviderModelDiscoveryError) throw failure;
        if (isApiError(failure)) {
          throw new ProviderModelDiscoveryError(discoveryReasonFromCode(getApiErrorCode(failure)));
        }
        if (isRequestError(failure) && (failure.kind === "network" || failure.kind === "timeout")) {
          throw new ProviderModelDiscoveryError("network");
        }
        throw new ProviderModelDiscoveryError();
      } finally {
        if (generation === discoveryGeneration) set({ isCatalogFetching: false });
      }
    },

    getActiveModel: () => {
      if (get().providerStatus !== "ready") return undefined;
      const model = get().providerSnapshot?.defaults?.chat.model.trim();
      return model || undefined;
    },

    getFastModel: () => {
      if (get().providerStatus !== "ready") return undefined;
      const model = get().providerSnapshot?.defaults?.fast?.model.trim();
      return model || get().getActiveModel();
    },

    getVisionModel: () => {
      if (get().providerStatus !== "ready") return undefined;
      const model = get().providerSnapshot?.defaults?.vision?.model.trim();
      return model || get().getActiveModel();
    },

    isProviderModelRefEnabled: () =>
      get().providerStatus === "ready" &&
      get().providerSnapshot?.features?.provider_model_ref === true,

    getFastModelRef: () => {
      if (get().providerStatus !== "ready") return null;
      const defaults = get().providerSnapshot?.defaults;
      if (defaults?.fast?.model.trim()) return defaults.fast;
      return defaults?.chat.model.trim() ? defaults.chat : null;
    },

    getVisionModelRef: () => {
      if (get().providerStatus !== "ready") return null;
      const defaults = get().providerSnapshot?.defaults;
      if (defaults?.vision?.model.trim()) return defaults.vision;
      return defaults?.chat.model.trim() ? defaults.chat : null;
    },

    getModelsForProvider: (instanceId) =>
      filterCatalogModelsForInstance(get().catalog, instanceId),

    getProviderInstance: (instanceId) =>
      get().providerSnapshot?.instances.find((instance) => instance.id === instanceId),

    getProviderDisplayLabel: (instanceId) => {
      const snapshot = get().providerSnapshot ?? get().providerRepairSnapshot;
      const instance = snapshot?.instances.find((item) => item.id === instanceId);
      return instance?.label || instance?.type || instanceId;
    },
  };
});
