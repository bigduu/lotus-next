import type { ReasoningEffort } from "@services/chat/AgentService"
import type { uiText as translate } from "@shared/i18n/text"
import {
  findProviderSnapshotRelationIssues,
  getRuntimeModelIds,
  parseProviderInstancesConfig,
  resolveAdmittedModelRef,
  PROVIDER_DEFAULT_MODEL_REF_KEYS,
  type ProviderDefaultModelRefKey,
  type ProviderInstancesConfig,
  type ProviderSnapshotRelationIssue,
} from "@shared/types/providerConfig"
import type { ProviderModelRef } from "@shared/types/providerModelRef"
import { apiClient, isRequestError } from "@services/api"
import { settingsService } from "@services/config/SettingsService"
import { providerStore } from "@shared/store/appStore/slices/providerState"

type UiText = typeof translate

interface ModelRoleDefinition {
  key: ProviderDefaultModelRefKey
  label: Parameters<UiText>[0]
  description: Parameters<UiText>[0]
  required: boolean
}

export const PRIMARY_ROLES = [
  {
    key: "chat",
    label: "chat_required_e8946535",
    description: "used_for_main_chat_and_as_the_final_fallback_for_other__56810104",
    required: true,
  },
  {
    key: "fast",
    label: "fast_db945cfe",
    description: "used_for_lightweight_tasks_such_as_title_generation_and_5614b007",
    required: false,
  },
  {
    key: "vision",
    label: "vision_209c47b5",
    description: "used_for_image_understanding_and_vision_fallback_falls__5854c68e",
    required: false,
  },
  {
    key: "sub_agent",
    label: "sub_agent_acd37b4c",
    description: "default_for_new_subagents_falls_back_to_fast_then_chat__41df0ee5",
    required: false,
  },
] as const satisfies readonly ModelRoleDefinition[]

export const ADVANCED_ROLES = [
  {
    key: "task_summary",
    label: "task_summary_6c36c26b",
    description: "used_for_task_summaries_and_conversation_compression_fa_a7e90752",
    required: false,
  },
  {
    key: "memory_background",
    label: "memory_background_86e700b0",
    description: "used_for_memory_reranking_background_recall_and_auto_dr_1069ef2e",
    required: false,
  },
  {
    key: "planning",
    label: "planning_29d38fc5",
    description: "used_for_task_breakdown_architecture_and_coordination_f_e1bd2846",
    required: false,
  },
  {
    key: "search",
    label: "search_44ce7ae9",
    description: "used_for_code_search_file_navigation_and_symbol_lookup__7ea18af5",
    required: false,
  },
  {
    key: "code_review",
    label: "code_review_1fa3244c",
    description: "used_for_code_review_and_pr_analysis_falls_back_to_fast_5273eb65",
    required: false,
  },
  {
    key: "work_review",
    label: "work_review_model_purpose",
    description: "work_review_model_description",
    required: false,
  },
] as const satisfies readonly ModelRoleDefinition[]

const ROLES: readonly ModelRoleDefinition[] = [...PRIMARY_ROLES, ...ADVANCED_ROLES]

export type DraftRef = { provider: string; model: string; reasoningEffort: ReasoningEffort | "" }
type DraftRefs = Record<ProviderDefaultModelRefKey, DraftRef>

export interface DefaultsDraft {
  roles: DraftRefs
  subagentModels: Record<string, DraftRef>
  chatUltra: boolean
  chatTeam?: boolean
}

export const emptyRef = (): DraftRef => ({ provider: "", model: "", reasoningEffort: "" })

const copyRef = (ref?: ProviderModelRef): DraftRef => ({
  provider: ref?.provider ?? "",
  model: ref?.model ?? "",
  reasoningEffort: ref?.reasoning_effort ?? "",
})

export const payloadRef = (value: DraftRef): ProviderModelRef => ({
  provider: value.provider,
  model: value.model.trim(),
  ...(value.reasoningEffort ? { reasoning_effort: value.reasoningEffort } : {}),
})

export function draftFromDefaults(snapshot?: ProviderInstancesConfig | null): DefaultsDraft {
  const defaults = snapshot?.defaults
  const roles = Object.fromEntries(
    PROVIDER_DEFAULT_MODEL_REF_KEYS.map((key) => [key, copyRef(defaults?.[key])]),
  ) as DraftRefs

  const subagentModels = Object.fromEntries(
    Object.entries(defaults?.subagent_models ?? {}).map(([name, ref]) => [
      name,
      copyRef(ref),
    ]),
  )
  return {
    roles, subagentModels,
    chatUltra: snapshot?.features?.chat_ultra_by_default === true,
    chatTeam: snapshot?.features?.chat_team_by_default,
  }
}

export const hasCompatibilityRouteIssue = (issues: readonly ProviderSnapshotRelationIssue[]) =>
  issues.some((issue) => issue.kind === "default_provider_instance")

export const hasRoleIssue = (
  issues: readonly ProviderSnapshotRelationIssue[],
  role: ProviderDefaultModelRefKey,
) => issues.some((issue) => issue.kind === "default_model_ref" && issue.role === role)

export const hasSubagentIssue = (
  issues: readonly ProviderSnapshotRelationIssue[],
  subagent: string,
) => issues.some((issue) => issue.kind === "subagent_model_ref" && issue.subagent === subagent)

export function validateDefaults(
  snapshot: ProviderInstancesConfig,
  draft: DefaultsDraft,
  repairIssues: readonly ProviderSnapshotRelationIssue[],
  text: UiText,
): string | undefined {
  const instancesById = new Map(snapshot.instances.map((instance) => [instance.id, instance]))
  for (const role of ROLES) {
    const value = draft.roles[role.key]
    if (!value.provider && !value.model.trim()) {
      if (role.required) {
        return text("select_a_provider_and_model_for_the_chat_default_5d2bf930")
      }
      if (hasRoleIssue(repairIssues, role.key)) {
        return text("explicitly_replace_the_broken_reference_with_an_existin_158974d9", { v0: text(role.label) })
      }
      continue
    }
    if (!value.provider || !value.model.trim()) {
      return text("select_both_a_provider_and_model_for_ebb2b990", { v0: text(role.label) })
    }
    const selectedInstance = instancesById.get(value.provider)
    if (!selectedInstance) {
      return text("the_provider_referenced_by_is_invalid_select_an_existin_55330622", { v0: text(role.label) })
    }
    if (!selectedInstance.enabled) {
      return text("the_provider_referenced_by_is_disabled_enable_it_or_sel_e71c0c57", { v0: text(role.label) })
    }
    if (!getRuntimeModelIds(selectedInstance, snapshot.defaults).includes(value.model.trim())) {
      return text("runtime_models_role_required", { model: value.model.trim() })
    }
  }

  for (const [subagent, value] of Object.entries(draft.subagentModels)) {
    const selectedInstance = instancesById.get(value.provider)
    if (!value.provider || !value.model.trim() || !selectedInstance) {
      return text("explicitly_replace_the_broken_subagent_reference_with_a_523237bc", { v0: subagent })
    }
    if (!selectedInstance.enabled) {
      return text("the_provider_for_subagent_is_disabled_enable_it_or_sele_ef0263ac", { v0: subagent })
    }
    if (!getRuntimeModelIds(selectedInstance, snapshot.defaults).includes(value.model.trim())) {
      return text("runtime_models_role_required", { model: value.model.trim() })
    }
  }
  return undefined
}

export const sameRef = (a: DraftRef, b: DraftRef) =>
  a.provider === b.provider && a.model.trim() === b.model.trim() && a.reasoningEffort === b.reasoningEffort

// Match the exact pair sent to Bamboo. A probe does not cover reasoning effort.
export const confirmsModel = (confirmed: Pick<ProviderModelRef, "provider" | "model">, selected: DraftRef) =>
  confirmed.provider === selected.provider && confirmed.model === selected.model.trim()

// A watcher may supersede a foreground read. Only the active snapshot
// determines what a new chat can actually use after setup.
export function isActiveChat(selected: DraftRef, exact: boolean) {
  const { providerStatus, providerSnapshot } = providerStore.getState()
  const chat = providerSnapshot?.defaults?.chat
  return providerStatus === "ready" && !!chat && (exact ? matchesChat(providerSnapshot, selected) : confirmsModel(chat, selected)) &&
    !!resolveAdmittedModelRef(providerSnapshot, chat)
}

export const withChat = (draft: DefaultsDraft, chat: DraftRef): DefaultsDraft =>
  ({ ...draft, roles: { ...draft.roles, chat } })

export class ChatDefaultConflict extends Error {}

const changedRef = (value: DraftRef, previous: DraftRef) => ({
  ...payloadRef(value),
  ...(!value.reasoningEffort && previous.reasoningEffort ? { reasoning_effort: null } : {}),
})

function matchesChat(snapshot: ProviderInstancesConfig | null, selected: DraftRef) {
  return !!snapshot && sameRef(copyRef(snapshot.defaults?.chat), selected) &&
    snapshot.default_provider_instance_id === selected.provider
}

// A watcher can see an accepted write before the next explicit verification.
// Neither that observation nor preflight may discard unrelated local edits.
export function canReconcileChat(snapshot: ProviderInstancesConfig, draft: DefaultsDraft, baseline: DefaultsDraft) {
  return matchesChat(snapshot, draft.roles.chat) && draft.chatUltra === baseline.chatUltra && draft.chatTeam === baseline.chatTeam &&
    ROLES.every(({ key }) => key === "chat" || sameRef(draft.roles[key], baseline.roles[key])) &&
    Object.keys({ ...draft.subagentModels, ...baseline.subagentModels }).every(name =>
      sameRef(draft.subagentModels[name] ?? emptyRef(), baseline.subagentModels[name] ?? emptyRef()))
}

export async function saveDefaults(
  draft: DefaultsDraft, baseline: DefaultsDraft, text: UiText, compatibilitySync: boolean,
  attempt?: { isCurrent(): boolean; beforeWrite(): boolean; observed?: ProviderInstancesConfig | null },
) {
  // Read the canonical binding even if the handoff poll has not run yet.
  // Bamboo rewrites model_limits.json on older hosts, so carry that sidecar.
  const activeSnapshot = () => {
    const state = providerStore.getState()
    return state.providerSnapshot ?? state.providerRepairSnapshot
  }
  const beforeRead = activeSnapshot()
  const [current, providers] = await Promise.all([
    apiClient.get<{ model_limits?: unknown }>("/bamboo/config", { cache: "no-store" }),
    settingsService.getProviderInstances(),
  ])
  // A first-run editor can be discarded while either preflight read is pending.
  if (attempt && !attempt.isCurrent()) return
  const latest = parseProviderInstancesConfig(providers)
  const chat = copyRef(latest.defaults?.chat)
  const editedChat = !sameRef(draft.roles.chat, baseline.roles.chat)
  const movedChat = !sameRef(chat, baseline.roles.chat)
  const convergedChat = !!attempt && editedChat && movedChat && canReconcileChat(latest, draft, baseline)
  if (editedChat && movedChat && !convergedChat) throw new ChatDefaultConflict(text("settings_field_conflict"))
  // A watcher may have advanced while the probe or either GET was pending.
  // Never write over an observed switch, even if preflight still reports the baseline.
  if (attempt && editedChat) {
    const active = activeSnapshot()
    const conflicts = [attempt.observed, beforeRead, active].some(snapshot =>
      snapshot && !sameRef(copyRef(snapshot.defaults?.chat), baseline.roles.chat) &&
      !(convergedChat && matchesChat(snapshot, draft.roles.chat)))
    if (!active || conflicts) throw new ChatDefaultConflict(text("settings_field_conflict"))
  }
  const selected = editedChat ? draft : withChat(draft, chat)
  const invalid = validateDefaults(latest, selected, findProviderSnapshotRelationIssues(latest), text)
  if (invalid) throw new Error(invalid)

  // Send only edits. A newer Host switch between GET and POST must survive
  // unrelated task changes, including a switch to another physical provider.
  const syncChat = (editedChat && !convergedChat) || (compatibilitySync && !movedChat && latest.default_provider_instance_id !== chat.provider)
  const payload: Record<string, unknown> = {}
  for (const role of ROLES) {
    const value = selected.roles[role.key]
    const previous = baseline.roles[role.key]
    if (role.key === "chat" ? !syncChat : sameRef(value, previous)) continue
    payload[role.key] = value.provider ? changedRef(value, previous) : null
  }
  const agents = Object.entries(selected.subagentModels).flatMap(([name, value]) => {
    const previous = baseline.subagentModels[name] ?? emptyRef()
    return sameRef(value, previous) ? [] : [[name, changedRef(value, previous)]]
  })
  if (agents.length) payload.subagent_models = Object.fromEntries(agents)

  const chatUltraChanged = draft.chatUltra !== baseline.chatUltra
  const teamChanged = draft.chatTeam !== baseline.chatTeam
  const features = {
    ...(chatUltraChanged ? { chat_ultra_by_default: draft.chatUltra } : {}),
    ...(teamChanged ? { chat_team_by_default: draft.chatTeam } : {}),
  }
  const editFeatures = chatUltraChanged || teamChanged
  if (editFeatures && (latest.features?.chat_team_by_default !== baseline.chatTeam ||
    (latest.features?.chat_ultra_by_default === true) !== baseline.chatUltra)) {
    throw new ChatDefaultConflict(text("settings_field_conflict"))
  }
  if (Object.keys(payload).length || editFeatures) {
    if (syncChat && attempt && !attempt.beforeWrite()) throw new Error(text("model_probe_storage"))
    try {
      await apiClient.post("/bamboo/config", {
        ...(Object.keys(payload).length ? { defaults: payload } : {}),
        ...(editFeatures ? { features } : {}),
        ...(syncChat ? { default_provider_instance: selected.roles.chat.provider } : {}),
        ...(current?.model_limits !== undefined ? { model_limits: current.model_limits } : {}),
      })
    } catch (failure) {
      if (syncChat && attempt && isRequestError(failure) && failure.kind !== "http") {
        throw new Error(text("model_probe_unconfirmed"), { cause: failure })
      }
      throw failure
    }
  }

  const refreshed = await providerStore.getState().loadProviderInstances()
  if (convergedChat) {
    const active = providerStore.getState().providerSnapshot
    if (!matchesChat(refreshed, selected.roles.chat) || !matchesChat(active, selected.roles.chat)) {
      throw new ChatDefaultConflict(text("settings_field_conflict"))
    }
  }
  if (chatUltraChanged && refreshed.features?.chat_ultra_by_default !== draft.chatUltra) {
    throw new Error(text("chat_ultra_default_unconfirmed"))
  }
  if (editFeatures && draft.chatTeam !== undefined && (refreshed.features?.chat_team_by_default !== draft.chatTeam ||
    refreshed.features?.chat_ultra_by_default === true)) {
    throw new Error(text("chat_team_default_error"))
  }
  return {
    convergedChat,
    confirmed: draftFromDefaults(refreshed),
    remainingIssues: findProviderSnapshotRelationIssues(refreshed),
  }
}

const probeErrors = {
  authentication_failed: "model_probe_auth_failed",
  model_unavailable: "model_probe_unavailable",
  timed_out: "model_probe_timed_out",
  request_failed: "model_probe_request_failed",
} as const

export async function probeProviderModel(chat: DraftRef, text: UiText) {
  const response = await apiClient.post<{ status: "ready" | keyof typeof probeErrors }>(
    "bamboo/settings/provider-instances/" + encodeURIComponent(chat.provider) + "/probe",
    { model: chat.model.trim() },
  )
  if (response.status !== "ready") {
    throw new Error(text(probeErrors[response.status] ?? "model_probe_request_failed"))
  }
}
