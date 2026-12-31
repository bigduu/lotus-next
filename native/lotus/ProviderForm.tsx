import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { vendorPresets } from "../../src/lib/providerPresetData"
import { text } from "./preferences"
import { openAiProtocol, openAiProtocols, protocolLabel } from "../../src/lib/providerProtocol"
import { cleanup, computed, Scroll, signal, Text, View, windowSize } from "nsh"
import { providerLabels as l } from "./ProviderLabels"
import { nativeText } from "./locales/native"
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
export function ProviderForm(props: Props) {
  const none = { value: "", label: l.none() }
  const modelChoices = (ids: string[]) => ids.map((value) => ({ label: value, value }))
  const authChoices = [
    { value: "keep", label: l.keepKey() },
    { value: "replace", label: l.replaceKey() },
    { value: "clear", label: l.removeKey() },
  ]
  const effortChoices = [
    { value: "", label: l.auto() },
    ...ORDINARY_EFFORTS.filter((v) => v !== "auto").map((value) => ({ value, label: text(effortLabels[value]) })),
  ]
  const legacy = [
    { field: "fast", label: l.fast() },
    { field: "vision", label: l.vision() },
  ] as const
  const item = props.item
  const presets = vendorPresets(text).filter((p) => !item || item.type === p.provider_type)
  const presetId = signal("")
  const preset = () => presets.find((p) => p.id === presetId())
  const initial = blankProvider(item)
  const draft = signal(initial)
  const confirmedProtocol = () => props.protocolSupported && draft().protocol !== null
  const automatic = () => draft().protocol === "legacy"
  const responsesLabel = () => l.rules()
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
    if (auth() === "replace" && item?.configured && !draft().key.trim()) return l.enterKey()
    try {
      providerEdit(props.state, item, draft(), operation, props.protocolSupported)
      return ""
    } catch (error) {
      return error instanceof SettingError ? error.message : l.checkProvider()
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
        if (live) info.set(l.verified())
      } else {
        const models = await discover(props.base, item)
        if (live) {
          discovered.set(models)
          info.set(models.length ? l.found(models.length) : l.noResults())
        }
      }
    } catch (error) {
      if (live) {
        info.set(error instanceof SettingError ? error.message : l.failed())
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
      draft().clear ? l.removeKeyImpact() : draft().key ? l.saveKey() : "",
      item && item.enabled !== draft().enabled ? (draft().enabled ? l.enableInstance() : l.disableInstance()) : "",
      draft().overrideMode === "clear"
        ? l.clearOverrides()
        : draft().overrideMode === "replace"
          ? l.replaceOverrides()
          : "",
      draft().target !== initial.target ? l.changeTarget() : "",
      l.nextAddress(draft().endpoint || l.defaultAddress()),
    ]
      .filter(Boolean)
      .join("\n")
  return (
    <Modal
      guardDismiss
      title={confirm() ? l.confirmConnection() : item ? l.edit() : nativeText("addProvider")}
      width={560}
      action={confirm() ? l.confirmSave() : sensitive() ? l.next() : item ? l.save() : l.add()}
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
                <Text class="text-xs text-muted-foreground">{l.preset()}</Text>
                <SelectField
                  id="instance-preset"
                  label={l.preset()}
                  options={[{ value: "", label: l.custom() }, ...presets.map((p) => ({ value: p.id, label: p.label }))]}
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
                <Text class="text-xs text-muted-foreground">{l.type()}</Text>
                <SelectField
                  id="instance-type"
                  label={l.type()}
                  options={kinds}
                  disabled={busy()}
                  value={draft().type}
                  onChange={(type) => {
                    presetId.set("")
                    edit({ type, endpoint: "", key: "", protocol: "legacy", responses: "" })
                  }}
                />
              </If>
              <Text class="text-xs text-muted-foreground">{l.name()}</Text>
              <TextField
                testID="instance-label"
                accessibilityLabel={l.name()}
                placeholder={nativeText("providerName")}
                value={draft().label}
                disabled={busy()}
                onChange={(e) => edit({ label: e.value })}
              />
              <Text class="text-xs text-muted-foreground">{l.address()}</Text>
              <TextField
                testID="instance-endpoint"
                accessibilityLabel={l.address()}
                placeholder={item?.hiddenOrigin ? l.hidden() : l.blank()}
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
                <Text class="text-xs text-muted-foreground">{l.target()}</Text>
                <SelectField
                  id="instance-target"
                  label={l.target()}
                  options={[none, ...kinds]}
                  value={draft().target}
                  disabled={busy()}
                  onChange={(target) => edit({ target })}
                />
              </If>
              <Text class="text-xs text-muted-foreground">{l.status()}</Text>
              <SelectField
                id="instance-state"
                label={l.status()}
                options={[
                  { value: "on", label: l.enabled() },
                  { value: "off", label: l.disabled() },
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
                  label={l.keyAction()}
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
                  placeholder={l.newKey()}
                  value={draft().key}
                  readonly={busy()}
                  onChange={(e) => edit({ key: e.value })}
                />
              </If>
              <View class="mt-2 flex-row items-center gap-2 border-t border-border pt-3">
                <Text class="flex-1 text-sm font-medium text-foreground">{l.models()}</Text>
                <If when={item?.enabled}>
                  <Button
                    id="instance-discover"
                    label={loading() ? l.checking() : l.discover()}
                    compact
                    disabled={busy() || !savedConnection()}
                    onPress={() => void check()}
                  />
                </If>
              </View>
              <Text class="text-xs text-muted-foreground">{item ? l.discoveryHint() : l.saveHint()}</Text>
              <If when={!!info()}>
                <Text class={failed() ? "text-sm text-destructive" : "text-sm text-foreground"}>{info()}</Text>
              </If>
              <SelectField
                id="instance-admit"
                label={l.addModel()}
                options={opts()}
                editable
                disabled={busy()}
                value=""
                placeholder={l.modelId()}
                onChange={add}
              />
              <Each of={draft().models} key={(id) => id}>
                {(id, i) => (
                  <View class="flex-row items-center gap-2">
                    <Text class="flex-1 truncate text-sm text-foreground">{id()}</Text>
                    <SelectField
                      id={"instance-vision-" + i()}
                      label={l.visionLabel(id())}
                      width={116}
                      compact
                      value={String(draft().supports[id()] ?? "unknown")}
                      disabled={busy()}
                      options={[
                        { value: "unknown", label: l.visionUnknown() },
                        { value: "true", label: l.visionYes() },
                        { value: "false", label: l.visionNo() },
                      ]}
                      onChange={(v) =>
                        edit({ supports: { ...draft().supports, [id()]: v === "unknown" ? null : v === "true" } })
                      }
                    />
                    <If when={item?.models.includes(id()) && savedConnection()}>
                      <Button
                        compact
                        id={"instance-verify-" + i()}
                        label={l.verify()}
                        disabled={busy()}
                        onPress={() => void check(id())}
                      />
                    </If>
                    <Button
                      compact
                      id={"instance-remove-" + i()}
                      label={l.remove()}
                      disabled={busy()}
                      onPress={() => edit({ models: draft().models.filter((m) => m !== id()) })}
                    />
                  </View>
                )}
              </Each>
              <Text class="text-xs text-muted-foreground">{l.defaultModel()}</Text>
              <SelectField
                id="instance-default"
                label={l.defaultModel()}
                searchable
                options={choices()}
                value={draft().model}
                disabled={busy()}
                onChange={(model) => edit({ model })}
              />
              <Button
                id="instance-advanced"
                compact
                label={advanced() ? l.collapse() : l.advanced()}
                onPress={() => advanced.set(!advanced())}
              />
              <If when={advanced()}>
                <Text class="text-xs text-muted-foreground">{l.effort()}</Text>
                <SelectField
                  id="instance-effort"
                  label={l.effort()}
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
                  <Text class="text-xs text-muted-foreground">{l.lite()}</Text>
                  <SelectField
                    id="instance-litellm"
                    label="LiteLLM"
                    disabled={busy()}
                    options={[
                      { value: "on", label: l.on() },
                      { value: "off", label: l.off() },
                    ]}
                    value={draft().liteLLM ? "on" : "off"}
                    onChange={(v) => edit({ liteLLM: v === "on" })}
                  />
                  <Text class="text-xs text-muted-foreground">{l.liteHint()}</Text>
                </If>
                <Text class="text-xs text-muted-foreground">{l.overrides()}</Text>
                <SelectField
                  id="instance-overrides"
                  label={l.overrides()}
                  disabled={busy()}
                  value={draft().overrideMode}
                  options={[
                    { value: "keep", label: item?.overridesConfigured ? l.keepOverrides() : l.unset() },
                    ...(item?.hiddenOrigin ? [] : [{ value: "replace", label: l.setJSON() }]),
                    ...(item?.overridesConfigured ? [{ value: "clear", label: l.clear() }] : []),
                  ]}
                  onChange={(overrideMode) => edit({ overrideMode, overrides: "" })}
                />
                <If when={draft().overrideMode === "replace"}>
                  <TextField
                    testID="instance-overrides-json"
                    verbatim
                    masked
                    accessibilityLabel={l.newOverrides()}
                    value={draft().overrides}
                    readonly={busy()}
                    placeholder='{"common":{…}}'
                    onChange={(e) => edit({ overrides: e.value })}
                  />
                  <Text class="text-xs text-muted-foreground">{l.replaceHint()}</Text>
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
