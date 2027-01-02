import { createRoot, createSignal, flush, onSettled } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { DEFAULT_SUPERVISOR_SESSION_ID } from "@/lib/supervisor"
import { agentClient } from "@services/chat/AgentService"
import { clearSessionCompatibilityObservations, getSessionCompatibilitySnapshot, readSessionExecutionDetail, subscribeSessionCompatibility } from "@services/chat/sessionExecutionCompatibility"
import { appStore } from "@shared/store/appStore/state"
import { providerStore } from "@shared/store/appStore/slices/providerState"
import type { ProviderInstance, ProviderInstancesConfig } from "@shared/types/providerConfig"
import type { ChatItem } from "@shared/types/chatMessages"
import type { createChat } from "../createChat"
import { createComposerModelControls } from "./createComposerModelControls"
import { createRootModeAuthority } from "./createRootModeAuthority"

let dispose: (() => void) | undefined

afterEach(() => {
  dispose?.()
  dispose = undefined
  appStore.setState(appStore.getInitialState(), true)
  providerStore.setState(providerStore.getInitialState(), true)
  clearSessionCompatibilityObservations()
  vi.restoreAllMocks()
})

function savedChat(id = "session-1", fields: Partial<ChatItem> = {}): ChatItem {
  return {
    id, kind: "root", title: id, createdAt: 1, messages: [],
    config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null },
    ...fields,
  }
}

function mountModels(initial: ChatItem | null = null, liveModelSelection = false) {
  const [current, setCurrent] = createSignal(initial)
  const sessionId = () => current()?.id ?? null
  const id = initial?.id
  if (id && initial?.kind === "root") {
    vi.spyOn(agentClient, "getSession").mockResolvedValue({ session: {
      id, kind: "root", live_model_selection: liveModelSelection, root_orchestration_only: false, thinking_mode: "standard",
      root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64), is_running: initial.isRunning,
    } } as Awaited<ReturnType<typeof agentClient.getSession>>)
  }
  const controls = createRoot((cleanup) => {
    dispose = cleanup
    type Chat = ReturnType<typeof createChat>
    const [revision, setRevision] = createSignal(0)
    onSettled(() => subscribeSessionCompatibility(() => setRevision((value) => value + 1)))
    const ports: Partial<Chat> = {
      get currentSessionId() { return sessionId() },
      get currentChat() { return current() },
      executionCompatibility: {
        get childReasoning() { revision(); return getSessionCompatibilitySnapshot(sessionId()).childReasoning },
        blocked: false, observed: true, legacy: true, loading: false, readError: false, report: null, refresh: async () => {},
      },
    }
    const root = createRootModeAuthority(sessionId, () => current()?.kind)
    return createComposerModelControls({
      chat: ports as Chat, draftKey: () => sessionId() ?? "", disabled: () => false, root,
    })
  })
  flush()
  return { controls, setCurrent }
}

function provider(id: string, models: string[], config: ProviderInstance["config"] = {}, enabled = true): ProviderInstance {
  return { id, type: "openai", label: id, enabled, config: { runtime_models: models, ...config } }
}

function admit(instances: ProviderInstance[], chat?: NonNullable<ProviderInstancesConfig["defaults"]>["chat"]) {
  providerStore.setState({ providerStatus: "ready", providerSnapshot: {
    default_provider_instance_id: instances[0]?.id ?? null, instances, defaults: chat ? { chat } : undefined,
    features: { provider_model_ref: true },
  } })
}

it.each([false, true])("keeps a one-shot Team override independent from draft reasoning (%s)", async (enabled) => {
  const ref = { provider: "test", model: "low-cost" }
  admit([provider("test", ["low-cost"])], ref)
  providerStore.setState((state) => ({ providerSnapshot: {
    ...state.providerSnapshot!, features: { chat_team_by_default: enabled, provider_model_ref: true },
  } }))
  const { controls: { thinking } } = mountModels()
  expect(thinking).toMatchObject({ teamAvailable: true, teamEnabled: enabled, teamPending: false, allowUltra: false })
  await thinking.choose("low")
  flush()
  await thinking.toggleTeam()
  flush()
  const submitted = appStore.getState().inputStates[""].team!
  expect(thinking).toMatchObject({ teamEnabled: !enabled, ordinaryValue: "low", teamRequest: { enabled: !enabled } })
  await thinking.choose("none")
  await thinking.choose("ultra")
  flush()
  expect(thinking).toMatchObject({ teamEnabled: !enabled, ordinaryValue: "none", thinkingMode: "standard" })
  await thinking.toggleTeam()
  flush()
  await thinking.toggleTeam()
  flush()
  appStore.getState().clearInputTeamIfCurrent("", submitted)
  flush()
  expect(thinking.teamEnabled).toBe(!enabled)
  appStore.getState().clearInputTeamIfCurrent("", appStore.getState().inputStates[""].team!)
  flush()
  expect(thinking.teamEnabled).toBe(enabled)
})

it.each(["team", "effort"])("keeps a draft %s override across a legacy default refresh", async (choice) => {
  admit([provider("test", ["model"])], { provider: "test", model: "model" })
  const updateDefault = (legacy: boolean) => {
    providerStore.setState((state) => ({ providerSnapshot: {
      ...state.providerSnapshot!, features: { provider_model_ref: true, chat_team_by_default: false, chat_ultra_by_default: legacy },
    } }))
    flush()
  }
  updateDefault(false)
  const { controls: { thinking } } = mountModels()
  if (choice === "team") await thinking.toggleTeam()
  else await thinking.choose("low")
  flush()
  updateDefault(true)
  expect(thinking).toMatchObject({
    thinkingMode: "standard", ordinaryValue: choice === "effort" ? "low" : "auto",
    teamRequest: { enabled: choice === "team" },
  })
})

it("projects a legacy Ultra draft to its supported effort and leaves it intact until a selection", async () => {
  const ref = { provider: "test", model: "legacy" }
  admit([provider("test", ["legacy"])], ref)
  providerStore.setState((state) => ({ providerSnapshot: {
    ...state.providerSnapshot!, features: {
      chat_ultra_by_default: true, chat_team_by_default: false, chat_ultra_effort: "high", provider_model_ref: true,
    },
  } }))
  const { controls: { thinking } } = mountModels()
  expect(thinking).toMatchObject({ teamEnabled: true, allowUltra: false, ordinaryValue: "high", thinkingMode: "ultra" })
  expect(thinking.teamRequest).toBeUndefined()
  try {
    await thinking.toggleTeam()
    flush()
    expect(thinking).toMatchObject({ teamEnabled: false, ordinaryValue: "high", thinkingMode: "standard", teamRequest: { enabled: false } })
  } finally {
    const revision = appStore.getState().inputStates[""]?.thinkingModeRevision
    if (revision) appStore.getState().clearInputThinkingModeIfRevision("", revision)
  }
})

it("keeps Ultra visible on an alternate model until the user chooses an ordinary tier", async () => {
  admit([provider("test", ["legacy", "alternate"])], { provider: "test", model: "legacy" })
  providerStore.setState((state) => ({ providerSnapshot: {
    ...state.providerSnapshot!, features: {
      chat_ultra_by_default: true, chat_team_by_default: false, chat_ultra_effort: "high", provider_model_ref: true,
    },
  } }))
  const { controls } = mountModels()
  await controls.chooseModel({ provider: "test", model: "alternate" })
  flush()
  const { thinking } = controls
  expect(thinking).toMatchObject({ teamAvailable: false, allowUltra: true, thinkingMode: "ultra" })
  try {
    await thinking.choose("low")
    flush()
    expect(thinking).toMatchObject({ teamEnabled: true, ordinaryValue: "low", thinkingMode: "standard" })
    await thinking.toggleTeam()
    flush()
    expect(thinking).toMatchObject({ teamEnabled: false, ordinaryValue: "low" })
  } finally {
    const revision = appStore.getState().inputStates[""]?.thinkingModeRevision
    if (revision) appStore.getState().clearInputThinkingModeIfRevision("", revision)
  }
})

it("stages an existing Root choice until the exact session confirms it", async () => {
  const chat = savedChat()
  const { controls: { root, thinking } } = mountModels(chat, true)
  const birth = "a".repeat(64)
  const readback = async (team: boolean, token = birth, running = false) => {
    vi.mocked(agentClient.getSession).mockResolvedValue({ session: {
      id: chat.id, kind: "root", live_model_selection: true, root_orchestration_only: false, thinking_mode: "standard",
      root_mode_transition_epoch: 3, root_mode_birth_token: token, root_tool_authority_revision: 5,
      root_orchestration_prompt: team, reasoning_effort: "none", is_running: running,
    } } as Awaited<ReturnType<typeof agentClient.getSession>>)
    await root.refresh(chat.id)
    flush()
  }
  await readback(false)
  await thinking.toggleTeam()
  flush()
  expect(thinking).toMatchObject({
    teamPending: true, teamEnabled: true, ordinaryValue: "none", allowUltra: false,
    teamRequest: { sessionId: chat.id, enabled: true, expected: {
      birth_token: birth, epoch: 3, tool_authority_revision: 5, root_orchestration_prompt: false,
    } },
  })
  await readback(false, "b".repeat(64))
  expect(thinking.teamEnabled).toBe(false)
  expect(thinking.teamRequest).toBeUndefined()
  await readback(true, birth, true)
  expect(thinking.teamPending).toBe(false)
  expect(thinking.teamDisabled).toBe(true)
  expect(appStore.getState().inputStates[chat.id]?.team).toBeUndefined()
  await thinking.toggleTeam()
  flush()
  expect(thinking.teamEnabled).toBe(true)
  await readback(false)
  expect(thinking.teamEnabled).toBe(false)
})

it.each([
  ["ordinary-child", "ordinary-root"],
  [`ticket-${"a".repeat(32)}`, DEFAULT_SUPERVISOR_SESSION_ID],
])("shows the latest reasoning detail only for the same child lifetime %s", async (id, parent) => {
  const createdAt = "2026-11-19T00:00:00Z"
  const chat: ChatItem = {
    id, kind: "child", title: "Work", createdAt: Date.parse(createdAt), createdAtExact: createdAt, updatedAt: createdAt,
    messages: [], config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null, reasoningEffort: "low" },
  }
  const read = vi.spyOn(agentClient, "getSession").mockResolvedValue({ session: {
    id, kind: "child", parent_session_id: parent, created_at: createdAt, reasoning_effort: "max",
  } } as Awaited<ReturnType<typeof agentClient.getSession>>)
  const { controls: pane, setCurrent } = mountModels(chat)
  expect(pane.thinking.ordinaryValue).toBe("low")
  expect(read).not.toHaveBeenCalled()

  await readSessionExecutionDetail(id)
  flush()
  expect(pane.thinking.ordinaryValue).toBe("max")
  setCurrent({ ...chat, title: "Renamed Work", updatedAt: "2026-11-19T00:01:00Z" })
  flush()
  expect(pane.thinking.ordinaryValue).toBe("max")
  expect(read).toHaveBeenCalledExactlyOnceWith(id)

  setCurrent({ ...chat, createdAtExact: "2026-11-19T00:02:00Z" })
  flush()
  expect(pane.thinking.ordinaryValue).toBe("low")
})

it("does not carry a child model's effort across model or provider changes", async () => {
  const id = "child-model"
  const createdAt = "2026-11-19T00:00:00Z"
  const model = { provider: "p", model: "a" }
  const chat: ChatItem = {
    id, kind: "child", title: "Child", createdAt: Date.parse(createdAt), createdAtExact: createdAt, updatedAt: createdAt,
    messages: [], config: { systemPromptId: "", baseSystemPrompt: "", lastUsedEnhancedPrompt: null, model_ref: model },
  }
  vi.spyOn(agentClient, "getSession").mockResolvedValue({ session: {
    id, kind: "child", parent_session_id: "parent", created_at: createdAt, model: "a", model_ref: { ...model, reasoning_effort: "max" as const },
    title: id, title_version: 0, pinned: false, root_session_id: "parent", spawn_depth: 1,
    updated_at: createdAt, last_activity_at: createdAt, message_count: 0, has_attachments: false, is_running: false,
  } } as Awaited<ReturnType<typeof agentClient.getSession>>)
  const { controls, setCurrent } = mountModels(chat)
  await readSessionExecutionDetail(id)
  flush()
  expect(controls.thinking.ordinaryValue).toBe("max")
  for (const ref of [{ ...model, model: "b" }, { ...model, provider: "q" }]) {
    setCurrent({ ...chat, config: { ...chat.config!, model_ref: ref } })
    flush()
    expect(controls.thinking.ordinaryValue).toBe("auto")
  }
})

it("keeps an existing Child's saved provider and model visible", () => {
  admit([provider("provider", ["root-model", "child-model"])], { provider: "provider", model: "root-model" })
  const chat = savedChat("child-session", { kind: "child" })
  chat.config.model_ref = { provider: "provider", model: "child-model" }
  const { controls } = mountModels(chat)
  expect(controls.model).toBe("child-model")
  expect(controls.modelProvider).toBe("provider")
})

it("saves a same-name model from a different provider and locks admission until its acknowledgement", async () => {
  let acknowledge!: () => void
  const pending = new Promise<void>((resolve) => { acknowledge = resolve })
  const save = vi.spyOn(appStore.getState(), "changeSessionModel").mockReturnValue(pending)
  const draftModel = { provider: "first", model: "draft-model" }
  appStore.setState({ selectedModel: draftModel })
  admit([provider("first", ["same-model"]), provider("other", ["same-model"])],
    { provider: "first", model: "same-model" })
  const chat = savedChat()
  chat.config.model_ref = { provider: "first", model: "same-model" }
  const { controls } = mountModels(chat)
  const selected = { provider: "other", model: "same-model" }
  const saving = controls.chooseModel(selected)
  flush()
  try {
    expect(save).toHaveBeenCalledExactlyOnceWith(chat.id, selected, false)
    expect(controls.model).toBe("same-model")
    expect(controls.modelProvider).toBe("first")
    expect(controls.modelDisabled).toBe(true)
    expect(controls.busy).toBe(true)
    expect(appStore.getState().selectedModel).toEqual(draftModel)
    await controls.chooseModel(selected)
    expect(save).toHaveBeenCalledOnce()
  } finally {
    acknowledge()
  }
  await saving
  flush()
  expect(controls.modelDisabled).toBe(false)
  expect(controls.busy).toBe(false)
})

it("lists saved enabled models while keeping a historical bound model visible", () => {
  admit([provider("work", ["new-model", "vendor:custom-name"]), provider("other", ["other-model"]),
    provider("disabled", ["hidden"], {}, false)], { provider: "other", model: "other-model" })
  const chat = savedChat()
  chat.config.model_ref = { provider: "work", model: "historical-removed" }
  const { controls } = mountModels(chat)
  expect(controls.modelGroups).toEqual([
    { provider: "work", label: "work", models: ["new-model", "vendor:custom-name"] },
    { provider: "other", label: "other", models: ["other-model"] },
  ])
  expect(controls.model).toBe("historical-removed")
  expect(controls.modelProvider).toBe("work")
})

it("uses followed defaults only in an unbound new chat, never an existing session without model metadata", () => {
  const old = { provider: "first", model: "old" }
  const next = { provider: "second", model: "new" }
  const providers = [provider("first", ["old"]), provider("second", ["new"])]
  appStore.setState({ selectedModel: undefined })
  admit(providers, old)
  const { controls, setCurrent } = mountModels(savedChat())
  expect(controls.model).toBe("")
  admit(providers, next)
  flush()
  expect(controls.model).toBe("")
  expect(controls.modelProvider).toBeUndefined()
  setCurrent(null)
  flush()
  expect(controls.model).toBe(next.model)
  expect(controls.modelProvider).toBe(next.provider)
  appStore.getState().setSelectedModel(old)
  admit(providers, next)
  flush()
  expect(controls.model).toBe(old.model)
  expect(controls.modelProvider).toBe(old.provider)
})

it("falls back for a disabled draft provider without overwriting its cached preference", () => {
  const pinnedDraft = { provider: "old", model: "old-model" }
  appStore.setState({ selectedModel: pinnedDraft })
  const other = provider("other", ["other-model", "other-custom"])
  admit([provider("old", ["old-model"]), other], pinnedDraft)
  const { controls } = mountModels()
  expect(controls.model).toBe("old-model")
  admit([provider("old", ["old-model"], {}, false), other], { provider: "other", model: "other-model" })
  flush()
  expect(appStore.getState().selectedModel).toEqual(pinnedDraft)
  expect(controls.modelGroups).toEqual([{ provider: "other", label: "other", models: ["other-model", "other-custom"] }])
  expect(controls.model).toBe("other-model")
})

it("offers and selects the first provider's saved admission before Chat defaults exist", () => {
  admit([provider("first", ["first-model", "second-model", "third-model"], { model: "first-model" })])
  const { controls } = mountModels()
  expect(controls.modelGroups).toEqual([{ provider: "first", label: "first", models: ["first-model", "second-model", "third-model"] }])
  expect(controls.model).toBe("first-model")
})

it.each(["empty", "unavailable"] as const)("omits model options when admission is %s", (mode) => {
  admit([provider("first", mode === "empty" ? [] : ["previously-admitted"])])
  if (mode === "unavailable") providerStore.setState({ providerStatus: "unavailable" })
  const { controls } = mountModels()
  expect(controls.modelGroups).toEqual([])
})

it("keeps running model controls locked for older hosts", async () => {
  const draftModel = { provider: "first", model: "first-model" }
  appStore.setState({ selectedModel: draftModel })
  const save = vi.spyOn(appStore.getState(), "changeSessionModel").mockResolvedValue(undefined)
  admit([provider("first", ["first-model", "second-model"])], draftModel)
  const { controls } = mountModels(savedChat("running", { isRunning: true }))
  expect(controls.modelDisabled).toBe(true)
  await controls.chooseModel({ provider: "first", model: "second-model" })
  expect(save).not.toHaveBeenCalled()
  expect(appStore.getState().selectedModel).toEqual(draftModel)
})

it.each(["child", undefined] as const)("reads an active child capability once when its listed kind is %s", async (kind) => {
  const chat = savedChat("active-child", { kind, isRunning: true })
  const detail = vi.spyOn(agentClient, "getSession").mockResolvedValue({ session: {
    id: chat.id, kind: "child", live_model_selection: true, is_running: true,
  } } as Awaited<ReturnType<typeof agentClient.getSession>>)
  const { controls, setCurrent } = mountModels(chat)
  await vi.waitFor(() => expect(controls.modelDisabled).toBe(false))
  setCurrent({ ...chat, title: "new title" })
  flush()
  expect(detail).toHaveBeenCalledOnce()
})

it("saves a different model while an active host supports live selection", async () => {
  const model = { provider: "first", model: "second-model" }
  const save = vi.spyOn(appStore.getState(), "changeSessionModel").mockResolvedValue(undefined)
  admit([provider("first", ["first-model", "second-model"])])
  const { controls } = mountModels(savedChat("running", { isRunning: true }), true)
  await vi.waitFor(() => expect(controls.modelDisabled).toBe(false))
  await controls.chooseModel(model)
  expect(save).toHaveBeenCalledExactlyOnceWith("running", model, true)
})

it("discards an old model error after navigation away and back to the same session", async () => {
  let reject!: (error: Error) => void
  const pending = new Promise<void>((_resolve, fail) => { reject = fail })
  const save = vi.spyOn(appStore.getState(), "changeSessionModel").mockReturnValueOnce(pending)
  const current = { provider: "provider", model: "first-model" }
  const desired = { provider: "provider", model: "second-model" }
  admit([provider("provider", ["first-model", "second-model"])], current)
  const origin = savedChat("A", { kind: "child" })
  origin.config.model_ref = current
  const { controls, setCurrent } = mountModels(origin)
  const changing = controls.chooseModel(desired)
  flush()
  expect(save).toHaveBeenCalledExactlyOnceWith("A", desired, false)
  expect(controls.busy).toBe(true)
  setCurrent(savedChat("B", { kind: "child" }))
  flush()
  expect(controls.pendingSessionId).toBe("A")
  setCurrent(origin)
  flush()
  reject(new Error("A's old model save failed"))
  await changing
  flush()
  expect(controls.modelError).toBeNull()
  expect(controls.model).toBe("first-model")
  expect(controls.busy).toBe(false)
})
