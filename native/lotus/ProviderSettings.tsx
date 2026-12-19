import { ProviderMagpie } from "./ProviderMagpie"
import { localMagpieOrigin } from "../../src/services/config/magpieProtocol"
import { ProviderForm } from "./ProviderForm"
import { removeProvider } from "./ProviderOperations"
import { Icon, IconButton } from "./Icons"
import { settingsCard, settingsField } from "./settingsStyle"
import { cleanup, effect, signal, Text, View, type JSX } from "nsh"
import { Input, Switch } from "nsh/base"
import { uiZhCn as zh } from "../../src/shared/i18n/resources/ui-zh-CN"
import { Button, Modal, hint } from "./ui"
import { SelectField } from "./SelectField"
import { effortLabels, ORDINARY_EFFORTS, type OrdinaryEffort } from "./modelEffort"
import {
  emptyRoute,
  loadSnapshot,
  purposes,
  renameInstance,
  saveDefaults,
  SettingError,
  toggleInstance,
  unconfirmed,
  type Defaults,
  type Instance,
  type Route,
  type Snapshot,
} from "./ProviderAPI"
import {
  effectiveWindows,
  loadLimits,
  loadRetry,
  newLimit,
  retryFields,
  saveLimits,
  saveRetry,
  type LimitRow,
  type RetryDraft,
} from "./ModelSettings"

type Props = {
  magpie?: boolean
  tab: string
  base: string
  onSaved: (provider?: Snapshot) => void
  onWriting?: (writing: boolean) => void
  onDirty?: (dirty: boolean) => void
}

function editor<S, D>(
  props: Props,
  load: (base: string) => Promise<S>,
  draftOf: (s: S) => D,
  save: (base: string, state: S, draft: D, active: () => boolean) => Promise<S>,
  providerSnapshot?: (result: S) => Snapshot,
) {
  const state = signal<S | null>(null)
  const draft = signal<D | null>(null)
  const busy = signal(false),
    dirty = signal(false),
    error = signal(""),
    saved = signal(false)
  const base = props.base
  let live = true
  cleanup(() => {
    live = false
    props.onDirty?.(false)
  })
  const active = () => live && base === props.base
  async function run(action: () => Promise<S>, write = false) {
    if (!active() || busy()) return
    busy.set(true)
    error.set("")
    saved.set(false)
    if (write) props.onWriting?.(true)
    try {
      const result = await action()
      if (!active()) return
      draft.set(draftOf(result))
      state.set(result)
      dirty.set(false)
      saved.set(write)
    } catch (failure) {
      if (!active()) return
      error.set(failure instanceof SettingError ? failure.message : write ? unconfirmed : "暂时无法读取 Bamboo 设置。")
    } finally {
      if (active()) {
        busy.set(false)
        props.onDirty?.(dirty())
        if (write) props.onWriting?.(false)
        if (write && saved()) props.onSaved(providerSnapshot?.(state()!))
      }
    }
  }
  const reload = () => void run(() => load(base))
  function edit(next: D) {
    if (!active() || busy() || !state()) return
    draft.set(next)
    dirty.set(JSON.stringify(next) !== JSON.stringify(draftOf(state()!)))
    error.set("")
    saved.set(false)
    props.onDirty?.(dirty())
  }
  reload()
  return {
    busy,
    dirty,
    error,
    saved,
    reload,
    edit,
    ready: () => state() !== null,
    current: () => state()!,
    draft: () => draft()!,
    submit: () => {
      if (dirty()) void run(() => save(base, state()!, draft()!, active), true)
    },
    apply: async (action: (base: string, active: () => boolean) => Promise<S>, done?: (success: boolean) => void) => {
      if (dirty() || busy()) return
      await run(() => action(base, active), true)
      if (active()) done?.(saved())
    },
  }
}

function Form(props: {
  form: Pick<ReturnType<typeof editor>, "dirty" | "busy" | "saved" | "error" | "ready" | "reload" | "submit">
  children?: JSX.Element
}) {
  const f = props.form
  const discard = signal(false)
  return (
    <View class="gap-3">
      <If when={f.ready()}>{props.children}</If>
      <If when={!!f.error()}>
        <Text testID="settings-error" class="text-sm text-destructive">
          {f.error()}
        </Text>
      </If>
      <View class="flex-row items-center gap-2">
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
          {f.busy() ? "处理中…" : f.saved() ? "已保存" : f.dirty() ? "尚未保存" : ""}
        </Text>
        <Button
          id="provider-reload"
          label="重新加载"
          disabled={f.busy()}
          onPress={() => (f.dirty() ? discard.set(true) : f.reload())}
        />
        <Button
          id="provider-save"
          label="保存"
          variant="primary"
          disabled={f.busy() || !f.dirty()}
          onPress={f.submit}
        />
      </View>
      <If when={discard()}>
        <Modal
          title="放弃未保存的更改？"
          description="重新加载将从 Bamboo 读取最新设置。"
          action="重新加载"
          danger
          cancel={() => discard.set(false)}
          confirm={() => {
            discard.set(false)
            f.reload()
          }}
        />
      </If>
    </View>
  )
}

function Fields(props: { children?: JSX.Element }) {
  const wide = signal(true)
  return (
    <View
      onLayout={({ bounds }) => wide.set(bounds.size.width >= 480)}
      class={wide() ? "w-full flex-row gap-2" : "w-full gap-3"}
    >
      {props.children}
    </View>
  )
}
function Field(props: { compact?: boolean; label: string; children?: JSX.Element }) {
  return (
    <View class="min-w-0 grow gap-1.5" style={{ flexBasis: props.compact ? "18%" : "36%" }}>
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      {props.children}
    </View>
  )
}
const choices = (values: string[]) => values.map((value) => ({ value, label: value }))
const efforts = ORDINARY_EFFORTS.map((value) => ({ value, label: zh[effortLabels[value]] }))
const chatEfforts = [...efforts, { value: "ultra", label: zh[effortLabels.ultra] }]

function Role(props: {
  name: string
  instances: Instance[]
  value: Route
  ultra: boolean
  disabled: boolean
  change: (value: Route, ultra?: boolean) => void
}) {
  const chat = props.name === "chat"
  const label = purposes[props.name as keyof typeof purposes] ?? props.name.slice("subagent:".length)
  const providers = () => [
    ...(chat || props.name.startsWith("subagent:") ? [] : [{ value: "", label: "跟随默认" }]),
    ...props.instances.map((i) => ({ value: i.id, label: i.label || i.type, disabled: !i.enabled })),
  ]
  const models = (provider: string) => props.instances.find((i) => i.id === provider && i.enabled)?.models ?? []
  function choose(provider: string) {
    const ids = models(provider)
    props.change({ ...emptyRoute(), provider, model: ids.length === 1 ? ids[0] : "" })
  }
  return (
    <View class={chat ? "gap-1" : "gap-2 border-t border-border pt-3"}>
      <If when={!chat}>
        <Text class="text-sm font-medium text-foreground">{label}</Text>
      </If>
      <Fields>
        <Field label="提供方">
          <SelectField
            compact
            id={props.name + "-provider"}
            label={label + "提供方"}
            options={providers()}
            value={props.value.provider}
            disabled={props.disabled}
            onChange={choose}
          />
        </Field>
        <Field label="模型">
          <SelectField
            compact
            id={props.name + "-model"}
            label={label + "模型"}
            searchable
            options={choices(models(props.value.provider))}
            value={props.value.model}
            disabled={props.disabled || !models(props.value.provider).length}
            placeholder={props.value.provider ? "选择模型" : "跟随默认"}
            onChange={(model) => props.change({ ...props.value, model })}
          />
        </Field>
        <Field compact label="推理强度">
          <SelectField
            compact
            id={props.name + "-effort"}
            label={label + "推理强度"}
            options={chat ? chatEfforts : efforts}
            value={chat && props.ultra ? "ultra" : props.value.effort}
            disabled={props.disabled || !props.value.model}
            onChange={(value) =>
              props.change(
                { ...props.value, effort: value === "ultra" ? props.value.effort : (value as OrdinaryEffort) },
                chat ? value === "ultra" : undefined,
              )
            }
          />
        </Field>
      </Fields>
    </View>
  )
}

function Providers(props: Props) {
  const form = editor(
    props,
    loadSnapshot,
    (state: Snapshot): Defaults => ({ routes: state.routes, ultra: state.ultra }),
    saveDefaults,
    (snapshot) => snapshot,
  )
  const editing = signal<{ item?: Instance } | null>(null)
  const removing = signal<Instance | null>(null)
  const advanced = signal(false)
  const toggle = signal<Instance | null>(null)
  const renaming = signal<Instance | null>(null)
  const title = signal("")
  function closeName() {
    if (form.busy()) return
    renaming.set(null)
    props.onDirty?.(false)
  }
  const inUse = (id: string) =>
    form.current().primary === id || Object.values(form.current().routes).some((route) => route.provider === id)
  const names = () => Object.keys(form.draft().routes).slice(0, advanced() ? undefined : 1)
  const configured = () =>
    Object.entries(form.draft().routes).filter(([name, route]) => name !== "chat" && route.model).length
  function change(key: string, value: Route, ultra?: boolean) {
    const draft = form.draft()
    form.edit({ routes: { ...draft.routes, [key]: value }, ultra: ultra ?? draft.ultra })
  }
  return (
    <Form form={form}>
      <If when={form.ready()}>
        <View class="h-8 flex-row items-center gap-2 px-4">
          <Icon name="plug" />
          <Text class="flex-1 text-sm font-semibold text-foreground">模型连接</Text>
          <Button
            id="instance-add"
            label="添加提供方"
            compact
            disabled={form.busy() || form.dirty()}
            onPress={() => editing.set({})}
          />
        </View>
        <If when={props.magpie === true && localMagpieOrigin(props.base, true)}>
          <ProviderMagpie base={props.base} disabled={form.busy() || form.dirty() || !!editing()} apply={form.apply} />
        </If>
        <View class={settingsCard + " px-4"}>
          <If when={!form.current().instances.length}>
            <Text class="text-sm text-muted-foreground">尚未配置提供方实例。</Text>
          </If>
          <Each of={form.current().instances} key={(i) => i.id}>
            {(item) => (
              <View class="flex-row items-center gap-2 py-3">
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="truncate text-sm font-medium text-foreground">{item().label || item().type}</Text>
                  <Text class="truncate text-xs text-muted-foreground">
                    {item().type +
                      " · " +
                      item().models.length +
                      " 个模型" +
                      (item().id === form.current().primary ? " · 默认" : "") +
                      (item().enabled ? "" : " · 已停用")}
                  </Text>
                </View>
                <View tooltip={hint("先更改引用此提供方的默认模型，再停用。", !item().enabled || !inUse(item().id))}>
                  <Switch
                    testID={"toggle-" + item().id}
                    accessibilityLabel={(item().enabled ? "停用" : "启用") + item().label}
                    checked={item().enabled}
                    trackClass="h-[18px] w-8 rounded-full bg-input p-[2px] checked:bg-primary"
                    thumbClass="size-3.5 rounded-full bg-white checked:translate-x-3.5"
                    disabled={form.busy() || form.dirty() || (item().enabled && inUse(item().id))}
                    onChange={() => toggle.set(item())}
                  />
                </View>
                <Button
                  compact
                  id={"instance-edit-" + item().id}
                  label="编辑"
                  disabled={form.busy() || form.dirty()}
                  onPress={() => editing.set({ item: item() })}
                />
                <IconButton
                  icon="edit"
                  id={"rename-" + item().id}
                  label="重命名"
                  disabled={form.busy() || form.dirty()}
                  onPress={() => {
                    title.set(item().label)
                    renaming.set(item())
                  }}
                />
                <IconButton
                  icon="trash"
                  id={"instance-delete-" + item().id}
                  label="删除提供方"
                  disabled={
                    form.busy() ||
                    form.dirty() ||
                    Object.values(form.current().routes).some((route) => route.provider === item().id)
                  }
                  onPress={() => removing.set(item())}
                />
              </View>
            )}
          </Each>
        </View>
        <View class={settingsCard + " p-4 gap-3"}>
          <View class="flex-row items-center gap-2">
            <Icon name="chat" />
            <Text class="text-sm font-semibold text-foreground">{zh.default_model_preferences_acdce210}</Text>
          </View>
          <Each of={names()} key={(key) => key}>
            {(key) => (
              <Role
                name={key()}
                instances={form.current().instances}
                value={form.draft().routes[key()]}
                ultra={form.draft().ultra}
                disabled={form.busy()}
                change={(value, ultra) => change(key(), value, ultra)}
              />
            )}
          </Each>
          <View class="mt-1 border-t border-border pt-1">
            <View
              testID="provider-advanced"
              role="button"
              accessible
              focusable
              accessibilityLabel="按任务选择模型"
              accessibilityState={{ expanded: advanced() }}
              class="h-10 flex-row items-center gap-2 rounded-lg hover:bg-accent"
              onPress={() => advanced.set(!advanced())}
            >
              <Icon name="tune" />
              <Text class="text-sm text-muted-foreground">按任务选择模型</Text>
              <Text class="flex-1 text-xs text-muted-foreground">{"·  已配置 " + configured() + " 项"}</Text>
              <Icon name={advanced() ? "down" : "next"} />
            </View>
          </View>
        </View>
        <If when={!!editing()}>
          <ProviderForm
            base={props.base}
            state={form.current()}
            item={editing()?.item}
            disabled={form.busy()}
            error={form.error()}
            onDirty={(value) => props.onDirty?.(value)}
            cancel={() => editing.set(null)}
            apply={form.apply}
          />
        </If>
        <If when={!!removing()}>
          <Modal
            title="删除提供方？"
            subject={removing()?.label}
            description="同时移除存储在 Bamboo 中的凭据。此操作无法撤销。"
            action="删除"
            danger
            cancel={() => removing.set(null)}
            confirm={() => {
              const item = removing()!
              removing.set(null)
              void form.apply((base, active) => removeProvider(base, form.current(), item, active))
            }}
          />
        </If>
        <If when={!!renaming()}>
          <Modal
            title="重命名提供方"
            action="保存"
            disabled={!title().trim() || title().trim() === renaming()?.label || form.busy()}
            cancel={closeName}
            confirm={() => {
              const item = renaming()!
              void form.apply(
                (base, active) => renameInstance(base, item, title(), active),
                (success) => {
                  if (success) renaming.set(null)
                  else props.onDirty?.(true)
                },
              )
            }}
          >
            <Input
              testID="provider-name"
              disabled={form.busy()}
              value={title()}
              accessibilityLabel="提供方名称"
              onChange={(event) => {
                title.set(event.value)
                props.onDirty?.(event.value !== renaming()?.label)
              }}
              class={settingsField + " w-full"}
            />
            <If when={!!form.error()}>
              <Text class="text-sm text-destructive">{form.error()}</Text>
            </If>
          </Modal>
        </If>
        <If when={!!toggle()}>
          <Modal
            title={toggle()?.enabled ? "停用提供方？" : "启用提供方？"}
            description={toggle()?.label}
            danger={toggle()?.enabled}
            action={toggle()?.enabled ? "停用" : "启用"}
            cancel={() => toggle.set(null)}
            confirm={() => {
              const item = toggle()!
              toggle.set(null)
              void form.apply((base, active) => toggleInstance(base, item, active))
            }}
          />
        </If>
      </If>
    </Form>
  )
}

function Retry(props: Props) {
  const form = editor(props, loadRetry, (state) => state.draft, saveRetry)
  const expanded = signal<boolean | null>(null)
  const open = () => expanded() ?? form.current().custom
  const summary = () => {
    const state = form.current()
    return (state.custom ? zh.retry_effective_custom : zh.retry_effective_default)
      .replace("{{v0}}", state.draft.max_attempts)
      .replace("{{v1}}", String(Number(state.draft.total_budget_ms) / 1000))
  }
  function change(key: keyof RetryDraft, value: string) {
    form.edit({ ...form.draft(), [key]: value })
  }
  return (
    <Form form={form}>
      <If when={form.ready()}>
        <View class={settingsCard + " p-4 gap-4"}>
          <Text class="text-base font-semibold text-foreground">{summary()}</Text>
          <Text class="text-sm text-muted-foreground">{zh.retry_description}</Text>
          <Button
            compact
            id="retry-advanced"
            label={open() ? "收起高级设置" : "高级设置"}
            onPress={() => expanded.set(!open())}
          />
          <If when={open()}>
            <Each of={retryFields} key={(field) => field.key}>
              {(field) => (
                <View class="gap-2 border-t border-border pt-3">
                  <Text class="text-sm font-medium text-foreground">{field().label}</Text>
                  <Input
                    testID={field().key}
                    accessibilityLabel={field().label}
                    disabled={form.busy()}
                    value={form.draft()[field().key]}
                    onChange={(event) => change(field().key, event.value)}
                    class={settingsField + " w-full"}
                  />
                  <Text class="text-xs text-muted-foreground">{field().hint}</Text>
                </View>
              )}
            </Each>
          </If>
        </View>
      </If>
    </Form>
  )
}

const contexts = choices(["16K", "32K", "64K", "128K", "200K", "256K", "258K", "400K", "1M", "2M"])
const outputs = [{ value: "", label: "自动" }, ...choices(["4K", "8K", "16K", "32K", "64K", "128K"])]
function Limits(props: Props) {
  const form = editor(props, loadLimits, (state) => state.draft, saveLimits)
  const reset = signal(false)
  const windows = signal(new Map<string, string>())
  effect(() => {
    const state = form.current()
    windows.set(new Map())
    if (!state?.draft.length) return
    let live = true
    void effectiveWindows(props.base, state.draft)
      .then((values) => {
        if (live) windows.set(values)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  })
  function status(row: LimitRow) {
    const saved = form.current().draft.find((r) => r.id === row.id)
    if (!saved || row.pattern !== saved.pattern) return zh.model_limits_unsaved_draft
    const value = windows().get(row.pattern)
    const edited = JSON.stringify(row) !== JSON.stringify(saved)
    return value
      ? (edited ? zh.model_limits_current_context : zh.model_limits_effective_context).replace("{{tokens}}", value)
      : edited
        ? zh.model_limits_unsaved_draft
        : zh.model_limits_saved_unverified
  }
  function update(id: number, change: Partial<LimitRow>) {
    form.edit(form.draft().map((r) => (r.id === id ? { ...r, ...change } : r)))
  }
  function add() {
    const id = form.draft().reduce((n, r) => Math.max(n, r.id + 1), 0)
    form.edit([...form.draft(), { ...newLimit(id), context: form.current().fallback || "475K" }])
  }
  return (
    <Form form={form}>
      <If when={form.ready()}>
        <View class={settingsCard + " gap-2 p-4"}>
          <Text class="text-sm text-foreground">{zh.limits_plain}</Text>
          <If when={!!form.current().fallback}>
            <Text class="text-xs text-muted-foreground">{"默认对话容量 · " + form.current().fallback}</Text>
          </If>
          <Text class="text-xs text-muted-foreground">{zh.limits_reserve_hint}</Text>
        </View>
        <Each of={form.draft()} key={(r) => r.id}>
          {(row) => (
            <View class={settingsCard + " gap-3 p-4"}>
              <View class="flex-row items-center gap-3">
                <View class="min-w-0 flex-1">
                  <SelectField
                    id={"pattern-" + row().id}
                    value={row().pattern}
                    label="模型名称"
                    editable
                    options={choices(form.current().models)}
                    placeholder="选择或输入模型名称"
                    disabled={form.busy()}
                    onChange={(pattern) => update(row().id, { pattern })}
                  />
                </View>
                <Button
                  compact
                  label="移除"
                  id={"remove-" + row().id}
                  disabled={form.busy()}
                  onPress={() => form.edit(form.draft().filter((r) => r.id !== row().id))}
                />
              </View>
              <Text class="text-xs text-muted-foreground">{status(row())}</Text>
              <Fields>
                <Field label="对话容量">
                  <SelectField
                    id={"context-" + row().id}
                    label="对话容量"
                    value={row().context}
                    options={contexts}
                    editable
                    disabled={form.busy()}
                    onChange={(context) => update(row().id, { context })}
                  />
                </Field>
                <Field label="单次回复上限">
                  <SelectField
                    id={"output-" + row().id}
                    label="单次回复上限"
                    value={row().output}
                    options={
                      form.current().unlimited
                        ? [...outputs, { value: "unlimited", label: zh.unlimited_model_output }]
                        : outputs
                    }
                    editable
                    disabled={form.busy()}
                    onChange={(output) => update(row().id, { output })}
                  />
                </Field>
                <Field label={zh.safety_margin_40253c60}>
                  <Input
                    testID={"margin-" + row().id}
                    accessibilityLabel={zh.safety_margin_40253c60}
                    value={row().margin}
                    placeholder="自动"
                    disabled={form.busy()}
                    onChange={(event) => update(row().id, { margin: event.value })}
                    class={settingsField + " w-full"}
                  />
                </Field>
              </Fields>
            </View>
          )}
        </Each>
        <View class="flex-row gap-2">
          <Button id="limit-add" compact label="添加模型" disabled={form.busy()} onPress={add} />
          <Button
            id="limit-clear"
            compact
            label="清除全部"
            disabled={form.busy() || !form.draft().length}
            onPress={() => reset.set(true)}
          />
        </View>
        <If when={reset()}>
          <Modal
            title={zh.clear_all_model_limits_86ec2499}
            description="保存后所有模型将使用默认值。"
            danger
            action="清除全部"
            cancel={() => reset.set(false)}
            confirm={() => {
              reset.set(false)
              form.edit([])
            }}
          />
        </If>
      </If>
    </Form>
  )
}

export function ProviderSettings(props: Props) {
  return (
    <Each of={[{ tab: props.tab, base: props.base }]} key={(item) => JSON.stringify(item)}>
      {(tab) => (
        <View class="w-full">
          <If when={tab().tab === "providers"}>
            <Providers {...props} />
          </If>
          <If when={tab().tab === "model-limits"}>
            <Limits {...props} />
          </If>
          <If when={tab().tab === "retry"}>
            <Retry {...props} />
          </If>
        </View>
      )}
    </Each>
  )
}
