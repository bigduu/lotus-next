import type { ProviderModelRef, ReasoningEffort } from "./providerModelRef";

/**
 * Provider Configuration Types
 *
 * Types for configuring and switching between different LLM providers.
 */

export interface DefaultsConfig {
  chat: ProviderModelRef;
  fast?: ProviderModelRef;
  task_summary?: ProviderModelRef;
  vision?: ProviderModelRef;
  memory_background?: ProviderModelRef;
  planning?: ProviderModelRef;
  search?: ProviderModelRef;
  code_review?: ProviderModelRef;
  sub_agent?: ProviderModelRef;
  subagent_models?: Record<string, ProviderModelRef>;
}

export const PROVIDER_DEFAULT_MODEL_REF_KEYS = [
  "chat",
  "fast",
  "task_summary",
  "vision",
  "memory_background",
  "planning",
  "search",
  "code_review",
  "sub_agent",
] as const;

export type ProviderDefaultModelRefKey = (typeof PROVIDER_DEFAULT_MODEL_REF_KEYS)[number];

export interface RequestOverridesConfig {
  common?: RequestScopeOverride;
  endpoints?: Record<string, RequestScopeOverride>;
  rules?: ModelRequestRule[];
}

export interface ModelRequestRule {
  model_pattern: string;
  endpoint?: string;
  scope?: RequestScopeOverride;
}

export interface RequestScopeOverride {
  headers?: Record<string, TemplateExpr>;
  body_patch?: BodyPatch[];
}

export interface BodyPatch {
  path: string;
  op?: "set" | "remove";
  value?: PatchValue;
}

export type PatchValue = TemplateExpr | unknown;

export type TemplateExpr =
  | string
  | {
      type: "literal";
      value: string;
    }
  | {
      type: "env_ref";
      name: string;
      fallback?: string;
    }
  | {
      type: "generated";
      generator: "uuid" | "unix_ms";
    }
  | {
      type: "format";
      template: string;
    };

export const PROVIDER_KINDS = ["anthropic", "openai", "gemini"] as const;
export type NewProviderKind = (typeof PROVIDER_KINDS)[number];

const CONFIGURED_PROVIDER_KINDS = [...PROVIDER_KINDS, "bodhi"] as const;

export type ProviderKind = (typeof CONFIGURED_PROVIDER_KINDS)[number];

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  bodhi: "Bodhi",
};

// ── Provider Instance types (multi-instance) ─────────────────────

/**
 * Configuration payload for a single provider instance.
 *
 * The shape varies by provider kind and is intentionally stored as a generic
 * record so the frontend preserves provider-specific and future fields.
 */
export type ProviderInstanceConfig = Record<string, unknown> & {
  /** Models explicitly admitted to chat and subagent routing. Empty means none. */
  runtime_models?: string[];
  /** Exact model ID in this instance; missing/null supports_vision inherits. */
  model_capabilities?: Record<string, { supports_vision?: boolean | null; [key: string]: unknown }>;
  litellm_wire_types?: boolean;
};

/**
 * A single configured provider instance.
 *
 * - `id` is the stable unique identifier used as the `provider` field in ProviderModelRef.
 * - `type` is the provider kind (openai, anthropic, gemini, or the legacy Bodhi gateway).
 * - `label` is the user-visible display name.
 */
export interface ProviderInstance {
  id: string;
  type: ProviderKind;
  label: string;
  enabled: boolean;
  config: ProviderInstanceConfig;
  /** Effective settings advertised by the backend for supported experiments. */
  experiments?: {
    litellm_wire_types?: boolean;
  };
}

/**
 * Request body for creating a new provider instance.
 */
export interface CreateProviderInstanceRequest {
  operation_id?: string;
  type: NewProviderKind;
  label?: string;
  enabled?: boolean;
  config: ProviderInstanceConfig;
}

/**
 * Request body for updating an existing provider instance.
 */
export interface UpdateProviderInstanceRequest {
  base?: { type: ProviderKind; label?: string; enabled?: boolean; config?: Record<string, unknown> };
  label?: string;
  enabled?: boolean;
  config?: ProviderInstanceConfig;
}

/** Legacy configured choices seed admission once; upstream discovery never does. */
export const getRuntimeModelIds = (
  instance: ProviderInstance,
  defaults?: DefaultsConfig,
): string[] => {
  const configured = instance.config.runtime_models;
  if (Array.isArray(configured)) {
    return [...new Set(configured.map((model) => model.trim()).filter(Boolean))];
  }
  const models: string[] = [];
  for (const key of ["model", "fast_model", "vision_model"]) {
    const value = instance.config[key];
    if (typeof value === "string" && value.trim()) models.push(value.trim());
  }
  for (const key of PROVIDER_DEFAULT_MODEL_REF_KEYS) {
    const ref = defaults?.[key];
    if (ref?.provider === instance.id && ref.model.trim()) models.push(ref.model.trim());
  }
  for (const ref of Object.values(defaults?.subagent_models ?? {})) {
    if (ref.provider === instance.id && ref.model.trim()) models.push(ref.model.trim());
  }
  return [...new Set(models)];
};

/**
 * Response shape from GET /bamboo/settings/provider-instances.
 *
 * This is the sole provider authority consumed by the frontend.
 */
export interface ProviderInstancesConfig {
  /** Bamboo's internal compatibility route. It is not a user-facing preference. */
  default_provider_instance_id: string | null;
  instances: ProviderInstance[];
  /** Former exact instance IDs that must remain unresolved. */
  retired_provider_aliases?: string[];
  provider_create_operation_v1?: boolean;
  provider_credential_actions_v1?: boolean;
  defaults?: DefaultsConfig;
  features?: {
    provider_model_ref?: boolean;
    chat_ultra_by_default?: boolean;
    /** Presence, including false, signals independent Team support. */
    chat_team_by_default?: boolean;
    chat_ultra_effort?: ReasoningEffort | null;
  };
}

/** Resolve a provider-qualified selection against saved runtime admission. */
export const resolveAdmittedModelRef = (
  snapshot: ProviderInstancesConfig | null | undefined,
  ref: ProviderModelRef,
): ProviderModelRef | undefined => {
  const instance = snapshot?.instances.find((candidate) => candidate.id === ref.provider);
  const model = ref.model.trim();
  return instance?.enabled && getRuntimeModelIds(instance, snapshot?.defaults).includes(model)
    ? { provider: instance.id, model }
    : undefined;
};

/** Use the explicit draft choice while it remains admitted, otherwise use the saved default. */
export const resolveNewChatModelRef = (
  snapshot: ProviderInstancesConfig | null | undefined,
  selectedModel?: ProviderModelRef,
): ProviderModelRef | undefined => {
  if (selectedModel) {
    const admitted = resolveAdmittedModelRef(snapshot, selectedModel);
    if (admitted) return admitted;
  }
  const chat = snapshot?.defaults?.chat;
  if (chat) return resolveAdmittedModelRef(snapshot, chat);

  // First-provider and legacy snapshots may not have role defaults yet.
  const instance = snapshot?.instances.find((candidate) => candidate.id === snapshot.default_provider_instance_id);
  const model = instance?.config.model;
  return instance && typeof model === "string"
    ? resolveAdmittedModelRef(snapshot, { provider: instance.id, model })
    : undefined;
};

export class ProviderSnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderSnapshotValidationError";
  }
}

export type ProviderSnapshotRelationIssue =
  | {
      kind: "default_provider_instance";
      path: "default_provider_instance_id";
      provider: string;
    }
  | {
      kind: "default_model_ref";
      path: `defaults.${ProviderDefaultModelRefKey}`;
      provider: string;
      role: ProviderDefaultModelRefKey;
    }
  | {
      kind: "subagent_model_ref";
      path: `defaults.subagent_models.${string}`;
      provider: string;
      subagent: string;
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const REASONING_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

const isModelRef = (value: unknown): value is ProviderModelRef =>
  isRecord(value) &&
  typeof value.provider === "string" &&
  value.provider.trim().length > 0 &&
  typeof value.model === "string" &&
  value.model.trim().length > 0 &&
  (value.reasoning_effort === undefined ||
    (typeof value.reasoning_effort === "string" &&
      REASONING_EFFORTS.has(value.reasoning_effort)));

/** Validate one untrusted provider instance, including create responses. */
export const parseProviderInstance = (
  value: unknown,
  context = "Provider instance",
): ProviderInstance => {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.id.trim().length === 0 ||
    !CONFIGURED_PROVIDER_KINDS.includes(value.type as ProviderKind) ||
    typeof value.label !== "string" ||
    typeof value.enabled !== "boolean" ||
    !isRecord(value.config) ||
    (value.config.runtime_models !== undefined &&
      (!Array.isArray(value.config.runtime_models) ||
        !value.config.runtime_models.every((model) => typeof model === "string" && model.trim())))
  ) {
    throw new ProviderSnapshotValidationError(`${context} is invalid`);
  }
  // A response can indicate that a key exists, but can never supply the
  // editor's next key. Discard unexpected plaintext before it reaches state.
  if (value.config.api_key_configured !== undefined && typeof value.config.api_key_configured !== "boolean") {
    throw new ProviderSnapshotValidationError(`${context} has invalid credential status`);
  }
  if (!["api_key", "api_key_encrypted", "credential_ref", "credential_change"].some((key) => key in (value.config as object))) {
    return value as unknown as ProviderInstance;
  }
  const config = { ...value.config };
  config.api_key_configured ??= typeof config.api_key === "string" && config.api_key.trim() !== "";
  delete config.api_key;
  delete config.api_key_encrypted;
  delete config.credential_ref;
  delete config.credential_change;
  return { ...value, config } as unknown as ProviderInstance;
};

const assertDefaults = (value: unknown): DefaultsConfig | undefined => {
  // Bamboo serializes an unconfigured Option<DefaultsConfig> as null.
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || !isModelRef(value.chat)) {
    throw new ProviderSnapshotValidationError("Provider defaults must contain a valid chat model reference");
  }

  const defaults: DefaultsConfig = { chat: value.chat };
  for (const key of PROVIDER_DEFAULT_MODEL_REF_KEYS) {
    const modelRef = value[key];
    if (modelRef !== undefined && !isModelRef(modelRef)) {
      throw new ProviderSnapshotValidationError(`Provider defaults.${key} is invalid`);
    }
    if (modelRef !== undefined) defaults[key] = modelRef;
  }

  const subagentModels = value.subagent_models;
  if (subagentModels !== undefined) {
    if (!isRecord(subagentModels)) {
      throw new ProviderSnapshotValidationError("Provider defaults.subagent_models is invalid");
    }
    for (const modelRef of Object.values(subagentModels)) {
      if (!isModelRef(modelRef)) {
        throw new ProviderSnapshotValidationError("Provider defaults.subagent_models contains an invalid reference");
      }
    }
  }

  if (subagentModels) defaults.subagent_models = subagentModels as Record<string, ProviderModelRef>;
  return defaults;
};

/** Validate and normalize the untrusted provider-instances API payload. */
export const parseProviderInstancesConfig = (value: unknown): ProviderInstancesConfig => {
  if (!isRecord(value) || !Array.isArray(value.instances)) {
    throw new ProviderSnapshotValidationError("Provider instances payload is invalid");
  }

  // Older Bamboo servers can still send retired Copilot entries. Leave their
  // references visible to the settings repair UI and exclude them from routing.
  const retiredAliases = new Set<string>();
  const savedRetiredAliases = value.retired_provider_aliases;
  if (savedRetiredAliases !== undefined) {
    if (!Array.isArray(savedRetiredAliases) ||
      !savedRetiredAliases.every((id) => typeof id === "string" && id.trim())) {
      throw new ProviderSnapshotValidationError("Retired provider aliases are invalid");
    }
    for (const id of savedRetiredAliases) retiredAliases.add(id);
  }
  const instances = value.instances.flatMap((entry, index) => {
    if (isRecord(entry) && entry.type === "copilot") {
      if (typeof entry.id === "string") retiredAliases.add(entry.id);
      return [];
    }
    return [parseProviderInstance(entry, `Provider instance at index ${index}`)];
  });

  const instanceIds = new Set(value.instances.map((entry) => isRecord(entry) ? entry.id : undefined));
  if (instanceIds.size !== value.instances.length) {
    throw new ProviderSnapshotValidationError("Provider instance ids must be unique");
  }

  const rawDefault = value.default_provider_instance_id;
  if (rawDefault !== undefined && rawDefault !== null && typeof rawDefault !== "string") {
    throw new ProviderSnapshotValidationError("Provider compatibility route id is invalid");
  }
  if (typeof rawDefault === "string" && rawDefault.trim().length === 0) {
    throw new ProviderSnapshotValidationError("Provider compatibility route id is invalid");
  }
  const defaultId = typeof rawDefault === "string" ? rawDefault : null;
  if (value.provider_create_operation_v1 !== undefined && typeof value.provider_create_operation_v1 !== "boolean") {
    throw new ProviderSnapshotValidationError("Provider create operation support is invalid");
  }
  let features: ProviderInstancesConfig["features"];
  if (value.features !== undefined) {
    if (!isRecord(value.features) ||
      (value.features.provider_model_ref !== undefined &&
        typeof value.features.provider_model_ref !== "boolean") ||
      (value.features.chat_ultra_by_default !== undefined &&
        typeof value.features.chat_ultra_by_default !== "boolean") ||
      (value.features.chat_team_by_default !== undefined &&
        typeof value.features.chat_team_by_default !== "boolean") ||
      (value.features.chat_ultra_effort != null &&
        (typeof value.features.chat_ultra_effort !== "string" ||
          !REASONING_EFFORTS.has(value.features.chat_ultra_effort)))) {
      throw new ProviderSnapshotValidationError("Provider features payload is invalid");
    }
    features = value.features as ProviderInstancesConfig["features"];
  }

  return {
    default_provider_instance_id: defaultId,
    instances,
    ...(retiredAliases.size ? { retired_provider_aliases: [...retiredAliases] } : {}),
    ...(value.provider_credential_actions_v1 === true ? { provider_credential_actions_v1: true } : {}),
    ...(value.provider_create_operation_v1 !== undefined
      ? { provider_create_operation_v1: value.provider_create_operation_v1 } : {}),
    defaults: assertDefaults(value.defaults),
    features,
  };
};

/**
 * Find reference-integrity failures that are safe to expose for repair.
 *
 * The payload has already passed structural validation at this point. Unknown
 * instance references must remain unavailable to chat/runtime consumers, but
 * they must not hide otherwise valid instances from the Settings repair UI.
 */
export const findProviderSnapshotRelationIssues = (
  snapshot: ProviderInstancesConfig,
): ProviderSnapshotRelationIssue[] => {
  const instanceIds = new Set(snapshot.instances.map((instance) => instance.id));
  const issues: ProviderSnapshotRelationIssue[] = [];

  const defaultId = snapshot.default_provider_instance_id;
  if (defaultId && !instanceIds.has(defaultId)) {
    issues.push({
      kind: "default_provider_instance",
      path: "default_provider_instance_id",
      provider: defaultId,
    });
  }

  for (const role of PROVIDER_DEFAULT_MODEL_REF_KEYS) {
    const modelRef = snapshot.defaults?.[role];
    if (modelRef && !instanceIds.has(modelRef.provider)) {
      issues.push({
        kind: "default_model_ref",
        path: `defaults.${role}`,
        provider: modelRef.provider,
        role,
      });
    }
  }

  for (const [subagent, modelRef] of Object.entries(snapshot.defaults?.subagent_models ?? {})) {
    if (!instanceIds.has(modelRef.provider)) {
      issues.push({
        kind: "subagent_model_ref",
        path: `defaults.subagent_models.${subagent}`,
        provider: modelRef.provider,
        subagent,
      });
    }
  }

  return issues;
};

export const OPENAI_MODELS = [
  { value: "gpt-4o-mini", label: "GPT-4o Mini" },
  { value: "gpt-4o", label: "GPT-4o" },
  { value: "gpt-4-turbo", label: "GPT-4 Turbo" },
  { value: "gpt-4-turbo-preview", label: "GPT-4 Turbo Preview" },
  { value: "gpt-4", label: "GPT-4" },
  { value: "gpt-3.5-turbo", label: "GPT-3.5 Turbo" },
] as const;

export const ANTHROPIC_MODELS = [
  { value: "claude-3-5-sonnet-20241022", label: "Claude 3.5 Sonnet" },
  { value: "claude-3-5-sonnet-20240620", label: "Claude 3.5 Sonnet (Legacy)" },
  { value: "claude-3-opus-20240229", label: "Claude 3 Opus" },
  { value: "claude-3-sonnet-20240229", label: "Claude 3 Sonnet" },
  { value: "claude-3-haiku-20240307", label: "Claude 3 Haiku" },
] as const;

export const GEMINI_MODELS = [
  { value: "gemini-pro", label: "Gemini Pro" },
  { value: "gemini-pro-vision", label: "Gemini Pro Vision" },
  { value: "gemini-1.5-pro", label: "Gemini 1.5 Pro" },
  { value: "gemini-1.5-flash", label: "Gemini 1.5 Flash" },
] as const;
