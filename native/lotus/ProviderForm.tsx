import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { vendorPresets } from "../../src/lib/providerPresetData"
import { text } from "./preferences"
import { openAiProtocol, openAiProtocols, protocolLabel } from "../../src/lib/providerProtocol"
import { cleanup, computed, Scroll, signal, Text, View, windowSize } from "nsh"
import { uiZhCn as zh } from "../../src/shared/i18n/resources/ui-zh-CN"
import { effortLabels, ORDINARY_EFFORTS } from "./modelEffort"
import { SettingError, type Instance, type Snapshot } from "./ProviderAPI"
import {
  blankProvider,
  discover,
  kinds,
  providerEdit,
  saveProvider,
  verifyModel,
  type ProviderDraft,
} from "./ProviderOperations"

type Props = {
  base: string
  state: Snapshot
  protocolSupported: boolean
  item?: Instance
  disabled: boolean
  error: string
  onDirty: (dirty: boolean) => void
  cancel: () => void
  apply: (
    save: (base: string, active: () => boolean) => Promise<Snapshot>,
    done: (success: boolean) => void,
  ) => Promise<void>
}
const none = { value: "", label: "未指定" }
const modelChoices = (ids: string[]) => ids.map((value) => ({ label: value, value }))
const authChoices = [
  { value: "keep", label: "保留当前密钥" },
  { value: "replace", label: "更换 API Key" },
  { value: "clear", label: "移除密钥" },
]
const effortChoices = [
  { value: "", label: "自动" },
  ...ORDINARY_EFFORTS.filter((v) => v !== "auto").map((value) => ({ value, label: zh[effortLabels[value]] })),
]
const legacy = [
  { field: "fast", label: "快速模型" },
  { field: "vision", label: "视觉模型" },
] as const
export function ProviderForm(props: Props) {
  const item = props.item
  const presets = vendorPresets(text).filter((p) => !item || item.type === p.provider_type)
  const presetId = signal("")
  const preset = () => presets.find((p) => p.id === presetId())
  const initial = blankProvider(item)
  const draft = signal(initial)
  const confirmedProtocol = () => props.protocolSupported && draft().protocol !== null
  const automatic = () => draft().protocol === "legacy"
  const responsesLabel = () => text("responses_only_models_optional_separate_with_spaces_com_ff7e394c")
  const auth = signal(item?.configured ? "keep" : "replace")
  const confirm = signal(false),
    submitted = signal(false),
    loading = signal(false)
  const discovered = signal<string[]>([]),
    info = signal(""),
    failed = signal(false)
  const operation = crypto.randomUUID()
  let live = true
  cleanup(() => {
    live = false
    draft.set(initial)
  })
  const busy = () => props.disabled || loading()
  const advanced = signal(false)
  function close() {
    if (props.disabled) return
    if (confirm()) {
      confirm.set(false)
      return
    }
    props.onDirty(false)
    props.cancel()
  }
  function edit(patch: Partial<ProviderDraft>) {
    if (busy()) return
    draft.set({ ...draft(), ...patch })
    submitted.set(false)
    props.onDirty(JSON.stringify(draft()) !== JSON.stringify(initial))
  }
  function applyPreset(id: string) {
    if (busy()) return
    const old = preset()
    presetId.set(id)
    const next = preset()
    if (!next) return
    const clear = draft().endpoint !== next.base_url
    if (clear) {
      discovered.set([])
      info.set("")
    }
    edit({
      label: !item && (!draft().label || draft().label === old?.label) ? next.label : draft().label,
      type: next.provider_type,
      endpoint: next.base_url,
      key: clear ? "" : draft().key,
      responses: next.provider_type === "openai" ? draft().responses : "",
      protocol: next.provider_type === "openai" ? draft().protocol : "legacy",
    })
  }
  const sensitive = () =>
    !!(
      draft().key ||
      draft().clear ||
      draft().endpoint !== initial.endpoint ||
      (item && item.enabled !== draft().enabled) ||
      draft().overrideMode !== "keep" ||
      draft().target !== initial.target
    )
  const validation = computed(() => {
    if (auth() === "replace" && item?.configured && !draft().key.trim()) return "请输入新的 API Key。"
    try {
      providerEdit(props.state, item, draft(), operation, props.protocolSupported)
      return ""
    } catch (error) {
      return error instanceof SettingError ? error.message : "请检查提供方设置。"
    }
  })
  const save = () => {
    if (busy() || validation()) return
    if (!confirm() && sensitive()) {
      confirm.set(true)
      return
    }
    confirm.set(false)
    submitted.set(true)
    const current = draft()
    void props.apply(
      (base, active) => saveProvider(base, props.state, item, current, operation, active, props.protocolSupported),
      (ok) => {
        if (!live) return
        if (ok) props.cancel()
        else props.onDirty(true)
      },
    )
  }
  const choices = () => [none, ...modelChoices(draft().models)]
  const opts = () =>
    modelChoices(
      [...new Set([...discovered(), ...(preset()?.suggested_models ?? [])])].filter(
        (id) => !draft().models.includes(id),
      ),
    )
  const add = (id: string) => {
    const next = id.trim()
    if (next && !draft().models.includes(next)) edit({ models: [...draft().models, next] })
  }
  async function check(model?: string) {
    if (!item || busy()) return
    loading.set(true)
    info.set("")
    failed.set(false)
    try {
      if (model) {
        await verifyModel(props.base, item, model)
        if (live) info.set("模型验证通过")
      } else {
        const models = await discover(props.base, item)
        if (live) {
          discovered.set(models)
          info.set(
            models.length
              ? "发现 " + models.length + " 个候选模型，请在下方选择要启用的模型。"
              : "未发现候选模型，可手动输入模型 ID。",
          )
        }
      }
    } catch (error) {
      if (live) {
        info.set(error instanceof SettingError ? error.message : "未能完成检查，请核对已保存的配置。")
        failed.set(true)
      }
    } finally {
      if (live) loading.set(false)
    }
  }
  const savedConnection = () =>
    item?.enabled &&
    draft().endpoint === initial.endpoint &&
    draft().protocol === initial.protocol &&
    draft().responses === initial.responses &&
    draft().target === initial.target &&
    draft().overrideMode === "keep" &&
    auth() !== "clear" &&
    !draft().key
  const impact = () =>
    [
      draft().clear ? "移除已保存的 API Key，此操作无法撤销。" : draft().key ? "保存新 API Key。" : "",
      item && item.enabled !== draft().enabled ? (draft().enabled ? "启用实例。" : "停用实例。") : "",
      draft().overrideMode === "clear"
        ? "清除已保存的请求覆盖配置。"
        : draft().overrideMode === "replace"
          ? "替换请求覆盖配置，后续请求将采用新的请求头和参数。"
          : "",
      draft().target !== initial.target ? "更改上游提供方。" : "",
      "后续模型请求将使用 " + (draft().endpoint || "提供方默认地址") + "。",
    ]
      .filter(Boolean)
      .join("\n")
  return (
    <Modal
      title={confirm() ? "确认连接设置" : item ? "编辑提供方" : "添加提供方"}
      width={560}
      action={confirm() ? "确认保存" : sensitive() ? "下一步" : item ? "保存" : "添加"}
      danger={confirm() && (draft().clear || draft().overrideMode === "clear")}
      disabled={busy() || !!validation() || (!!item && JSON.stringify(draft()) === JSON.stringify(initial))}
      confirm={save}
      cancel={close}
    >
      <If
        when={confirm()}
        else={
          <Scroll class="shrink" style={{ maxHeight: Math.max(80, windowSize().height - 215) }}>
            <View class="gap-2.5 px-1">
              <If when={!!presets.length && !item?.hiddenOrigin}>
                <Text class="text-xs text-muted-foreground">提供方预设</Text>
                <SelectField
                  id="instance-preset"
                  label="提供方预设"
                  options={[{ value: "", label: "自定义" }, ...presets.map((p) => ({ value: p.id, label: p.label }))]}
                  searchable
                  disabled={busy()}
                  value={presetId()}
                  onChange={applyPreset}
                />
                <If when={!!preset()?.note}>
                  <Text class="text-xs text-muted-foreground">{preset()?.note}</Text>
                </If>
              </If>
              <If when={!item}>
                <Text class="text-xs text-muted-foreground">服务类型</Text>
                <SelectField
                  id="instance-type"
                  label="服务类型"
                  options={kinds}
                  disabled={busy()}
                  value={draft().type}
                  onChange={(type) => {
                    presetId.set("")
                    edit({ type, endpoint: "", key: "", protocol: "legacy", responses: "" })
                  }}
                />
              </If>
              <Text class="text-xs text-muted-foreground">名称</Text>
              <TextField
                testID="instance-label"
                accessibilityLabel="名称"
                placeholder="提供方名称"
                value={draft().label}
                disabled={busy()}
                onChange={(e) => edit({ label: e.value })}
              />
              <Text class="text-xs text-muted-foreground">服务地址</Text>
              <TextField
                testID="instance-endpoint"
                accessibilityLabel="服务地址"
                placeholder={item?.hiddenOrigin ? "当前地址已隐藏" : "留空使用提供方默认地址"}
                value={draft().endpoint}
                disabled={busy() || item?.hiddenOrigin}
                onChange={(e) => {
                  presetId.set("")
                  discovered.set([])
                  info.set("")
                  edit({ endpoint: e.value })
                }}
              />
              <If when={draft().type === "openai"}>
                <If when={confirmedProtocol()}>
                  <Text class="text-xs text-muted-foreground">{text("provider_protocol")}</Text>
                  <SelectField
                    id="instance-protocol"
                    label={text("provider_protocol")}
                    value={draft().protocol ?? ""}
                    options={openAiProtocols.map((value) => ({ value, label: protocolLabel(value, text) }))}
                    disabled={busy()}
                    onChange={(value) => {
                      const protocol = openAiProtocol(value)
                      if (confirmedProtocol() && protocol) {
                        info.set("")
                        edit({ protocol })
                      }
                    }}
                  />
                  <If when={automatic() && initial.protocol !== "legacy"}>
                    <Text class="text-xs text-muted-foreground">{text("provider_protocol_reactivate")}</Text>
                  </If>
                </If>
                <If when={!automatic() && !confirmedProtocol()}>
                  <Text class="text-xs text-muted-foreground">{text("provider_protocol_unconfirmed")}</Text>
                </If>
                <If when={automatic() || !!draft().responses}>
                  <Text class="text-xs text-muted-foreground">{responsesLabel()}</Text>
                  <If when={!automatic() && confirmedProtocol()}>
                    <Text class="text-xs text-muted-foreground">{text("provider_protocol_inactive")}</Text>
                  </If>
                  <TextField
                    testID="instance-responses"
                    variant="textarea"
                    accessibilityLabel={responsesLabel()}
                    class="h-14 p-2 text-xs"
                    placeholder={"gpt-5.3-codex\ngpt-5*"}
                    value={draft().responses}
                    readonly={!automatic() || busy()}
                    onChange={(e) => {
                      if (automatic()) {
                        info.set("")
                        edit({ responses: e.value })
                      }
                    }}
                  />
                </If>
              </If>
              <If when={draft().type === "bodhi"}>
                <Text class="text-xs text-muted-foreground">上游提供方</Text>
                <SelectField
                  id="instance-target"
                  label="上游提供方"
                  options={[none, ...kinds]}
                  value={draft().target}
                  disabled={busy()}
                  onChange={(target) => edit({ target })}
                />
              </If>
              <Text class="text-xs text-muted-foreground">状态</Text>
              <SelectField
                id="instance-state"
                label="状态"
                options={[
                  { value: "on", label: "启用" },
                  { value: "off", label: "停用" },
                ]}
                value={draft().enabled ? "on" : "off"}
                disabled={busy()}
                onChange={(v) => {
                  if (v === "on" && auth() === "clear") auth.set("keep")
                  edit({ enabled: v === "on", clear: false })
                }}
              />
              <Text class="text-xs text-muted-foreground">API Key</Text>
              <If when={item?.configured}>
                <SelectField
                  id="instance-auth"
                  label="密钥操作"
                  options={authChoices.map((opt) => ({ ...opt, disabled: opt.value === "clear" && draft().enabled }))}
                  value={auth()}
                  disabled={busy()}
                  onChange={(v) => {
                    auth.set(v)
                    edit({ clear: v === "clear", key: "" })
                  }}
                />
              </If>
              <If when={auth() === "replace"}>
                <TextField
                  testID="instance-key"
                  accessibilityLabel="API Key"
                  masked
                  placeholder="输入新的 API Key"
                  value={draft().key}
                  readonly={busy()}
                  onChange={(e) => edit({ key: e.value })}
                />
              </If>
              <View class="mt-2 flex-row items-center gap-2 border-t border-border pt-3">
                <Text class="flex-1 text-sm font-medium text-foreground">可用模型</Text>
                <If when={item?.enabled}>
                  <Button
                    id="instance-discover"
                    label={loading() ? "检查中…" : "发现模型"}
                    compact
                    disabled={busy() || !savedConnection()}
                    onPress={() => void check()}
                  />
                </If>
              </View>
              <Text class="text-xs text-muted-foreground">
                {item
                  ? "仅向已保存的地址发现模型。验证会发送一次测试请求，可能产生费用。"
                  : "可以先保存连接，再从已保存的地址发现模型。"}
              </Text>
              <If when={!!info()}>
                <Text class={failed() ? "text-sm text-destructive" : "text-sm text-foreground"}>{info()}</Text>
              </If>
              <SelectField
                id="instance-admit"
                label="添加可用模型"
                options={opts()}
                editable
                disabled={busy()}
                value=""
                placeholder="选择或输入模型 ID"
                onChange={add}
              />
              <Each of={draft().models} key={(id) => id}>
                {(id, i) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="flex-1 truncate text-sm text-foreground">{id()}</Text>
                    <SelectField
                      id={"instance-vision-" + i()}
                      label={id() + " 视觉能力"}
                      width={116}
                      compact
                      value={String(draft().supports[id()] ?? "unknown")}
                      disabled={busy()}
                      options={[
                        { value: "unknown", label: "视觉未确认" },
                        { value: "true", label: "支持视觉" },
                        { value: "false", label: "不支持视觉" },
                      ]}
                      onChange={(v) =>
                        edit({ supports: { ...draft().supports, [id()]: v === "unknown" ? null : v === "true" } })
                      }
                    />
                    <If when={item?.models.includes(id()) && savedConnection()}>
                      <Button
                        compact
                        id={"instance-verify-" + i()}
                        label="验证"
                        disabled={busy()}
                        onPress={() => void check(id())}
                      />
                    </If>
                    <Button
                      compact
                      id={"instance-remove-" + i()}
                      label="移除"
                      disabled={busy()}
                      onPress={() => edit({ models: draft().models.filter((m) => m !== id()) })}
                    />
                  </View>
                )}
              </Each>
              <Text class="text-xs text-muted-foreground">默认模型</Text>
              <SelectField
                id="instance-default"
                label="默认模型"
                searchable
                options={choices()}
                value={draft().model}
                disabled={busy()}
                onChange={(model) => edit({ model })}
              />
              <Button
                id="instance-advanced"
                compact
                label={advanced() ? "收起高级选项" : "高级选项"}
                onPress={() => advanced.set(!advanced())}
              />
              <If when={advanced()}>
                <Text class="text-xs text-muted-foreground">推理强度</Text>
                <SelectField
                  id="instance-effort"
                  label="推理强度"
                  options={effortChoices}
                  value={draft().effort}
                  disabled={busy()}
                  onChange={(effort) => edit({ effort })}
                />
                <Each of={legacy.filter((l) => initial[l.field])} key={(l) => l.field}>
                  {(f) => (
                    <View class="gap-2">
                      <Text class="text-xs text-muted-foreground">{f().label}</Text>
                      <SelectField
                        id={"instance-" + f().field}
                        label={f().label}
                        options={choices()}
                        value={draft()[f().field]}
                        disabled={busy()}
                        onChange={(model) => edit({ [f().field]: model })}
                      />
                    </View>
                  )}
                </Each>
                <If when={item?.liteLLM !== undefined}>
                  <Text class="text-xs text-muted-foreground">{text("provider_experiments_litellm")}</Text>
                  <SelectField
                    id="instance-litellm"
                    label="LiteLLM"
                    disabled={busy()}
                    options={[
                      { value: "on", label: "开启" },
                      { value: "off", label: "关闭" },
                    ]}
                    value={draft().liteLLM ? "on" : "off"}
                    onChange={(v) => edit({ liteLLM: v === "on" })}
                  />
                  <Text class="text-xs text-muted-foreground">{text("provider_experiments_litellm_hint")}</Text>
                </If>
                <Text class="text-xs text-muted-foreground">请求覆盖配置</Text>
                <SelectField
                  id="instance-overrides"
                  label="请求覆盖配置"
                  disabled={busy()}
                  value={draft().overrideMode}
                  options={[
                    { value: "keep", label: item?.overridesConfigured ? "保留当前配置" : "不设置" },
                    ...(item?.hiddenOrigin ? [] : [{ value: "replace", label: "设置 JSON" }]),
                    ...(item?.overridesConfigured ? [{ value: "clear", label: "清除" }] : []),
                  ]}
                  onChange={(overrideMode) => edit({ overrideMode, overrides: "" })}
                />
                <If when={draft().overrideMode === "replace"}>
                  <TextField
                    testID="instance-overrides-json"
                    verbatim
                    masked
                    accessibilityLabel="新的请求覆盖配置"
                    value={draft().overrides}
                    readonly={busy()}
                    placeholder='{"common":{…}}'
                    onChange={(e) => edit({ overrides: e.value })}
                  />
                  <Text class="text-xs text-muted-foreground">将整体替换现有配置。凭据请使用环境变量引用。</Text>
                </If>
              </If>
            </View>
          </Scroll>
        }
      >
        <Text class="text-sm leading-5 text-foreground">{impact()}</Text>
      </If>
      <If when={!!validation() || (submitted() && !!props.error)}>
        <Text class="text-xs text-destructive">{validation() || props.error}</Text>
      </If>
    </Modal>
  )
}
