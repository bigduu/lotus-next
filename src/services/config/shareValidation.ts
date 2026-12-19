import { PROVIDER_DEFAULT_MODEL_REF_KEYS } from "../../shared/types/providerConfig"
import {
  MAX_SHARE_PASSPHRASE_BYTES,
  MAX_SHARE_STRING_BYTES,
  MIN_SHARE_PASSPHRASE_BYTES,
  type ShareInput,
  type ShareOperation,
  type SharePreviewResponse,
  type ShareRevisions,
} from "../../shared/types/configShare"

// The accepted sharing wire schema has no work_review scenario yet. Reading
// and editing that saved purpose must not advertise an unsupported export.
export const SHARE_MODEL_REF_KEYS = PROVIDER_DEFAULT_MODEL_REF_KEYS.filter((key) => key !== "work_review")

export class ConfigShareError extends Error {
  constructor(readonly kind: "invalid" | "stale" | "unavailable" | "unconfirmed") {
    // Never retain backend errors: they can contain submitted sensitive data.
    super(`Configuration sharing ${kind}`)
    this.name = "ConfigShareError"
  }
}
const utf8Size = (value: string): number => new TextEncoder().encode(value).length
export const validatePassphrase = (passphrase?: string) => {
  if (passphrase === undefined) return
  const size = utf8Size(passphrase)
  if (!passphrase.trim() || size < MIN_SHARE_PASSPHRASE_BYTES || size > MAX_SHARE_PASSPHRASE_BYTES)
    throw new ConfigShareError("invalid")
}
export const validateInput = (input: ShareInput) => {
  if (
    !input.share_string.trim().startsWith("BAMBOO-SHARE:1:") ||
    utf8Size(input.share_string) > MAX_SHARE_STRING_BYTES
  ) {
    throw new ConfigShareError("invalid")
  }
  validatePassphrase(input.passphrase)
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
const boundedString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 1_024
const safeRevision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
export const validRevisions = (value: unknown): value is ShareRevisions =>
  isRecord(value) && safeRevision(value.providers) && safeRevision(value.env) && safeRevision(value.credentials)
const validOrigin = (value: unknown): value is string => {
  if (!boundedString(value)) return false
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === "/" &&
      !parsed.search &&
      !parsed.hash &&
      value === parsed.origin
    )
  } catch {
    return false
  }
}

/** Validate metadata without ever decoding or rendering the original bundle. */
export const validatePreview = (value: unknown): SharePreviewResponse => {
  if (
    !isRecord(value) ||
    !boundedString(value.preview_token) ||
    !validRevisions(value.expected_revisions) ||
    !isRecord(value.preview) ||
    typeof value.apply_blocked !== "boolean" ||
    (value.warnings !== undefined &&
      (!Array.isArray(value.warnings) ||
        value.warnings.length > 16 ||
        value.warnings.some((warning) => !boundedString(warning))))
  ) {
    throw new ConfigShareError("unavailable")
  }
  const p = value.preview
  const rows = [p.providers, p.scenarios, p.subagent_models, p.env]
  if (rows.some((row) => !Array.isArray(row) || row.length > 256) || typeof p.contains_secrets !== "boolean")
    throw new ConfigShareError("unavailable")
  for (const row of rows.flat() as unknown[]) {
    if (!isRecord(row) || typeof row.conflict !== "boolean") throw new ConfigShareError("unavailable")
  }
  for (const row of p.providers as Record<string, unknown>[]) {
    if (
      !boundedString(row.id) ||
      !boundedString(row.provider_type) ||
      (row.label !== undefined && !boundedString(row.label)) ||
      typeof row.has_api_key !== "boolean" ||
      typeof row.has_base_url !== "boolean" ||
      typeof row.replace_allowed !== "boolean" ||
      (row.rename_allowed !== undefined && typeof row.rename_allowed !== "boolean") ||
      (row.retired_id !== undefined && typeof row.retired_id !== "boolean") ||
      (!row.conflict && !row.replace_allowed && row.rename_allowed !== false) ||
      typeof row.retains_existing_api_key !== "boolean" ||
      typeof row.credential_origin_risk !== "boolean" ||
      (row.source_origin !== undefined && !validOrigin(row.source_origin)) ||
      (row.target_origin !== undefined && !validOrigin(row.target_origin)) ||
      row.has_base_url !== (row.source_origin !== undefined) ||
      (row.retains_existing_api_key && !row.conflict) ||
      (row.retired_id === true &&
        (!row.conflict || row.replace_allowed || row.target_origin !== undefined || row.retains_existing_api_key)) ||
      row.credential_origin_risk !==
        (row.conflict && row.retired_id !== true && row.has_base_url && row.source_origin !== row.target_origin)
    ) {
      throw new ConfigShareError("unavailable")
    }
  }
  for (const row of [
    ...(p.scenarios as Record<string, unknown>[]),
    ...(p.subagent_models as Record<string, unknown>[]),
  ]) {
    if (!boundedString(row.provider) || !boundedString(row.model)) throw new ConfigShareError("unavailable")
  }
  for (const row of p.scenarios as Record<string, unknown>[]) {
    if (!SHARE_MODEL_REF_KEYS.includes(row.scenario as never)) throw new ConfigShareError("unavailable")
  }
  for (const row of [...(p.subagent_models as Record<string, unknown>[]), ...(p.env as Record<string, unknown>[])]) {
    if (!boundedString(row.name)) throw new ConfigShareError("unavailable")
  }
  for (const row of p.env as Record<string, unknown>[]) {
    if (typeof row.has_value !== "boolean" || typeof row.secret !== "boolean") throw new ConfigShareError("unavailable")
  }
  // Copy only the redacted contract; never retain an accidental secret field
  // or raw backend diagnostics in component state.
  const typed = value as unknown as SharePreviewResponse
  return {
    preview_token: typed.preview_token,
    apply_blocked: typed.apply_blocked,
    warnings: (typed.warnings ?? []).filter((warning) =>
      ["automatic_provider_authentication_blocked", "credential_key_uninitialized"].includes(warning),
    ),
    expected_revisions: {
      providers: typed.expected_revisions.providers,
      env: typed.expected_revisions.env,
      credentials: typed.expected_revisions.credentials,
    },
    preview: {
      contains_secrets: typed.preview.contains_secrets,
      providers: typed.preview.providers.map(
        ({
          id,
          provider_type,
          label,
          has_api_key,
          has_base_url,
          conflict,
          replace_allowed,
          rename_allowed,
          retired_id,
          source_origin,
          target_origin,
          retains_existing_api_key,
          credential_origin_risk,
        }) => ({
          id,
          provider_type,
          ...(label ? { label } : {}),
          has_api_key,
          has_base_url,
          conflict,
          replace_allowed,
          ...(rename_allowed === undefined ? {} : { rename_allowed }),
          ...(retired_id ? { retired_id } : {}),
          ...(source_origin ? { source_origin } : {}),
          ...(target_origin ? { target_origin } : {}),
          retains_existing_api_key,
          credential_origin_risk,
        }),
      ),
      scenarios: typed.preview.scenarios.map(({ scenario, provider, model, conflict }) => ({
        scenario,
        provider,
        model,
        conflict,
      })),
      subagent_models: typed.preview.subagent_models.map(({ name, provider, model, conflict }) => ({
        name,
        provider,
        model,
        conflict,
      })),
      env: typed.preview.env.map(({ name, has_value, secret, conflict }) => ({ name, has_value, secret, conflict })),
    },
  }
}
export const validateOperationId = (value: string) => {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))
    throw new ConfigShareError("invalid")
}
export const validateOperation = (value: unknown, operationId: string): ShareOperation => {
  if (
    !isRecord(value) ||
    value.operation_id !== operationId ||
    !["committed", "pending", "rejected", "not_found"].includes(value.state as string) ||
    (value.revisions !== undefined && !validRevisions(value.revisions))
  )
    throw new ConfigShareError("unconfirmed")
  const revisions = value.revisions as ShareOperation["revisions"]
  return {
    operation_id: operationId,
    state: value.state as ShareOperation["state"],
    ...(revisions
      ? { revisions: { providers: revisions.providers, env: revisions.env, credentials: revisions.credentials } }
      : {}),
  }
}
export function providerRefreshObserved(value: unknown, revisions: ShareRevisions): boolean {
  if (
    isRecord(value) &&
    isRecord(value.providers) &&
    value.providers.status === "healthy" &&
    safeRevision(value.providers.revision) &&
    value.providers.revision >= revisions.providers &&
    isRecord(value.application) &&
    isRecord(value.application.sections) &&
    Array.isArray(value.application.consumers)
  ) {
    const sections = value.application.sections
    const observed = Object.entries(revisions).every(
      ([section, revision]) =>
        isRecord(sections[section]) &&
        safeRevision(sections[section].revision) &&
        (sections[section].revision as number) >= revision,
    )
    const provider = value.application.consumers.find(
      (consumer) => isRecord(consumer) && consumer.id === "provider-runtime",
    )
    if (
      observed &&
      isRecord(provider) &&
      provider.state === "in_sync" &&
      isRecord(provider.applied_dependencies) &&
      safeRevision(provider.applied_dependencies.providers) &&
      provider.applied_dependencies.providers >= revisions.providers &&
      isRecord(provider.credential_source) &&
      ((provider.applied_dependencies.credentials === undefined &&
        provider.credential_source.status === "not_required") ||
        (safeRevision(provider.applied_dependencies.credentials) &&
          provider.applied_dependencies.credentials >= revisions.credentials &&
          provider.credential_source.status === "observed_inputs" &&
          safeRevision(provider.credential_source.revision) &&
          provider.credential_source.revision >= revisions.credentials))
    )
      return true
  }
  return false
}
