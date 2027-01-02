import { createSignal, flush as flushSolid, For, Show } from "solid-js"
import { render, type JSX } from "@solidjs/web"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { serviceFactory } from "@services/common/ServiceFactory"
import { apiClient } from "@services/api"
import { appStore } from "@shared/store/appStore/state"
import { settingsService, type FetchModelsResponse } from "@services/config/SettingsService"
import { providerStore, type ProviderState } from "@shared/store/appStore/slices/providerState"
import {
  findProviderSnapshotRelationIssues,
  type ProviderInstance,
  type ProviderInstancesConfig,
} from "@shared/types/providerConfig"
import { createModelVerification } from "../shell/modelVerification"
import { SettingsProviders } from "./SettingsProviders"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogTitle,
} from "../ui/responsive-dialog"
import { DefaultsEditor } from "./DefaultsEditor"
import { ChatDefaultConflict, draftFromDefaults, saveDefaults } from "./providerDefaults"
import { InstanceEditor } from "./InstanceEditor"

// Use the actual provider editors, including the editable combobox. The
// artifact browser suites exercise Kobalte's real portaled primitives.
vi.mock("../ui/responsive-dialog", () => import("./test/ResponsiveDialog"))
vi.mock("../ui/switch", () => ({
  Switch: (props: {
    checked: boolean; disabled?: boolean; id?: string; "aria-label"?: string; onCheckedChange: (checked: boolean) => void;
  }) => <button type="button" role="switch" aria-checked={props.checked ? "true" : "false"} id={props.id}
    aria-label={props["aria-label"]} disabled={props.disabled} onClick={() => props.onCheckedChange(!props.checked)} />,
}))
vi.mock("../ui/select", () => ({
  Select: (props: {
    label: string; value?: string; placeholder?: string; disabled?: boolean; selectOnly?: boolean;
    options: Array<{ value: string; label: string; disabled?: boolean }>;
    onValueChange: (value: string) => void;
  }) => {
    const [open, setOpen] = createSignal(false)
    const choose = (option: (typeof props.options)[number]) => {
      if (option.disabled) return
      props.onValueChange(option.value)
      setOpen(false)
    }
    return <>
      <button type="button" role={props.selectOnly ? "combobox" : undefined} aria-label={props.label}
        aria-haspopup="listbox" aria-expanded={open() ? "true" : "false"} disabled={props.disabled}
        onClick={() => setOpen(!open())} onKeyDown={(event) => {
          if (event.key === "ArrowDown") setOpen(true)
          if (event.key === "Escape") setOpen(false)
        }}>{props.options.find(({ value }) => value === props.value)?.label ?? props.placeholder}</button>
      <Show when={open()}>
        <div role="listbox">
          <For each={props.options}>{(option) => <button type="button" role="option"
            aria-disabled={option.disabled ? "true" : undefined} onClick={() => choose(option)}
            onKeyDown={(event) => { if (event.key === "Enter") choose(option) }}>{option.label}</button>}</For>
        </div>
      </Show>
    </>
  },
}))

const disposers: Array<() => void> = []
const schedule = setTimeout
const initialStore = providerStore.getState()
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView")

const instance: ProviderInstance = {
  id: "openai-primary",
  type: "openai",
  label: "Primary OpenAI",
  enabled: true,
  config: { api_key_configured: true, base_url: "https://api.openai.com/v1", runtime_models: ["gpt-5.4", "gpt-5.6", "gpt-5.6-sol", "gpt-5.6-luna", "new-chat", "new-planning", "new-review"] },
}

const snapshot = (model = "gpt-5.4"): ProviderInstancesConfig => ({
  instances: [instance],
  default_provider_instance_id: instance.id,
  defaults: { chat: { provider: instance.id, model } },
  features: { provider_model_ref: true },
})

const mount = async (element: () => JSX.Element) => {
  const container = document.body.appendChild(document.createElement("div"))
  const dispose = render(element, container)
  disposers.push(() => { dispose(); container.remove() })
  await settle()
  return container
}

async function settle(action: () => unknown = () => undefined) {
  await action()
  await new Promise<void>((resolve) => schedule(resolve, 0))
  flushSolid()
}

const click = async (element: Element | null) => {
  expect(element).not.toBeNull()
  await settle(async () => {
    ;(element as HTMLElement).click()
    await Promise.resolve()
  })
}

const changeInput = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  await settle(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
    await Promise.resolve()
  })
}

const accessibleName = (element: Element): string => {
  const direct = element.getAttribute("aria-label")
  if (direct) return direct
  return (element.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim()
}

const roleByName = (role: string, name: string, scope: ParentNode = document): HTMLElement => {
  const element = [...scope.querySelectorAll(`[role="${role}"]`)].find(
    (candidate) => accessibleName(candidate) === name,
  )
  expect(element, `${role} named ${name}`).toBeDefined()
  return element as HTMLElement
}

const field = (scope: ParentNode, label: string): HTMLInputElement => {
  const owner = [...scope.querySelectorAll("label")].find((element) => element.textContent?.trim() === label)
  const input = owner?.querySelector("input")
  expect(input, `input named ${label}`).toBeDefined()
  return input!
}

const press = async (element: Element, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  await settle(() => element.dispatchEvent(event))
  return event
}

const chooseSelectOption = async (triggerName: string, optionText: string) => {
  const trigger = roleByName("combobox", triggerName)
  await press(trigger, "ArrowDown")
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (candidate) => candidate.textContent === optionText,
  )
  expect(option, `option ${optionText}`).toBeDefined()
  await press(option!, "Enter")
}

const setStore = (patch: Partial<ProviderState>) => {
  appStore.setState({ fetchModels: vi.fn().mockResolvedValue(undefined) })
  providerStore.setState({
    ...initialStore,
    providerSnapshot: snapshot(),
    providerStatus: "ready",
    providerError: null,
    loadProviderInstances: vi.fn().mockResolvedValue(snapshot()),
    loadCatalog: vi.fn().mockResolvedValue(undefined),
    fetchCatalogModels: vi.fn().mockResolvedValue(undefined),
    createProviderInstance: vi.fn().mockResolvedValue(snapshot()),
    updateProviderInstance: vi.fn().mockResolvedValue(snapshot()),
    deleteProviderInstance: vi.fn().mockResolvedValue(snapshot()),
    ...patch,
  })
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  })
})

afterAll(() => {
  if (originalScrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView")
  }
})

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.replaceChildren()
  localStorage.clear()
  providerStore.setState(initialStore, true)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("Provider Settings authority states", () => {
  it.each([
    ["unavailable", "提供方设置当前不可用。"],
    ["incompatible", "提供方配置格式与 Lotus Next 不兼容。"],
  ] as const)("renders %s as an explicit failure instead of an empty provider list", async (status, message) => {
    setStore({
      providerSnapshot: null,
      providerStatus: status,
      providerError: status === "unavailable" ? "Provider settings are unavailable" : "Invalid payload",
    })

    const container = await mount(() => <SettingsProviders />)

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(message)
    expect(container.textContent).not.toContain("暂无提供方实例")
    expect(container.textContent).not.toContain("新增")
  })

  it("routes list mutations through the canonical store actions", async () => {
    const spareInstance: ProviderInstance = {
      ...instance,
      id: "openai-spare",
      label: "Spare OpenAI",
    }
    const current = { ...snapshot(), instances: [instance, spareInstance] }
    const updateProviderInstance = vi.fn().mockResolvedValue(snapshot())
    const deleteProviderInstance = vi.fn().mockResolvedValue(snapshot())
    setStore({
      providerSnapshot: current,
      updateProviderInstance,
      deleteProviderInstance,
    })
    const container = await mount(() => <SettingsProviders />)
    const spareRow = [...container.querySelectorAll("li")].find((row) =>
      row.textContent?.includes(spareInstance.label),
    )

    await click(spareRow?.querySelector('button[role="switch"]') ?? null)
    expect(updateProviderInstance).toHaveBeenCalledWith(spareInstance.id, {
      enabled: false, base: { type: spareInstance.type, enabled: true },
    })

    await click(spareRow?.querySelector('button[aria-label="删除"]') ?? null)
    const confirm = [...document.querySelectorAll("button")].find((button) => button.textContent === "删除")
    await click(confirm ?? null)
    expect(deleteProviderInstance).toHaveBeenCalledWith(spareInstance.id)
  })

  it("routes disabling the Chat provider through model preferences", async () => {
    const updateProviderInstance = vi.fn().mockResolvedValue(snapshot())
    setStore({ updateProviderInstance })
    const container = await mount(() => <SettingsProviders />)

    await click(container.querySelector('button[role="switch"]'))

    expect(updateProviderInstance).not.toHaveBeenCalled()
    expect(container.textContent).toContain(
      "请先将「对话」模型偏好切换到其他已启用提供方并保存，再停用此实例。",
    )
  })

  it("does not expose a separate global default Provider choice", async () => {
    const current = snapshot()
    setStore({
      loadProviderInstances: vi.fn(async () => {
        providerStore.setState({
          providerSnapshot: current,
          providerRepairSnapshot: null,
          providerRepairIssues: [],
          providerStatus: "ready",
        })
        return current
      }),
    })
    const container = await mount(() => <SettingsProviders />)
    await settle()

    expect(container.querySelector('button[aria-label="设为默认"]')).toBeNull()
    expect(container.textContent).not.toContain("打勾的是默认")
    expect(container.textContent).not.toContain("· 默认")
    expect(container.textContent).toContain("默认对话模型")
  })

  it("keeps every repair path visible while degraded defaults remain runtime-ineligible", async () => {
    const degraded: ProviderInstancesConfig = {
      ...snapshot(),
      default_provider_instance_id: "deleted-default",
      defaults: {
        chat: { provider: "deleted-chat", model: "chat-model" },
        planning: { provider: "deleted-planning", model: "planning-model" },
        subagent_models: {
          reviewer: { provider: "deleted-reviewer", model: "review-model" },
        },
      },
    }
    setStore({
      providerSnapshot: null,
      providerRepairSnapshot: degraded,
      providerRepairIssues: findProviderSnapshotRelationIssues(degraded),
      providerStatus: "degraded",
      loadProviderInstances: vi.fn().mockResolvedValue(degraded),
    })

    const container = await mount(() => <SettingsProviders />)

    expect(container.textContent).toContain("提供方或模型偏好中有失效引用")
    expect(container.textContent).toContain("Primary OpenAI")
    expect(container.textContent).toContain("新增")
    expect(container.textContent).toContain("当前提供方路由尚未与「对话」模型偏好同步")
    expect(container.textContent).toContain("deleted-chat(已失效，请替换)")
    expect(container.textContent).toContain("deleted-planning(已失效，请替换)")
    expect(container.textContent).toContain("reviewer")
    expect(container.querySelector("details")?.open).toBe(true)
    expect(container.querySelector('button[aria-label="设为默认"]')).toBeNull()
  })
})

describe("Provider add and model discovery", () => {
  const discoveredModel = {
    reference: { provider: "created-provider", model: "claude-discovered" },
    display_name: "Claude Discovered",
    provider_display_name: "Created provider",
    capabilities: {
      supports_tools: true,
      supports_vision: false,
      supports_reasoning: true,
    },
  }

  const created: ProviderInstance = {
    id: "created-provider",
    type: "anthropic",
    label: "Anthropic",
    enabled: true,
    config: { api_key_configured: true },
  }

  const arrangeCreate = (fetchCatalogModels: ProviderState["fetchCatalogModels"]) => {
    const createdSnapshot = { ...snapshot(), instances: [instance, created] }
    const createProviderInstance = vi.fn().mockImplementation(async () => {
      providerStore.setState({
        providerSnapshot: createdSnapshot,
        providerStatus: "ready",
      })
      return {
        instance: created,
        responseValid: true,
        authorityRefreshed: true,
        instanceConfirmed: true,
      }
    })
    const updateProviderInstance = vi.fn().mockResolvedValue(createdSnapshot)
    setStore({
      createProviderInstance,
      updateProviderInstance,
      fetchCatalogModels,
    })
    return { createProviderInstance, updateProviderInstance, createdSnapshot }
  }

  const submitNewProvider = async (container: HTMLElement) => {
    await click(
      [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("新增")) ?? null,
    )
    await click(container.querySelector('[data-provider-preset="anthropic"]'))
    const apiKey = container.querySelector<HTMLInputElement>('input[type="password"]')!
    await changeInput(apiKey, "submitted-secret")
    await click(container.querySelector('[data-provider-action="discover"]'))
    await settle()
  }

  it("keeps a pending label while a file edit changes the URL and saves only the label", async () => {
    const updateProviderInstance = vi.fn().mockResolvedValue(snapshot())
    setStore({ updateProviderInstance })
    const container = await mount(() => <SettingsProviders />)
    await click(container.querySelector('button[aria-label="编辑"]'))
    await changeInput(field(container, "名称"), "Local edit")
    const remote = { ...instance, config: { ...instance.config, base_url: "https://example.test/v1" } }
    await settle(() => providerStore.setState({ providerSnapshot: { ...snapshot(), instances: [remote] } }))
    expect(field(container, "名称").value).toBe("Local edit")
    await click(container.querySelector('[data-provider-action="connection"]'))
    expect(updateProviderInstance).toHaveBeenCalledWith(instance.id, {
      base: { type: "openai", label: instance.label, config: {} }, label: "Local edit", config: {},
    })
  })

  it("fetches upstream candidates from the open editor without saving or resetting its draft", async () => {
    const candidate = { ...discoveredModel, reference: { provider: instance.id, model: "upstream-model" } }
    let finishDiscovery!: () => void
    const fetchCatalogModels = vi.fn((provider = instance.id) => new Promise<FetchModelsResponse>((resolve) => {
      finishDiscovery = () => {
        providerStore.setState({ discoveredModelsByProvider: { [provider]: [candidate] } })
        resolve({ fetched: [{ provider, models: [candidate] }] })
      }
    }))
    const updateProviderInstance = vi.fn()
    setStore({ fetchCatalogModels, updateProviderInstance })
    const container = await mount(() => <SettingsProviders />)
    await click(container.querySelector('[data-provider-models]'))
    const editor = container.querySelector('[data-testid="runtime-models-editor"]')!
    await click(editor.querySelector('button[aria-controls$="-manual"]'))
    await changeInput(editor.querySelector<HTMLInputElement>('input[aria-label="自定义模型 ID"]')!, "custom/draft-model")
    await click([...editor.querySelectorAll("button")].find((button) => button.textContent === "添加模型") ?? null)

    await click(editor.querySelector('button[aria-controls$="-upstream"]'))
    const fetchButton = editor.querySelector<HTMLButtonElement>('button[aria-label="获取上游模型"]')!
    await click(fetchButton)
    await click(fetchButton)
    expect(fetchCatalogModels).toHaveBeenCalledExactlyOnceWith(instance.id)
    expect(fetchButton.disabled).toBe(true)
    expect(fetchButton.getAttribute("aria-busy")).toBe("true")
    expect(editor.textContent).toContain("正在获取上游模型")

    await settle(async () => finishDiscovery())
    await settle()
    expect(fetchButton.disabled).toBe(false)
    expect(editor.textContent).toContain("已发现 1 个候选模型")
    expect(editor.querySelector<HTMLInputElement>('input[aria-label="upstream-model"]')?.checked).toBe(false)
    expect(editor.querySelector<HTMLInputElement>('input[aria-label="custom/draft-model"]')?.checked).toBe(true)
    expect(container.textContent).toContain(instance.label)
    expect(providerStore.getState().providerSnapshot?.instances[0].config.runtime_models).toEqual(instance.config.runtime_models)
    expect(updateProviderInstance).not.toHaveBeenCalled()
  })

  it("shows discovery failures beside the search field and supports retry without losing selections", async () => {
    const fetchCatalogModels = vi.fn()
      .mockRejectedValueOnce(new Error("upstream-secret-canary"))
      .mockResolvedValueOnce({ fetched: [{ provider: instance.id, models: [] }] })
    setStore({ fetchCatalogModels })
    const container = await mount(() => <SettingsProviders />)
    await click(container.querySelector('[data-provider-models]'))
    const editor = container.querySelector('[data-testid="runtime-models-editor"]')!
    const fetchButton = editor.querySelector<HTMLButtonElement>('button[aria-label="获取上游模型"]')!

    await click(fetchButton)
    expect(editor.querySelector('[role="alert"]')?.textContent).toContain("模型发现失败")
    expect(document.body.textContent).not.toContain("upstream-secret-canary")
    expect(fetchButton.disabled).toBe(false)
    expect(editor.querySelector<HTMLInputElement>('input[aria-label="gpt-5.4"]')?.checked).toBe(true)
    await click(fetchButton)
    expect(fetchCatalogModels).toHaveBeenCalledTimes(2)
    expect(editor.querySelector('[role="alert"]')).toBeNull()
    expect(editor.textContent).toContain("未发现模型")
    expect(editor.querySelector<HTMLInputElement>('input[aria-label="gpt-5.4"]')?.checked).toBe(true)
  })

  it("explains that a new provider must be saved before upstream discovery", async () => {
    const onFetchModels = vi.fn()
    const container = await mount(() => <InstanceEditor instance={null} onSave={vi.fn()} onCancel={vi.fn()} onFetchModels={onFetchModels} />)
    const fetchButton = container.querySelector<HTMLButtonElement>('button[aria-label="获取上游模型"]')!
    expect(fetchButton.disabled).toBe(true)
    expect(container.textContent).toContain("请先保存提供方，再获取上游模型")
    await click(fetchButton)
    expect(onFetchModels).not.toHaveBeenCalled()
  })

  it.each(["base_url", "api_key"])("requires saving a changed %s before fetching with stored credentials", async (changedField) => {
    const onFetchModels = vi.fn()
    const container = await mount(() => <InstanceEditor instance={instance} onSave={vi.fn()} onCancel={vi.fn()} onFetchModels={onFetchModels} />)
    const fetchButton = container.querySelector<HTMLButtonElement>('button[aria-label="获取上游模型"]')!
    const input = field(container, changedField === "api_key" ? "API Key" : "Base URL(可选)")
    const initialValue = input.value
    expect(fetchButton.disabled).toBe(false)
    await changeInput(input, changedField === "api_key" ? "new-secret" : "https://new-upstream.example/v1")
    expect(fetchButton.disabled).toBe(true)
    expect(container.textContent).toContain("连接设置已修改，请先保存")
    await click(fetchButton)
    expect(onFetchModels).not.toHaveBeenCalled()
    await changeInput(input, initialValue)
    expect(fetchButton.disabled).toBe(false)
    await click(fetchButton)
    expect(onFetchModels).toHaveBeenCalledOnce()
  })

  it("uses the exact created id, exposes discovered choices, and persists the selection", async () => {
    const fetchCatalogModels = vi.fn().mockImplementation(async (provider: string) => {
      expect(provider).toBe(created.id)
      providerStore.setState({
        discoveredModelsByProvider: { [provider]: [discoveredModel] },
      })
      return { fetched: [{ provider, models: [discoveredModel] }] }
    })
    const { createProviderInstance, updateProviderInstance } = arrangeCreate(fetchCatalogModels)
    const container = await mount(() => <SettingsProviders />)

    await submitNewProvider(container)

    expect(createProviderInstance).toHaveBeenCalledTimes(1)
    expect(fetchCatalogModels).toHaveBeenCalledExactlyOnceWith(created.id)
    expect(container.textContent).toContain("实例已保存，并发现 1 个候选模型")
    expect(providerStore.getState().catalog).toBeNull()
    const selectedCandidate = container.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="claude-discovered"]')!
    expect(selectedCandidate.checked).toBe(false)
    expect(updateProviderInstance).not.toHaveBeenCalled()
    await click(selectedCandidate)

    const modelInput = roleByName("combobox", "默认模型(可选)", container) as HTMLInputElement
    await settle(async () => modelInput.focus())
    const option = [...container.querySelectorAll('[role="option"]')].find((candidate) =>
      candidate.textContent?.includes("claude-discovered"),
    )
    await click(option ?? null)
    expect(modelInput.value).toBe("claude-discovered")

    await click(container.querySelector('[data-provider-action="models"]'))
    await settle()
    expect(updateProviderInstance).toHaveBeenCalledWith(
      created.id,
      expect.objectContaining({
        config: expect.objectContaining({ model: "claude-discovered", runtime_models: ["claude-discovered"] }),
      }),
    )
  })

  it("does not repeat the full catalog load across the create reload transition", async () => {
    const createdSnapshot = { ...snapshot(), instances: [instance, created] }
    const loadCatalog = vi.fn().mockResolvedValue(undefined)
    const fetchCatalogModels = vi.fn().mockResolvedValue({
      fetched: [{ provider: created.id, models: [] }],
    })
    let finishCreate!: () => void
    const createProviderInstance = vi.fn().mockImplementation(async () => {
      providerStore.setState({ providerStatus: "loading" })
      return new Promise((resolve) => {
        finishCreate = () => {
          providerStore.setState({
            providerSnapshot: createdSnapshot,
            providerStatus: "ready",
          })
          resolve({
            instance: created,
            responseValid: true,
            authorityRefreshed: true,
            instanceConfirmed: true,
          })
        }
      })
    })
    setStore({ loadCatalog, createProviderInstance, fetchCatalogModels })
    const container = await mount(() => <SettingsProviders />)

    expect(loadCatalog).toHaveBeenCalledOnce()
    await submitNewProvider(container)
    expect(providerStore.getState().providerStatus).toBe("loading")
    expect(loadCatalog).toHaveBeenCalledOnce()

    await settle(async () => finishCreate())
    await settle()

    expect(fetchCatalogModels).toHaveBeenCalledExactlyOnceWith(created.id)
    expect(loadCatalog).toHaveBeenCalledOnce()
  })

  it("reports saved partial success without leaking discovery errors and accepts a custom id", async () => {
    const canary = "upstream-secret-canary"
    const fetchCatalogModels = vi.fn().mockRejectedValue(new Error(canary))
    const { updateProviderInstance } = arrangeCreate(fetchCatalogModels)
    const container = await mount(() => <SettingsProviders />)

    await submitNewProvider(container)

    expect(container.textContent).toContain("实例已保存。模型发现失败")
    expect(document.body.textContent).not.toContain(canary)
    expect(container.querySelector<HTMLButtonElement>('[data-provider-action="models"]')!.disabled).toBe(true)
    expect(updateProviderInstance).not.toHaveBeenCalled()
    await click(container.querySelector('button[aria-controls$="-manual"]'))
    await changeInput(container.querySelector<HTMLInputElement>('input[aria-label="自定义模型 ID"]')!, " vendor/custom-model ")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "添加模型") ?? null)
    const modelInput = roleByName("combobox", "默认模型(可选)", container) as HTMLInputElement
    await changeInput(modelInput, "vendor/custom-model")
    await click(container.querySelector('[data-provider-action="models"]'))
    await settle()

    expect(updateProviderInstance).toHaveBeenCalledWith(
      created.id,
      expect.objectContaining({
        config: expect.objectContaining({ model: "vendor/custom-model", runtime_models: ["vendor/custom-model"] }),
      }),
    )
  })

  it("keeps the saved editor open and gives custom-id guidance for an empty catalog", async () => {
    const fetchCatalogModels = vi.fn().mockResolvedValue({
      fetched: [{ provider: created.id, models: [] }],
    })
    arrangeCreate(fetchCatalogModels)
    const container = await mount(() => <SettingsProviders />)

    await submitNewProvider(container)

    expect(container.textContent).toContain("实例已保存，但未发现模型")
    expect(container.querySelector('button[aria-controls$="-manual"]')).not.toBeNull()
  })

  it("shows in-progress discovery after save before the targeted request settles", async () => {
    let finishDiscovery!: (response: FetchModelsResponse) => void
    const discovery = new Promise<FetchModelsResponse>((resolve) => {
      finishDiscovery = resolve
    })
    const fetchCatalogModels = vi.fn(() => discovery)
    arrangeCreate(fetchCatalogModels)
    const container = await mount(() => <SettingsProviders />)

    await submitNewProvider(container)
    expect(container.textContent).toContain("实例已保存，正在获取模型…")

    await settle(async () => finishDiscovery({ fetched: [{ provider: created.id, models: [] }] }))
    await settle()
    expect(container.textContent).toContain("实例已保存，但未发现模型")
  })

  it("blocks duplicate creation after a malformed successful create response", async () => {
    const fetchCatalogModels = vi.fn()
    const createdSnapshot = { ...snapshot(), instances: [instance, created] }
    const createProviderInstance = vi.fn().mockImplementation(async () => {
      providerStore.setState({
        providerSnapshot: createdSnapshot,
        providerStatus: "ready",
      })
      return {
        instance: null,
        responseValid: false,
        authorityRefreshed: true,
        instanceConfirmed: false,
      }
    })
    const loadProviderInstances = vi.fn().mockResolvedValue(createdSnapshot)
    setStore({
      createProviderInstance,
      fetchCatalogModels,
      loadProviderInstances,
    })
    const container = await mount(() => <SettingsProviders />)

    await submitNewProvider(container)

    expect(container.textContent).toContain("实例已保存且列表已重新加载")
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("新增"))).toBe(false)
    expect(fetchCatalogModels).not.toHaveBeenCalled()

    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "重新加载") ?? null)
    await settle()
    expect(loadProviderInstances).toHaveBeenCalled()
    expect(container.textContent).toContain("请从列表中选择刚保存的实例继续")
    expect([...container.querySelectorAll("button")].some((button) => button.textContent?.includes("新增"))).toBe(false)

    const createdRow = [...container.querySelectorAll("li")].find((row) => row.textContent?.includes(created.label))
    await click(createdRow?.querySelector('button[aria-label="编辑"]') ?? null)
    expect(container.textContent).not.toContain("创建响应缺少有效实例 ID")
    expect(field(container, "名称").value).toBe(created.label)
  })
})

describe("Magpie session grouping", () => {
  const template = { common: { headers: { "X-Magpie-Session": { type: "format", template: "{session_affinity}" } } } }
  const button = (scope: HTMLElement, name: string) =>
    [...scope.querySelectorAll("button")].find(item => item.textContent?.trim() === name) ?? null

  it("edits only a selected provider's draft until save and supports removing the template", async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const editor = await mount(() => <InstanceEditor instance={instance} onSave={save} onCancel={vi.fn()} />)
    await click(button(editor, "高级设置"))
    const overrides = editor.querySelector<HTMLTextAreaElement>('textarea[placeholder*="X-Custom"]')!
    expect(overrides.value).toBe("")
    await click(button(editor, "填入会话请求头"))
    expect(JSON.parse(overrides.value)).toEqual(template)
    expect(save).not.toHaveBeenCalled()
    await click(button(editor, "保存"))
    expect(save.mock.calls[0][0].config.request_overrides).toEqual(template)
    const saved = { ...instance, config: { ...instance.config, request_overrides: template } }
    const reopened = await mount(() => <InstanceEditor instance={saved} onSave={save} onCancel={vi.fn()} />)
    await click(button(reopened, "移除会话请求头"))
    await click(button(reopened, "保存"))
    expect(save.mock.calls[1][0].config.request_overrides).toBeNull()
  })

  it("preserves operator rules without inserting a second session header", async () => {
    const headers = { "x-magpie-session": "operator", "X-Test": "fixture" }
    const request_overrides = { common: { headers } }
    const current = { ...instance, config: { ...instance.config, request_overrides } }
    const save = vi.fn().mockResolvedValue(undefined)
    const editor = await mount(() => <InstanceEditor instance={current} onSave={save} onCancel={vi.fn()} />)
    expect(editor.textContent).toContain("common.headers")
    expect(button(editor, "填入会话请求头")).toBeNull()
    expect(button(editor, "移除会话请求头")).toBeNull()
    await click(button(editor, "保存"))
    expect(save.mock.calls[0][0].config.request_overrides).toEqual(request_overrides)
  })
})

describe("Provider instance credential handling", () => {
  it("never prefills or writes back a stored credential mask", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={instance} onSave={onSave} onCancel={vi.fn()} />)
    const apiKey = container.querySelector<HTMLInputElement>('input[type="password"]')

    expect(apiKey?.value).toBe("")
    expect(apiKey?.placeholder).toContain("留空保持不变")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    await settle()

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0]?.[0].config).not.toHaveProperty("credential_change")
    expect(onSave.mock.calls[0]?.[0].config).not.toHaveProperty("api_key")
  })

  it("redacts both a submitted secret and a credential mask from mutation errors", async () => {
    const secret = "sk-super-secret-value"
    const mask = "****...****"
    const onSave = vi.fn().mockRejectedValue(new Error(`backend echoed ${secret} and ${mask}`))
    const container = await mount(() => <InstanceEditor instance={instance} onSave={onSave} onCancel={vi.fn()} />)
    const apiKey = container.querySelector<HTMLInputElement>('input[type="password"]')!
    await changeInput(apiKey, secret)
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    await settle()

    expect(container.textContent).toContain("[REDACTED]")
    expect(container.textContent).not.toContain(secret)
    expect(container.textContent).not.toContain(mask)
    expect(onSave.mock.calls[0]?.[0].config.credential_change).toEqual({ action: "replace", value: secret })
  })

  it("rejects a mask as a new credential", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={null} onSave={onSave} onCancel={vi.fn()} />)
    const apiKey = container.querySelector<HTMLInputElement>('input[type="password"]')!
    await changeInput(apiKey, "****...****")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)

    expect(onSave).not.toHaveBeenCalled()
    expect(container.textContent).toContain("API Key 不能使用掩码")
  })

  it("previews a preset without writing and keeps a cleared vendor base on the vendor's host", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={null} preset="kimi" step="connection" onSave={onSave} onCancel={vi.fn()} />)
    const address = container.querySelector<HTMLInputElement>('input[inputmode="url"]')!
    const key = container.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    const preview = container.querySelector(".conn-preview")!
    expect(address.value).toBe("https://api.moonshot.cn/v1")
    expect(preview.textContent).toContain("https://api.moonshot.cn/v1/models")
    expect(container.querySelector('[data-testid="runtime-models-editor"]')).toBeNull()
    await changeInput(address, "https://api.moonshot.cn/v1?key=private-query")
    expect(preview.textContent).not.toContain("private-query")
    await changeInput(address, "https://api.moonshot.cn/v1/chat/completions")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "移除后缀")!)
    expect(address.value).toBe("https://api.moonshot.cn/v1")
    await changeInput(address, "")
    await changeInput(key, "Bearer fixture-key")
    await click(container.querySelector('[data-provider-action="manual"]'))
    expect(onSave).not.toHaveBeenCalled()
    await changeInput(key, "fixture-key")
    await click(container.querySelector('[data-provider-action="manual"]'))
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "openai", config: expect.objectContaining({
        base_url: "https://api.moonshot.cn/v1", runtime_models: [],
        credential_change: { action: "replace", value: "fixture-key" },
      }),
    }), "manual")
  })

  it("clears a replacement key when an empty URL restores a different preset host", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={null} preset="deepseek" step="connection" onSave={onSave} onCancel={vi.fn()} />)
    const address = container.querySelector<HTMLInputElement>('input[inputmode="url"]')!
    const key = container.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    await changeInput(address, "https://api.openai.com/v1")
    await changeInput(key, "fixture-original-key")
    await changeInput(address, "")
    expect(key.value).toBe("")
    expect(container.querySelector(".conn-preview")?.textContent).toContain("https://api.deepseek.com/v1/models")
    await changeInput(key, "fixture-vendor-key")
    await changeInput(address, "https://api.deepseek.com/v1")
    expect(key.value).toBe("fixture-vendor-key")
    await click(container.querySelector('[data-provider-action="manual"]'))
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      config: expect.objectContaining({
        base_url: "https://api.deepseek.com/v1",
        credential_change: { action: "replace", value: "fixture-vendor-key" },
      }),
    }), "manual")
  })

  it("requires a new key after changing the origin even during key replacement", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={instance} step="connection" onSave={onSave} onCancel={vi.fn()} />)
    expect(container.querySelector('input[type="password"]')).toBeNull()
    await click(container.querySelector('[data-provider-action="replace"]'))
    const key = container.querySelector<HTMLInputElement>('input[type="password"]')!
    await changeInput(key, "old-origin-key")
    await changeInput(container.querySelector<HTMLInputElement>('input[inputmode="url"]')!, "https://gateway.example.com/v1")
    expect(key.value).toBe("")
    await click(container.querySelector('[data-provider-action="connection"]'))
    expect(onSave).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("端口")
    await changeInput(key, "new-origin-key")
    await click(container.querySelector('[data-provider-action="connection"]'))
    expect(onSave.mock.calls[0][0].edit.config).toEqual({
      base_url: "https://gateway.example.com/v1", credential_change: { action: "replace", value: "new-origin-key" },
    })
  })
})

describe("Explicit runtime model selection", () => {
  it("keeps model choices across a connection save and sends the credential exactly once", async () => {
    const [step, setStep] = createSignal<"models" | "connection">("models")
    const [current, setCurrent] = createSignal(instance)
    const onSave = vi.fn(async (payload, intent) => {
      setCurrent({ ...instance, config: { ...instance.config, runtime_models: payload.config.runtime_models } })
      if (intent === "discover") setStep("models")
    })
    const container = await mount(() => <InstanceEditor instance={current()} step={step()} onStepChange={setStep}
      onSave={onSave} onCancel={vi.fn()} />)
    const model = () => container.querySelector<HTMLInputElement>('input[aria-label="new-review"]')!
    await click(model())
    expect(model().checked).toBe(false)
    await click(container.querySelector('[data-provider-action="edit-connection"]'))
    await click(container.querySelector('[data-provider-action="replace"]'))
    await changeInput(container.querySelector<HTMLInputElement>('input[type="password"]')!, "rotated-key")
    await click(container.querySelector('[data-provider-action="discover"]'))
    expect(onSave.mock.calls[0][0].edit.config).toEqual({ credential_change: { action: "replace", value: "rotated-key" } })
    expect(model().checked).toBe(false)
    await click(container.querySelector('[data-provider-action="models"]'))
    expect(onSave.mock.calls[1][0].edit.config).toEqual({
      runtime_models: instance.config.runtime_models!.filter((model) => model !== "new-review"),
    })
  })

  it("shows unconfirmed Vision until explicitly set and preserves each model choice", async () => {
    const current: ProviderInstance = { ...instance, config: { ...instance.config, runtime_models: ["image", "text"] } }
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={current} onSave={onSave} onCancel={vi.fn()} />)
    const setVision = async (scope: HTMLElement, model: string, value: string) => {
      const select = scope.querySelector<HTMLSelectElement>(`select[aria-label="${model} 的 Vision 支持"]`)!
      expect(select).not.toBeNull()
      await settle(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })) })
    }
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="image 的 Vision 支持"]')!.value).toBe("unknown")
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="text 的 Vision 支持"]')!.value).toBe("unknown")
    await setVision(container, "image", "false")
    await setVision(container, "text", "false")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    const config = onSave.mock.calls[0][0].config
    expect(config.model_capabilities).toEqual({ image: { supports_vision: false }, text: { supports_vision: false } })
    const reloaded = await mount(() => <InstanceEditor instance={{ ...current, config: { ...current.config, ...config } }} onSave={onSave} onCancel={vi.fn()} />)
    expect(reloaded.querySelector<HTMLSelectElement>('select[aria-label="image 的 Vision 支持"]')!.value).toBe("false")
    expect(reloaded.querySelector<HTMLSelectElement>('select[aria-label="text 的 Vision 支持"]')!.value).toBe("false")
    const other = await mount(() => <InstanceEditor instance={{ ...current, id: "other" }} onSave={vi.fn()} onCancel={vi.fn()} />)
    expect(other.querySelector<HTMLSelectElement>('select[aria-label="image 的 Vision 支持"]')!.value).toBe("unknown")
    await setVision(reloaded, "image", "true")
    await click([...reloaded.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave.mock.calls[1][0].config.model_capabilities.image.supports_vision).toBe(true)
    expect(onSave.mock.calls[1][0].config.model_capabilities.text.supports_vision).toBe(false)
  })

  it("keeps untouched legacy missing and null Vision declarations on ordinary save", async () => {
    const current: ProviderInstance = { ...instance, config: { ...instance.config,
      runtime_models: ["missing", "null-model"],
      model_capabilities: { "null-model": { supports_vision: null, note: "keep" } },
    } }
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={current} onSave={onSave} onCancel={vi.fn()} />)
    for (const model of ["missing", "null-model"]) {
      expect(container.querySelector<HTMLSelectElement>(`select[aria-label="${model} 的 Vision 支持"]`)!.value).toBe("unknown")
    }
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave.mock.calls[0][0].config.model_capabilities).toEqual({ "null-model": { supports_vision: null, note: "keep" } })
  })

  it("saves only selected candidates and custom ids, and preserves an explicit empty list", async () => {
    const current = { ...instance, config: { ...instance.config, runtime_models: [] } }
    const candidates = ["usable", "unusable"].map((model) => ({
      reference: { provider: instance.id, model }, display_name: model,
      provider_display_name: instance.label,
      capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: false },
    }))
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={current} modelOptions={candidates} onSave={onSave} onCancel={vi.fn()} />)
    const editor = container.querySelector('[data-testid="runtime-models-editor"]')!
    expect([...editor.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every((input) => !input.checked)).toBe(true)
    await click(editor.querySelector('input[aria-label="usable"]'))
    await changeInput(editor.querySelector<HTMLInputElement>('input[aria-label="自定义模型 ID"]')!, " vendor:custom-name ")
    await click([...editor.querySelectorAll("button")].find((button) => button.textContent === "添加模型") ?? null)
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave.mock.calls[0]?.[0].config.runtime_models).toEqual(["usable", "vendor:custom-name"])
    expect(onSave.mock.calls[0]?.[0].config.runtime_models).not.toContain("unusable")
    expect(onSave.mock.calls[0]?.[0].config.model_capabilities).toEqual({})
  })

  it("does not admit a custom id while an IME composition is being confirmed", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={{ ...instance, config: { ...instance.config, runtime_models: [] } }} onSave={onSave} onCancel={vi.fn()} />)
    const input = container.querySelector<HTMLInputElement>('input[aria-label="自定义模型 ID"]')!
    await changeInput(input, "自定义模型")
    await settle(async () => input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", isComposing: true, bubbles: true, cancelable: true,
    })))
    expect(input.value).toBe("自定义模型")
    expect(container.querySelector('input[type="checkbox"]')).toBeNull()
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave.mock.calls[0]?.[0].config.runtime_models).toEqual([])
  })

  it("requires a custom default to be admitted through the provider first", async () => {
    setStore({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    await changeInput(roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement, "unadmitted")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    expect(post).not.toHaveBeenCalled()
    expect(container.textContent).toContain("请先将 unadmitted 加入该提供方的运行时模型并保存")
  })

  it("explains how to remove an admitted model still used by a default preference", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={instance} defaults={snapshot().defaults} onSave={onSave} onCancel={vi.fn()} />)
    await click(container.querySelector('input[type="checkbox"][aria-label="gpt-5.4"]'))
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave).not.toHaveBeenCalled()
    expect(container.textContent).toContain("模型偏好仍在使用 gpt-5.4")
  })

  it("allows explicitly clearing legacy fast and vision assignments after modern preferences move", async () => {
    const legacyInstance = { ...instance, config: { ...instance.config, fast_model: "old-fast", vision_model: "old-vision", runtime_models: ["gpt-5.4", "gpt-5.6", "old-fast", "old-vision"] } }
    const modernDefaults = { ...snapshot().defaults!, fast: { provider: instance.id, model: "gpt-5.6" }, vision: { provider: instance.id, model: "gpt-5.6" } }
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={legacyInstance} defaults={modernDefaults} onSave={onSave} onCancel={vi.fn()} />)
    const legacyField = (label: string) => [...container.querySelectorAll("label")].find((field) => field.textContent === label)!.querySelector<HTMLInputElement>("input")!
    expect(legacyField("旧版快速模型").value).toBe("old-fast")
    expect(legacyField("旧版视觉模型").value).toBe("old-vision")
    await click(container.querySelector('input[type="checkbox"][aria-label="old-fast"]'))
    await click(container.querySelector('input[type="checkbox"][aria-label="old-vision"]'))
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave).not.toHaveBeenCalled()
    expect(container.textContent).toContain("模型偏好仍在使用 old-fast")

    await changeInput(legacyField("旧版快速模型"), "")
    await changeInput(legacyField("旧版视觉模型"), "")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ runtime_models: ["gpt-5.4", "gpt-5.6"], fast_model: null, vision_model: null }) }))
  })

  it("validates edited legacy assignments and still protects a modern default using the old model", async () => {
    const legacyInstance = { ...instance, config: { ...instance.config, fast_model: "old-fast", runtime_models: ["gpt-5.4", "old-fast", "new-fast"] } }
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={legacyInstance} defaults={{ ...snapshot().defaults!, fast: { provider: instance.id, model: "old-fast" } }} onSave={onSave} onCancel={vi.fn()} />)
    const field = [...container.querySelectorAll("label")].find((label) => label.textContent === "旧版快速模型")!.querySelector<HTMLInputElement>("input")!
    await changeInput(field, "new-fast")
    await click(container.querySelector('input[type="checkbox"][aria-label="old-fast"]'))
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave).not.toHaveBeenCalled()
    expect(container.textContent).toContain("模型偏好仍在使用 old-fast")
  })

  it("saves an explicitly edited legacy assignment only when its new model is admitted", async () => {
    const legacyInstance = { ...instance, config: { ...instance.config, fast_model: "old-fast", runtime_models: ["gpt-5.4", "old-fast", "new-fast"] } }
    const onSave = vi.fn().mockResolvedValue(undefined)
    const container = await mount(() => <InstanceEditor instance={legacyInstance} defaults={snapshot().defaults} onSave={onSave} onCancel={vi.fn()} />)
    const field = [...container.querySelectorAll("label")].find((label) => label.textContent === "旧版快速模型")!.querySelector<HTMLInputElement>("input")!
    expect(container.textContent).not.toContain("旧版视觉模型")
    await changeInput(field, "unadmitted-fast")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave).not.toHaveBeenCalled()
    expect(container.textContent).toContain("模型偏好仍在使用 unadmitted-fast")

    await changeInput(field, "new-fast")
    await click(container.querySelector('input[type="checkbox"][aria-label="old-fast"]'))
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存") ?? null)
    expect(onSave.mock.calls[0]?.[0].config).toMatchObject({ runtime_models: ["gpt-5.4", "new-fast"], fast_model: "new-fast" })
    expect(onSave.mock.calls[0]?.[0].config).not.toHaveProperty("vision_model")
  })
})

describe("Editable provider model combobox", () => {
  it("supports keyboard selection, scrolls long lists, and consumes Escape before the dialog", async () => {
    const onOpenChange = vi.fn()
    const scrollIntoView = HTMLElement.prototype.scrollIntoView as ReturnType<typeof vi.fn>
    scrollIntoView.mockClear()
    const models = Array.from({ length: 120 }, (_, index) => ({
      reference: {
        provider: instance.id,
        model: `model-${String(index).padStart(3, "0")}`,
      },
      display_name: `Model ${index}`,
      provider_display_name: instance.label,
      capabilities: {
        supports_tools: true,
        supports_vision: false,
        supports_reasoning: true,
      },
    }))
    await mount(() =>
      <ResponsiveDialog open onOpenChange={onOpenChange}>
        <ResponsiveDialogContent>
          <ResponsiveDialogTitle>编辑提供方</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>选择或输入模型</ResponsiveDialogDescription>
          <InstanceEditor
            instance={instance}
            modelOptions={models}
            initialRuntimeModels={models.map((model) => model.reference.model)}
            onSave={vi.fn().mockResolvedValue(undefined)}
            onCancel={vi.fn()}
          />
        </ResponsiveDialogContent>
      </ResponsiveDialog>,
    )
    const modelInput = roleByName("combobox", "默认模型(可选)") as HTMLInputElement

    await settle(async () => modelInput.focus())
    await press(modelInput, "ArrowDown")
    expect(scrollIntoView).toHaveBeenCalled()
    await press(modelInput, "Enter")
    expect(modelInput.value).toBe("model-000")

    await press(modelInput, "ArrowDown")
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    expect(modelInput.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(modelInput)
    onOpenChange.mockClear()
    const escape = await press(modelInput, "Escape")
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(escape.defaultPrevented).toBe(true)
    expect(escape.target).toBe(modelInput)
    expect(document.activeElement).toBe(modelInput)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it("does not let an unrelated expanded combobox block dialog dismissal", async () => {
    const unrelated = document.createElement("input")
    unrelated.setAttribute("role", "combobox")
    unrelated.setAttribute("aria-expanded", "true")
    document.body.appendChild(unrelated)
    const onOpenChange = vi.fn()
    await mount(() =>
      <ResponsiveDialog open onOpenChange={onOpenChange}>
        <ResponsiveDialogContent>
          <ResponsiveDialogTitle>测试对话框</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>测试局部 Escape 处理</ResponsiveDialogDescription>
          <button type="button">对话框按钮</button>
        </ResponsiveDialogContent>
      </ResponsiveDialog>,
    )
    const button = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === "对话框按钮")!
    await settle(async () => button.focus())
    await press(button, "Escape")

    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })
})

describe("Provider defaults authoritative refresh", () => {
  const addWorkReview = async (container: HTMLElement) => {
    await click(container.querySelector("summary"))
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "添加任务") ?? null)
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    await changeInput(dialog.querySelector<HTMLInputElement>('input[type="search"]')!, "工单")
    expect(dialog.querySelector('button[aria-label="规划"]')).toBeNull()
    await click(dialog.querySelector('button[aria-label="工单审查"]'))
    expect(dialog.textContent).toContain("只回退到已配置的快速模型")
    const add = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "添加任务")!
    expect(add.disabled).toBe(true)
    await changeInput(dialog.querySelector<HTMLInputElement>('input[type="search"]')!, "review")
    await click(dialog.querySelector('button[aria-label="new-review · Primary OpenAI"]'))
    expect(add.disabled).toBe(false)
    await click(add)
  }

  beforeEach(() => {
    vi.spyOn(settingsService, "getProviderInstances").mockImplementation(async () => {
      const state = providerStore.getState()
      return state.providerSnapshot ?? state.providerRepairSnapshot
    })
  })

  it.each(["ordinary save", "task edit", "subagent edit", "ultra edit"])(
    "preserves conflict handling for an already-matching Chat default with %s", async scenario => {
      const canonical = snapshot("new-chat")
      const baseline = draftFromDefaults()
      const draft = draftFromDefaults(canonical)
      if (scenario === "task edit") draft.roles.fast = { ...draft.roles.chat }
      if (scenario === "subagent edit") draft.subagentModels.worker = { ...draft.roles.chat }
      if (scenario === "ultra edit") draft.chatUltra = true
      setStore({ providerSnapshot: canonical })
      vi.spyOn(apiClient, "get").mockResolvedValue({})
      vi.mocked(settingsService.getProviderInstances).mockResolvedValue(canonical)
      const post = vi.spyOn(apiClient, "post")
      const attempt = { isCurrent: () => true, beforeWrite: vi.fn(() => true) }
      await expect(saveDefaults(draft, baseline, key => key, false,
        scenario === "ordinary save" ? undefined : attempt)).rejects.toBeInstanceOf(ChatDefaultConflict)
      expect(post).not.toHaveBeenCalled()
      expect(attempt.beforeWrite).not.toHaveBeenCalled()
    },
  )

  it.each([true, false])("saves only the edited task after a Host chat switch, poll already received=%s", async (polled) => {
    const fast = { provider: instance.id, model: "gpt-5.6-luna" }
    const current = { ...snapshot(), defaults: { ...snapshot().defaults!, fast } }
    const next = { provider: "magpie-b", model: "new-chat" }
    const switched = {
      ...current, instances: [instance, { ...instance, id: next.provider, label: "Magpie B" }],
      default_provider_instance_id: next.provider, defaults: { chat: next, fast },
    }
    const edited = { ...fast, reasoning_effort: "low" as const }
    const confirmed = { ...switched, defaults: { chat: next, fast: edited } }
    setStore({ providerSnapshot: current, loadProviderInstances: vi.fn(async () => confirmed) })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    const chatModel = roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement
    await chooseSelectOption("快速推理强度", "低")
    vi.mocked(settingsService.getProviderInstances).mockResolvedValue(switched)
    if (polled) {
      await settle(() => providerStore.setState({ providerSnapshot: switched }))
      expect(chatModel.value).toBe(next.model)
      expect(roleByName("combobox", "快速推理强度", container).textContent).toBe("低")
    }
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    expect(post).toHaveBeenCalledExactlyOnceWith("/bamboo/config", { defaults: { fast: edited } })
    expect(chatModel.value).toBe(next.model)
    expect(container.querySelector(".text-emerald-500")?.textContent).toBe("已保存")
  })

  it("keeps a conflicting chat draft until the user reloads just Chat, leaving edited tasks intact", async () => {
    const fast = { provider: instance.id, model: "gpt-5.6-luna" }
    const current = { ...snapshot(), defaults: { ...snapshot().defaults!, fast } }
    const switched = { ...current, defaults: { ...snapshot("new-chat").defaults!, fast } }
    const edited = { ...fast, reasoning_effort: "low" as const }
    const confirmed = { ...switched, defaults: { ...switched.defaults, fast: edited } }
    setStore({
      providerSnapshot: current,
      loadProviderInstances: vi.fn(async (background) => {
        const value = background ? switched : confirmed
        providerStore.setState({ providerSnapshot: value })
        return value
      }),
    })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    const chatModel = roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement
    const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label) ?? null
    await changeInput(chatModel, "gpt-5.6")
    await chooseSelectOption("快速推理强度", "低")
    vi.mocked(settingsService.getProviderInstances).mockResolvedValue(switched)
    await click(button("保存偏好"))
    expect(post).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("草稿已保留")
    expect(chatModel.value).toBe("gpt-5.6")
    await click(button("仅重新加载对话默认模型"))
    expect(chatModel.value).toBe("new-chat")
    expect(roleByName("combobox", "快速推理强度", container).textContent).toBe("低")
    await click(button("保存偏好"))
    expect(post).toHaveBeenCalledExactlyOnceWith("/bamboo/config", { defaults: { fast: edited } })
  })

  it("loads inherited models when setup capability arrives after the provider snapshot", async () => {
    setStore({})
    const [supported, setSupported] = createSignal(false)
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ fast_model: "effective-fast" })
    const container = await mount(() => <DefaultsEditor verifyFirstModel={supported()} />)
    expect(get).not.toHaveBeenCalled()

    await settle(() => setSupported(true))
    expect(get).toHaveBeenCalledExactlyOnceWith("execute/defaults", { cache: "no-store" })
    expect(container.textContent).toContain("当前继承模型 · effective-fast")
  })

  it("reveals a broken task route while the default chat model is valid", async () => {
    const degraded: ProviderInstancesConfig = {
      ...snapshot(),
      defaults: { chat: { provider: instance.id, model: "new-chat" }, fast: { provider: "removed", model: "previous" } },
    }
    setStore({
      providerSnapshot: null,
      providerRepairSnapshot: degraded,
      providerRepairIssues: findProviderSnapshotRelationIssues(degraded),
      providerStatus: "degraded",
    })
    const container = await mount(() => <DefaultsEditor />)
    expect(container.querySelector("details")?.open).toBe(true)
    expect((roleByName("combobox", "快速模型", container) as HTMLInputElement).value).toBe("previous")
  })

  it.each(["instance probe", "instance read", "defaults read"])(
    "does not write or navigate after leaving a pending first-run %s", async (phase) => {
      const admitted = { ...instance, config: { ...instance.config, runtime_models: ["new-chat"] } }
      const current = { ...snapshot(), instances: [admitted], defaults: undefined }
      setStore({ providerSnapshot: current, loadProviderInstances: vi.fn().mockResolvedValue(current) })
      vi.spyOn(serviceFactory, "getSetupStatus").mockResolvedValue({
        is_complete: false, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
      })
      let release!: () => void
      const delay = new Promise<void>(resolve => { release = resolve })
      const probe = phase === "instance probe"
      const get = vi.spyOn(apiClient, "get").mockImplementation(async () => {
        if (!probe) await delay
        return {}
      })
      const post = vi.spyOn(apiClient, "post").mockImplementation(async () => {
        if (probe) await delay
        return { status: "ready" }
      })
      const onModelReady = vi.fn()
      const container = await mount(() => <SettingsProviders onModelReady={onModelReady} />)
      const defaults = phase === "defaults read"
      if (!defaults) {
        await click(container.querySelector("[data-provider-models]"))
        await settle()
      }
      const action = defaults
        ? [...container.querySelectorAll<HTMLButtonElement>(".provider-primary button")].find(button => button.textContent === "验证并使用模型")
        : container.querySelector<HTMLButtonElement>('[data-provider-action="models"]')
      expect(action?.textContent).toBe("验证并使用模型")
      expect(action?.disabled).toBe(false)
      await click(action ?? null)
      expect(container.querySelector('[role="alert"]')?.textContent).toBeUndefined()
      expect(post).toHaveBeenCalledExactlyOnceWith(`bamboo/settings/provider-instances/${instance.id}/probe`, { model: "new-chat" })
      if (!probe) expect(get).toHaveBeenCalledWith("/bamboo/config", { cache: "no-store" })
      disposers.pop()!()
      await settle(release)
      expect(createModelVerification().pending()).toBe(false)
      expect(post).toHaveBeenCalledTimes(1)
      expect(onModelReady).not.toHaveBeenCalled()
    },
  )

  it("verifies the single admitted model before saving the first chat preference", async () => {
    const model = "new-chat"
    const admitted = { ...instance, config: { ...instance.config, runtime_models: [model] } }
    const current = { ...snapshot(), instances: [admitted], defaults: undefined }
    const chat = { provider: admitted.id, model }
    const saved = { ...current, defaults: { chat } }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: saved })
      return saved
    })
    setStore({ providerSnapshot: current, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post")
      .mockResolvedValueOnce({ status: "authentication_failed" })
      .mockResolvedValueOnce({ status: "ready" })
      .mockResolvedValueOnce(undefined)
    const onModelReady = vi.fn()
    const container = await mount(() => <DefaultsEditor verifyFirstModel onModelReady={onModelReady} />)
    const verify = [...container.querySelectorAll("button")].find((button) => button.textContent === "验证并使用模型") ?? null
    expect((roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement).value).toBe(model)
    await click(verify)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("请检查 API Key 和此模型的权限")
    expect(post).toHaveBeenCalledExactlyOnceWith(`bamboo/settings/provider-instances/${admitted.id}/probe`, { model })
    expect(onModelReady).not.toHaveBeenCalled()

    await click(verify)
    expect(post).toHaveBeenNthCalledWith(3, "/bamboo/config", expect.objectContaining({
      defaults: expect.objectContaining({ chat }),
    }))
    expect(onModelReady).toHaveBeenCalledOnce()
  })

  it.each(["same", "compatibility changed", "cleared before preflight"])(
    "rechecks a lost first-run write after the watcher refreshes Chat (%s)", async outcome => {
      const model = "new-chat"
      const admitted = { ...instance, config: { ...instance.config, runtime_models: [model] } }
      const initial = { ...snapshot(), instances: [admitted], defaults: undefined }
      const saved = { ...snapshot(model), instances: [admitted] }
      const loadProviderInstances = vi.fn().mockResolvedValue(saved)
      setStore({ providerSnapshot: initial, loadProviderInstances })
      vi.spyOn(apiClient, "get").mockResolvedValue({})
      const post = vi.spyOn(apiClient, "post").mockResolvedValueOnce({ status: "ready" })
        .mockRejectedValueOnce(new Error("response lost")).mockResolvedValue({ status: "ready" })
      const onModelReady = vi.fn()
      const container = await mount(() => <DefaultsEditor verifyFirstModel onModelReady={onModelReady} />)
      const verify = () => click([...container.querySelectorAll("button")].find(button => button.textContent === "验证并使用模型") ?? null)
      await verify()
      expect(createModelVerification().pending()).toBe(true)
      const polled = outcome === "compatibility changed" ? { ...saved, default_provider_instance_id: null } : saved
      await settle(() => providerStore.setState({ providerSnapshot: polled }))
      expect(onModelReady).not.toHaveBeenCalled()
      expect(post).toHaveBeenCalledTimes(2)
      if (outcome === "cleared before preflight") vi.mocked(settingsService.getProviderInstances).mockResolvedValueOnce(initial)
      await verify()
      expect(post.mock.calls.filter(([url]) => url === "/bamboo/config")).toHaveLength(1)
      expect(createModelVerification().pending()).toBe(outcome !== "same")
      if (outcome === "same") {
        expect(post).toHaveBeenCalledTimes(3)
        expect(loadProviderInstances).toHaveBeenCalledOnce()
        expect(onModelReady).toHaveBeenCalledOnce()
      } else {
        expect(container.textContent).toContain("同一项设置已在别处修改")
        expect(onModelReady).not.toHaveBeenCalled()
      }
    },
  )

  it.each(["same", "other"])(
    "does not replay a first-run write after a newer watcher update during preflight (%s)", async outcome => {
      const model = "new-chat"
      const a = { ...instance, config: { ...instance.config, runtime_models: [model] } }
      const b = { ...a, id: "provider-b" }
      const initial = { ...snapshot(), instances: [a, b], defaults: undefined }
      setStore({ providerSnapshot: initial })
      const baseline = draftFromDefaults()
      const draft = draftFromDefaults(snapshot(model))
      const post = vi.spyOn(apiClient, "post").mockResolvedValue({})
      let release!: () => void
      const delay = new Promise<void>(resolve => { release = resolve })
      vi.spyOn(apiClient, "get").mockImplementation(async () => { await delay; return {} })
      const attempt = { isCurrent: () => true, beforeWrite: vi.fn(() => true) }
      const saving = saveDefaults(draft, baseline, key => key, false, attempt)
      await settle()
      const provider = outcome === "same" ? a.id : b.id
      providerStore.setState({ providerSnapshot: { ...initial, default_provider_instance_id: provider,
        defaults: { chat: { provider, model } } } })
      release()
      await expect(saving).rejects.toBeInstanceOf(ChatDefaultConflict)
      expect(attempt.beforeWrite).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    },
  )

  it.each(["stable", "effort", "compatibility"])(
    "checks the recovered instance again after catalog refresh (%s)", async outcome => {
      const model = "new-chat"
      const a = { ...instance, config: { ...instance.config, runtime_models: [model] } }
      const initial = { ...snapshot(), instances: [a], defaults: undefined }
      const chat = { provider: a.id, model }
      const saved = { ...initial, defaults: { chat } }
      const loadCatalog = vi.fn(async () => {
        if (outcome === "effort") providerStore.setState({ providerSnapshot: {
          ...saved, defaults: { chat: { ...chat, reasoning_effort: "low" } },
        } })
        if (outcome === "compatibility") providerStore.setState({ providerSnapshot: {
          ...saved, default_provider_instance_id: null,
        } })
      })
      setStore({ providerSnapshot: initial, loadProviderInstances: vi.fn().mockResolvedValue(initial) })
      vi.spyOn(serviceFactory, "getSetupStatus").mockResolvedValue({
        is_complete: false, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
      })
      vi.spyOn(apiClient, "get").mockResolvedValue({})
      const post = vi.spyOn(apiClient, "post").mockResolvedValueOnce({ status: "ready" })
        .mockRejectedValueOnce(new Error("response lost")).mockResolvedValue({ status: "ready" })
      const onModelReady = vi.fn()
      const container = await mount(() => <SettingsProviders onModelReady={onModelReady} />)
      await click(container.querySelector("[data-provider-models]"))
      await settle()
      const verify = () => click(container.querySelector('[data-provider-action="models"]'))
      await verify()
      expect(createModelVerification().pending()).toBe(true)
      expect(onModelReady).not.toHaveBeenCalled()
      providerStore.setState({ loadCatalog, loadProviderInstances: async () => {
        providerStore.setState({ providerSnapshot: saved })
        return saved
      } })
      vi.mocked(settingsService.getProviderInstances).mockResolvedValueOnce(saved)
      await verify()
      expect(post.mock.calls.filter(([url]) => url === "/bamboo/config")).toHaveLength(1)
      expect(loadCatalog).toHaveBeenCalledOnce()
      expect(onModelReady).toHaveBeenCalledTimes(outcome === "stable" ? 1 : 0)
      expect(createModelVerification().pending()).toBe(outcome !== "stable")
    },
  )

  it.each(["storage blocked", "response lost"])("protects the first-run write when %s", async failure => {
    const admitted = { ...instance, config: { ...instance.config, runtime_models: ["new-chat"] } }
    setStore({ providerSnapshot: { ...snapshot(), instances: [admitted], defaults: undefined } })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    let guardedAtDispatch = false
    const post = vi.spyOn(apiClient, "post").mockResolvedValueOnce({ status: "ready" })
      .mockImplementationOnce(async () => {
        guardedAtDispatch = createModelVerification().pending()
        throw new Error("response lost")
      })
    const onModelReady = vi.fn()
    const container = await mount(() => <DefaultsEditor verifyFirstModel onModelReady={onModelReady} />)
    if (failure === "storage blocked") {
      vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked") })
    }
    await click([...container.querySelectorAll("button")].find(button => button.textContent === "验证并使用模型") ?? null)
    expect(onModelReady).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(failure === "storage blocked" ? 1 : 2)
    expect(guardedAtDispatch).toBe(failure === "response lost")
    expect(createModelVerification().pending()).toBe(failure === "response lost")
    if (failure === "storage blocked") expect(container.querySelector('[role="alert"]')?.textContent).toContain("允许站点存储")
  })

  it.each(["replaced", "disabled", "removed", "loading"])(
    "does not leave setup on a matching response when the active selection is %s", async change => {
      const model = "new-chat"
      const a = { ...instance, config: { ...instance.config, runtime_models: [model] } }
      const initial = { ...snapshot(), instances: [a], defaults: undefined }
      const saved = { ...initial, defaults: { chat: { provider: a.id, model } } }
      const active = change === "replaced" ? { ...a, id: "provider-b", label: "Provider B" }
        : change === "disabled" ? { ...a, enabled: false }
        : { ...a, config: { ...a.config, runtime_models: [] } }
      const latest = { ...saved, instances: [active], default_provider_instance_id: active.id,
        defaults: { chat: { provider: active.id, model } } }
      setStore({ providerSnapshot: initial, loadProviderInstances: async () => {
        // A newer watcher owns the store even when the original read completes last.
        providerStore.setState(change === "loading"
          ? { providerStatus: "loading", providerSnapshot: null }
          : { providerSnapshot: latest })
        return change === "replaced" || change === "loading" ? saved : latest
      } })
      vi.spyOn(apiClient, "get").mockResolvedValue({})
      vi.spyOn(apiClient, "post").mockResolvedValue({ status: "ready" })
      const onModelReady = vi.fn()
      const container = await mount(() => <DefaultsEditor verifyFirstModel onModelReady={onModelReady} />)
      await click([...container.querySelectorAll("button")].find(button => button.textContent === "验证并使用模型") ?? null)
      expect(onModelReady).not.toHaveBeenCalled()
      if (change !== "loading") expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法确认默认模型")
      if (change === "replaced") expect(container.textContent).toContain("Provider B")
    },
  )

  it("keeps a concurrent default after a failed recheck and never rewrites it on retry", async () => {
    const model = "new-chat"
    const a = { ...instance, config: { ...instance.config, runtime_models: [model] } }
    const b = { ...a, id: "provider-b", label: "Provider B" }
    const initial = { ...snapshot(), instances: [a], defaults: undefined }
    const switched = {
      ...snapshot(), instances: [a, b], default_provider_instance_id: b.id,
      defaults: { chat: { provider: b.id, model } },
    }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: switched })
      return switched
    })
    setStore({ providerSnapshot: initial, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post")
      .mockResolvedValueOnce({ status: "ready" })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ status: "authentication_failed" })
      .mockResolvedValueOnce({ status: "ready" })
    const onModelReady = vi.fn()
    const container = await mount(() => <DefaultsEditor verifyFirstModel onModelReady={onModelReady} />)
    const verify = () => click([...container.querySelectorAll("button")].find(button => button.textContent === "验证并使用模型") ?? null)
    await verify()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法确认默认模型")
    expect(onModelReady).not.toHaveBeenCalled()
    await verify()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("请检查 API Key")
    expect(onModelReady).not.toHaveBeenCalled()
    await verify()
    expect(onModelReady).toHaveBeenCalledOnce()
    expect(post.mock.calls.map(([path]) => path)).toEqual([
      `bamboo/settings/provider-instances/${a.id}/probe`, "/bamboo/config",
      `bamboo/settings/provider-instances/${b.id}/probe`, `bamboo/settings/provider-instances/${b.id}/probe`,
    ])
  })

  it("preserves a saved Work review route when another purpose is edited", async () => {
    const review = { provider: instance.id, model: "new-review", reasoning_effort: "none" as const }
    const current = {
      ...snapshot(),
      defaults: {
        ...snapshot().defaults!,
        fast: { provider: instance.id, model: "gpt-5.6-luna" },
        work_review: review,
        subagent_models: { worker: { provider: instance.id, model: "gpt-5.6-sol" } },
      },
    }
    const saved = {
      ...current,
      defaults: { ...current.defaults, fast: { ...current.defaults.fast, reasoning_effort: "low" as const } },
    }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: saved, providerStatus: "ready" })
      return saved
    })
    setStore({ providerSnapshot: current, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    await chooseSelectOption("快速推理强度", "低")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()
    expect(post).toHaveBeenCalledWith("/bamboo/config", expect.objectContaining({
      defaults: { fast: saved.defaults.fast },
    }))
  })

  it("offers an optional Work review purpose with its own model and effort", async () => {
    setStore({})
    const container = await mount(() => <DefaultsEditor />)
    expect(container.querySelector('[aria-label="工单审查提供方"]')).toBeNull()
    await addWorkReview(container)
    expect(roleByName("combobox", "工单审查提供方", container)).toBeDefined()
    expect(roleByName("combobox", "工单审查模型", container)).toBeDefined()
    expect(roleByName("combobox", "工单审查推理强度", container)).toBeDefined()
    expect(container.textContent).toContain("只回退到已配置的快速模型")
  })

  it("saves and reads back an explicit Work review route without changing other purposes", async () => {
    const current = {
      ...snapshot(),
      defaults: {
        ...snapshot().defaults!,
        fast: { provider: instance.id, model: "gpt-5.6-luna", reasoning_effort: "max" as const },
        subagent_models: { worker: { provider: instance.id, model: "gpt-5.6-sol" } },
      },
    }
    const review = { provider: instance.id, model: "new-review", reasoning_effort: "none" as const }
    const saved = { ...current, defaults: { ...current.defaults, work_review: review } }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: saved, providerStatus: "ready" })
      return saved
    })
    setStore({ providerSnapshot: current, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    await addWorkReview(container)
    expect((roleByName("combobox", "工单审查模型", container) as HTMLInputElement).value).toBe("new-review")
    await chooseSelectOption("工单审查推理强度", "关闭")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()
    expect(post).toHaveBeenCalledWith("/bamboo/config", expect.objectContaining({
      defaults: { work_review: review },
    }))
    expect(loadProviderInstances).toHaveBeenCalledOnce()
    expect((roleByName("combobox", "工单审查模型", container) as HTMLInputElement).value).toBe("new-review")
    expect(roleByName("combobox", "工单审查推理强度", container).textContent).toBe("关闭")
    expect(container.querySelector(".text-emerald-500")?.textContent).toBe("已保存")
  })

  it("unsets only the Work review override after authoritative readback", async () => {
    const saved = { ...snapshot(), defaults: { ...snapshot().defaults!, fast: { provider: instance.id, model: "gpt-5.6-luna" } } }
    const current = { ...saved, defaults: { ...saved.defaults, work_review: { provider: instance.id, model: "new-review" } } }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: saved, providerStatus: "ready" })
      return saved
    })
    setStore({ providerSnapshot: current, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    await chooseSelectOption("工单审查提供方", "未设置")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()
    expect(post).toHaveBeenCalledWith("/bamboo/config", expect.objectContaining({
      defaults: { work_review: null },
    }))
    expect(container.querySelector(".text-emerald-500")?.textContent).toBe("已保存")
  })

  it("offers admitted models across enabled providers and disambiguates shared model IDs", async () => {
    const second = { ...instance, id: "second", label: "Gateway B" }
    const disabled = { ...instance, id: "disabled", enabled: false, label: "Disabled" }
    setStore({ providerSnapshot: { ...snapshot(), instances: [instance, second, disabled] } })
    const container = await mount(() => <DefaultsEditor />)
    const chat = roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement
    await settle(() => chat.focus())
    const options = () => container.querySelectorAll('[role="option"]')
    expect(options()).toHaveLength(14)
    expect(container.querySelector('[aria-label="new-chat · Disabled"]')).toBeNull()
    await changeInput(chat, "Gateway B")
    expect(options()).toHaveLength(7)
    await press(chat, "ArrowDown")
    await press(chat, "Enter")
    expect(chat.value).toBe("gpt-5.4")
    expect(roleByName("combobox", "对话(必填)提供方", container).textContent).toBe("Gateway B")
    expect(chat.getAttribute("aria-expanded")).toBe("false")
  })

  it("shows chat first, summarizes overrides and exposes only assigned task controls", async () => {
    setStore({})

    const container = await mount(() => <DefaultsEditor />)
    const primary = container.querySelector('[role="group"][aria-label="常用模型用途"]')
    const advanced = container.querySelector("details")

    expect(primary?.querySelectorAll('[role="combobox"]')).toHaveLength(3)
    expect(primary?.textContent).not.toContain("快速")
    expect(advanced?.textContent).toContain("快速")
    expect(advanced?.textContent).toContain("视觉")
    expect(advanced?.textContent).toContain("子代理")
    expect(advanced?.textContent).toContain("工单审查未设置时只回退到已配置的快速模型")
    expect(advanced?.textContent).toContain("用于标题生成、Mermaid 修复等轻量任务")
    expect(advanced?.textContent).toContain("视觉回退；未设置时依次回退到快速、对话模型")
    expect(roleByName("combobox", "对话(必填)推理强度", container)).toBeDefined()
    expect(advanced?.querySelectorAll('[role="combobox"]')).toHaveLength(0)
    expect(advanced?.querySelector("summary")?.textContent).toContain("未指定")
    await settle(() => providerStore.setState({ providerSnapshot: {
      ...snapshot(), defaults: {
        ...snapshot().defaults!,
        fast: { provider: instance.id, model: "gpt-5.6-luna" },
        vision: { provider: instance.id, model: "gpt-5.6-sol" },
        sub_agent: { provider: instance.id, model: "new-chat" },
      },
    } }))
    expect(advanced?.querySelectorAll('[role="combobox"]')).toHaveLength(9)
    expect(advanced?.querySelector("summary")?.textContent).toContain("已指定 3 项")
    expect(roleByName("combobox", "快速推理强度", container)).toBeDefined()
    expect(roleByName("combobox", "视觉推理强度", container)).toBeDefined()
    expect(roleByName("combobox", "子代理推理强度", container)).toBeDefined()
    expect(primary?.textContent).not.toContain("任务摘要")
    expect(primary?.textContent).not.toContain("记忆后台")
    expect(primary?.textContent).not.toContain("规划")
    expect(primary?.textContent).not.toContain("搜索")
    expect(primary?.textContent).not.toContain("代码审查")
    expect(advanced?.open).toBe(false)
    expect(advanced?.querySelector("summary")?.textContent).toContain("按任务选择模型")
    expect(advanced?.textContent).toContain("工单审查")
  })

  const teamSettings = async (ultra = false, confirm = true) => {
    const current: ProviderInstancesConfig = {
      ...snapshot(),
      defaults: { chat: { provider: instance.id, model: "gpt-5.4", reasoning_effort: "low" } },
      features: { chat_team_by_default: false, chat_ultra_by_default: ultra, chat_ultra_effort: "high" },
    }
    let saved = current
    setStore({ providerSnapshot: current, loadProviderInstances: vi.fn(async () => saved) })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockImplementation(async (_, body) => {
      const { defaults, features } = body as Partial<ProviderInstancesConfig>
      if (confirm) saved = { ...current, defaults: defaults ?? current.defaults, features: { ...current.features, ...features } }
    })
    const editor = await mount(() => <DefaultsEditor />)
    const team = () => roleByName("switch", "新聊天默认开启小队", editor)
    const effort = () => roleByName("combobox", "对话(必填)推理强度", editor)
    const save = () => click([...editor.querySelectorAll("button")].find(button => button.textContent === "保存偏好") ?? null)
    return { team, effort, save, post, editor }
  }

  it("saves only Team when toggled and leaves low effort alone", async () => {
    const { team, effort, save, post, editor } = await teamSettings()
    await click(effort())
    expect(editor.querySelector('[role="listbox"]')?.textContent).not.toContain("Ultra")
    await click(effort())
    await click(team())
    expect(effort().textContent).toBe("低")
    await save()
    expect(post).toHaveBeenCalledWith("/bamboo/config", { features: { chat_team_by_default: true } })
    expect(team().getAttribute("aria-checked")).toBe("true")
  })

  it("honors a legacy Ultra default until a new effort is selected", async () => {
    const { team, effort, save, post } = await teamSettings(true)
    expect(effort().textContent).toBe("高")
    expect(team().getAttribute("aria-checked")).toBe("true")
    await chooseSelectOption("对话(必填)推理强度", "关闭")
    await save()
    expect(post).toHaveBeenCalledWith("/bamboo/config", expect.objectContaining({
      defaults: { chat: { provider: instance.id, model: "gpt-5.4", reasoning_effort: "none" } },
      features: { chat_ultra_by_default: false, chat_team_by_default: true },
    }))
    expect(team().getAttribute("aria-checked")).toBe("true")
    expect(effort().textContent).toBe("关闭")
  })

  it("restores the saved ordinary preference when disabling the legacy default", async () => {
    const { team, effort, save, post, editor } = await teamSettings(true)
    expect(editor.textContent).toContain("关闭小队后恢复已保存的推理强度（低）")
    await click(team())
    expect(effort().textContent).toBe("低")
    await save()
    expect(post).toHaveBeenCalledWith("/bamboo/config", { features: { chat_ultra_by_default: false } })
  })

  it("requires a confirmed Team readback before reporting success", async () => {
    const { team, save, editor } = await teamSettings(false, false)
    await click(team())
    await save()
    expect(editor.querySelector('[role="alert"]')?.textContent).toContain("未确认新聊天的小队设置")
  })

  it("retains the Ultra selector on older servers", async () => {
    setStore({})
    const editor = await mount(() => <DefaultsEditor />)
    expect(editor.querySelector('[role="switch"]')).toBeNull()
    await chooseSelectOption("对话(必填)推理强度", "Ultra")
    expect(editor.textContent).toContain("升级 Bamboo")
  })

  it("persists a reasoning effort for each model role", async () => {
    const current: ProviderInstancesConfig = {
      ...snapshot(),
      defaults: {
        chat: { provider: instance.id, model: "gpt-5.6-sol", reasoning_effort: "high" },
        fast: { provider: instance.id, model: "gpt-5.6-luna" },
      },
    }
    const saved: ProviderInstancesConfig = {
      ...current,
      defaults: {
        ...current.defaults!,
        fast: { provider: instance.id, model: "gpt-5.6-luna", reasoning_effort: "low" },
      },
    }
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({ providerSnapshot: saved, providerStatus: "ready" })
      return saved
    })
    setStore({ providerSnapshot: current, loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)

    expect(roleByName("combobox", "对话(必填)推理强度", container).textContent).toBe("高")
    expect(roleByName("combobox", "快速推理强度", container).textContent).toBe("自动")
    await chooseSelectOption("快速推理强度", "关闭")
    expect(roleByName("combobox", "快速推理强度", container).textContent).toBe("关闭")
    await chooseSelectOption("快速推理强度", "低")
    await click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "保存偏好",
      ) ?? null,
    )
    await settle()

    expect(post).toHaveBeenCalledWith(
      "/bamboo/config",
      expect.objectContaining({
        defaults: {
          fast: {
            provider: instance.id,
            model: "gpt-5.6-luna",
            reasoning_effort: "low",
          },
        },
      }),
    )
  })

  it("keeps save feedback through the full Settings loading transition", async () => {
    vi.useFakeTimers()
    let resolveRefresh!: (value: ProviderInstancesConfig) => void
    const refresh = new Promise<ProviderInstancesConfig>((resolve) => {
      resolveRefresh = resolve
    })
    const loadProviderInstances = vi
      .fn<ProviderState["loadProviderInstances"]>()
      .mockResolvedValueOnce(snapshot())
      .mockImplementationOnce(() => {
        providerStore.setState({
          providerSnapshot: null,
          providerRepairSnapshot: null,
          providerRepairIssues: [],
          providerStatus: "loading",
        })
        return refresh.then((value) => {
          providerStore.setState({
            providerSnapshot: value,
            providerRepairSnapshot: null,
            providerRepairIssues: [],
            providerStatus: "ready",
          })
          return value
        })
      })
    setStore({ loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({
      model_limits: { default: 4096 },
    })
    vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <SettingsProviders />)
    await settle()
    const chatModel = roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement
    await changeInput(chatModel, "gpt-5.6")

    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()
    expect(loadProviderInstances).toHaveBeenCalledTimes(2)
    expect(providerStore.getState().providerStatus).toBe("loading")
    expect(container.querySelector(".text-emerald-500")).toBeNull()

    resolveRefresh(snapshot("gpt-5.6"))
    await settle()
    expect(providerStore.getState().providerStatus).toBe("ready")
    expect(container.textContent).toContain("已保存")
    expect((roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement).value).toBe("gpt-5.6")
  })

  it("does not report success until the canonical snapshot reload completes", async () => {
    vi.useFakeTimers()
    let resolveRefresh!: (value: ProviderInstancesConfig) => void
    const refresh = new Promise<ProviderInstancesConfig>((resolve) => {
      resolveRefresh = resolve
    })
    const loadProviderInstances = vi.fn(() => refresh)
    setStore({ loadProviderInstances })
    vi.spyOn(apiClient, "get").mockResolvedValue({
      model_limits: { default: 4096 },
    })
    vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)
    const chatModel = roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement
    expect(chatModel.value).toBe("gpt-5.4")
    await changeInput(chatModel, "gpt-5.6")

    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()
    expect(loadProviderInstances).toHaveBeenCalledTimes(1)
    expect(container.querySelector(".text-emerald-500")).toBeNull()

    resolveRefresh(snapshot("gpt-5.6"))
    await settle()
    expect(container.textContent).toContain("已保存")
    expect(chatModel.value).toBe("gpt-5.6")
  })

  it("repairs unknown role and subagent references only through explicit replacements", async () => {
    const degraded: ProviderInstancesConfig = {
      ...snapshot(),
      default_provider_instance_id: instance.id,
      defaults: {
        chat: { provider: "deleted-chat", model: "old-chat" },
        planning: { provider: "deleted-planning", model: "old-planning" },
        subagent_models: {
          reviewer: { provider: "deleted-reviewer", model: "old-review" },
        },
      },
    }
    const repaired: ProviderInstancesConfig = {
      ...degraded,
      defaults: {
        chat: { provider: instance.id, model: "new-chat" },
        planning: { provider: instance.id, model: "new-planning" },
        subagent_models: {
          reviewer: { provider: instance.id, model: "new-review" },
        },
      },
    }
    setStore({
      providerSnapshot: null,
      providerRepairSnapshot: degraded,
      providerRepairIssues: findProviderSnapshotRelationIssues(degraded),
      providerStatus: "degraded",
      loadProviderInstances: vi.fn().mockResolvedValue(repaired),
    })
    vi.spyOn(apiClient, "get").mockResolvedValue({
      model_limits: { default: 4096 },
    })
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)

    await chooseSelectOption("对话(必填)提供方", "Primary OpenAI")
    await changeInput(roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement, "new-chat")
    await chooseSelectOption("规划提供方", "Primary OpenAI")
    await changeInput(roleByName("combobox", "规划模型", container) as HTMLInputElement, "new-planning")
    await chooseSelectOption("子代理 reviewer 提供方", "Primary OpenAI")
    await changeInput(roleByName("combobox", "子代理 reviewer 模型", container) as HTMLInputElement, "new-review")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()

    expect(post).toHaveBeenCalledWith(
      "/bamboo/config",
      expect.objectContaining({
        default_provider_instance: instance.id,
        defaults: expect.objectContaining({
          chat: { provider: instance.id, model: "new-chat" },
          planning: { provider: instance.id, model: "new-planning" },
          subagent_models: {
            reviewer: { provider: instance.id, model: "new-review" },
          },
        }),
      }),
    )
    expect(container.querySelector(".text-emerald-500")?.textContent).toBe("已保存")
  })

  it("repairs hidden compatibility routing from an unchanged Chat preference", async () => {
    const staleRoute: ProviderInstancesConfig = {
      ...snapshot(),
      default_provider_instance_id: "deleted-route",
    }
    const repaired = snapshot()
    const loadProviderInstances = vi.fn(async () => {
      providerStore.setState({
        providerSnapshot: repaired,
        providerRepairSnapshot: null,
        providerRepairIssues: [],
        providerStatus: "ready",
      })
      return repaired
    })
    setStore({
      providerSnapshot: null,
      providerRepairSnapshot: staleRoute,
      providerRepairIssues: findProviderSnapshotRelationIssues(staleRoute),
      providerStatus: "degraded",
      loadProviderInstances,
    })
    vi.spyOn(apiClient, "get").mockResolvedValue({
      model_limits: { default: 4096 },
    })
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)

    expect(container.textContent).toContain("当前提供方路由尚未与「对话」模型偏好同步")
    const saveButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "保存偏好",
    )
    expect(saveButton?.disabled).toBe(false)
    await click(saveButton ?? null)
    await settle()

    expect(post).toHaveBeenCalledWith("/bamboo/config", {
      defaults: expect.objectContaining({
        chat: { provider: instance.id, model: "gpt-5.4" },
      }),
      default_provider_instance: instance.id,
      model_limits: { default: 4096 },
    })
    expect(loadProviderInstances).toHaveBeenCalledOnce()
    expect(container.querySelector(".text-emerald-500")?.textContent).toBe("已保存")
    expect(container.textContent).not.toContain("当前提供方路由尚未与「对话」模型偏好同步")
  })

  it("keeps disabled instances visible but refuses to save them as model preferences", async () => {
    const disabledInstance: ProviderInstance = {
      ...instance,
      id: "openai-disabled",
      label: "Disabled OpenAI",
      enabled: false,
    }
    const invalidPreference: ProviderInstancesConfig = {
      ...snapshot(),
      instances: [instance, disabledInstance],
      defaults: {
        chat: { provider: disabledInstance.id, model: "disabled-model" },
      },
    }
    setStore({ providerSnapshot: invalidPreference })
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({})
    const post = vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)

    await press(roleByName("combobox", "对话(必填)提供方", container), "ArrowDown")
    const disabledOption = [...document.querySelectorAll('[role="option"]')].find(
      (candidate) => candidate.textContent === "Disabled OpenAI（已停用）",
    )
    expect(disabledOption).toBeDefined()
    expect(disabledOption?.getAttribute("aria-disabled")).toBe("true")
    await press(roleByName("combobox", "对话(必填)提供方", container), "Escape")

    const saveButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "保存偏好",
    )
    expect(saveButton?.disabled).toBe(false)
    await click(saveButton ?? null)

    expect(container.textContent).toContain(
      "「对话(必填)」引用的提供方已停用，请先启用该实例或选择其他已启用实例",
    )
    expect(get).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it("reports partial defaults save while another relation issue remains", async () => {
    const degraded: ProviderInstancesConfig = {
      ...snapshot(),
      default_provider_instance_id: "deleted-default",
      defaults: { chat: { provider: "deleted-chat", model: "old-chat" } },
    }
    const chatRepaired: ProviderInstancesConfig = {
      ...degraded,
      defaults: { chat: { provider: instance.id, model: "new-chat" } },
    }
    setStore({
      providerSnapshot: null,
      providerRepairSnapshot: degraded,
      providerRepairIssues: findProviderSnapshotRelationIssues(degraded),
      providerStatus: "degraded",
      loadProviderInstances: vi.fn().mockResolvedValue(chatRepaired),
    })
    vi.spyOn(apiClient, "get").mockResolvedValue({})
    vi.spyOn(apiClient, "post").mockResolvedValue(undefined)
    const container = await mount(() => <DefaultsEditor />)

    await chooseSelectOption("对话(必填)提供方", "Primary OpenAI")
    await changeInput(roleByName("combobox", "对话(必填)模型", container) as HTMLInputElement, "new-chat")
    await click([...container.querySelectorAll("button")].find((button) => button.textContent === "保存偏好") ?? null)
    await settle()

    expect(container.textContent).toContain("偏好已保存，但仍有 1 处失效引用")
    expect(container.querySelector(".text-emerald-500")).toBeNull()
  })
})
