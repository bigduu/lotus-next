import { nativeText } from "./locales/native"
import { openAiProtocolCapability, protocolLabel } from "../../src/lib/providerProtocol"
import {
  Button,
  Card,
  Field,
  FieldGroup,
  hint,
  Icon,
  IconButton,
  Modal,
  SelectField,
  TextField,
  Toggle,
} from "../lotus-kit"
import { ProviderMagpie } from "./ProviderMagpie"
import { localMagpieOrigin, magpieBindingChanged, type MagpieHandoff } from "../../src/services/config/magpieProtocol"
import { ProviderForm } from "./ProviderForm"
import { SubagentHelp } from "./SubagentHelp"
import { text } from "./preferences"
import { removeProvider } from "./ProviderOperations"
import { saveFirstModel } from "./FirstModel"
import { modelPending, readVerification } from "./ModelVerification"
import { cleanup, effect, signal, Text, View, type JSX, type ViewRef } from "nsh"
import { effortLabels, ORDINARY_EFFORTS, type OrdinaryEffort } from "./modelEffort"
import {
  emptyRoute,
  loadSnapshot,
  purposes,
  renameInstance,
  saveDefaults,
  supportsModelSetup,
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
  owner: boolean
  capabilities?: readonly string[]
  magpie?: boolean
  reviewMagpie?: boolean
  onModelReady?: () => void
  magpieReview?: MagpieHandoff | null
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
      error.set(
        failure instanceof SettingError
          ? failure.message
          : write
            ? unconfirmed
            : text("provider_settings_are_currently_unavailable_b04506b2"),
      )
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
    submit: async (verifyFirst = false) => {
      if (busy() || !state() || (!dirty() && !verifyFirst)) return
      await run(() => save(base, state()!, draft()!, active), true)
      if (active() && verifyFirst && saved()) props.onModelReady?.()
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
  firstSetup?: boolean
  hasModel?: boolean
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
          {f.busy()
            ? text("processing_d3d21191")
            : f.saved()
              ? text("saved_1bd91a7d")
              : f.dirty()
                ? nativeText("unsaved")
                : ""}
        </Text>
        <Button
          id="provider-reload"
          label={text("reload_7bdd5ce1")}
          disabled={f.busy()}
          onPress={() => (f.dirty() ? discard.set(true) : f.reload())}
        />
        <Button
          id="provider-save"
          label={
            props.firstSetup ? text(f.busy() ? "model_probe_verifying" : "model_probe_and_use") : text("save_a3030bf8")
          }
          variant="primary"
          disabled={f.busy() || (props.firstSetup ? !props.hasModel : !f.dirty())}
          onPress={() => void f.submit(props.firstSetup)}
        />
      </View>
      <If when={discard()}>
        <Modal
          title={text("provider_discard_title")}
          description={nativeText("reloadHint")}
          action={text("reload_7bdd5ce1")}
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

const choices = (values: string[]) => values.map((value) => ({ value, label: value }))
const efforts = (chat: boolean) => [
  ...ORDINARY_EFFORTS.map((value) => ({ value, label: text(effortLabels[value]) })),
  ...(chat ? [{ value: "ultra", label: text(effortLabels.ultra) }] : []),
]

function Role(props: {
  name: string
  base: string
  owner: boolean
  instances: Instance[]
  value: Route
  ultra: boolean
  disabled: boolean
  change: (value: Route, ultra?: boolean) => void
}) {
  const chat = props.name === "chat"
  const custom = props.name.startsWith("subagent:")
  const agent = props.name === "sub_agent" || custom
  const help = signal<ViewRef | undefined>(undefined)
  const label = () => purposes[props.name as keyof typeof purposes] ?? props.name.slice("subagent:".length)
  const providers = () => [
    ...(chat || custom ? [] : [{ value: "", label: text("follow_defaults_a44f9f9f") }]),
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
        <Text class="text-sm font-medium text-foreground">{label()}</Text>
      </If>
      <FieldGroup>
        <Field label={text("provider_9e218722")}>
          <SelectField
            compact
            id={props.name + "-provider"}
            label={label() + text("provider_9e218722")}
            options={providers()}
            value={props.value.provider}
            disabled={props.disabled}
            onChange={choose}
          />
        </Field>
        <Field label={text("model_c98e118e")}>
          <SelectField
            compact
            id={props.name + "-model"}
            label={label() + text("model_c98e118e")}
            searchable
            options={choices(models(props.value.provider))}
            value={props.value.model}
            disabled={props.disabled || !models(props.value.provider).length}
            placeholder={props.value.provider ? text("select_a_model_1afed6a8") : text("follow_defaults_a44f9f9f")}
            onChange={(model) => props.change({ ...props.value, model })}
          />
        </Field>
        <Field compact label={text("reasoning_level_c8c14507")}>
          <SelectField
            compact
            id={props.name + "-effort"}
            label={agent
              ? text(custom ? "subagent_reasoning_level_f14c2262" : "reasoning_level_fab1021c").replace("{{v0}}", label)
              : label() + text("reasoning_level_c8c14507")}
            describedBy={help()}
            options={efforts(chat)}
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
      </FieldGroup>
      <If when={agent && props.owner}>
        <SubagentHelp name={props.name} label={label()} base={props.base} describe={help.set} />
      </If>
    </View>
  )
}

function Providers(props: Props) {
  const protocolSupported = () => props.capabilities?.includes(openAiProtocolCapability) === true
  function protocolSummary(item: Instance) {
    if (item.type !== "openai") return ""
    if (protocolSupported() && item.protocol) return " · " + protocolLabel(item.protocol, text)
    return item.protocol === "legacy" ? "" : " · " + text("provider_protocol_unknown")
  }
  const supportsSetup = signal(false)
  const firstSetup = (snapshot: Snapshot) =>
    modelPending(props.base) || (supportsSetup() && !snapshot.routes.chat.model)
  const form = editor(
    props,
    async (base) => {
      const snapshot = await loadSnapshot(base)
      await readVerification(base)
      supportsSetup.set(!snapshot.routes.chat.model && (await supportsModelSetup(base)))
      return snapshot
    },
    (state: Snapshot): Defaults => {
      const { routes, ultra } = state
      if (!firstSetup(state) || routes.chat.model) return { routes, ultra }
      const choices = state.instances
        .filter((item) => item.enabled)
        .flatMap((item) => item.models.map((model) => ({ ...emptyRoute(), provider: item.id, model })))
      // A sole available model is a suggestion. No probe or save until explicit consent.
      return { routes: choices.length === 1 ? { ...routes, chat: choices[0] } : routes, ultra }
    },
    (base, state, draft, active) =>
      firstSetup(state) ? saveFirstModel(base, state, draft, active) : saveDefaults(base, state, draft, active),
    (snapshot) => snapshot,
  )
  const verifying = () => form.ready() && firstSetup(form.current())
  const editing = signal<{ item?: Instance } | null>(null)
  const removing = signal<Instance | null>(null)
  const advanced = signal(false)
  const toggle = signal<Instance | null>(null)
  const renaming = signal<Instance | null>(null)
  const title = signal("")
  let lastReview = props.magpieReview
  let refreshPending = false
  effect(() => {
    const next = props.magpieReview
    if (next && magpieBindingChanged(lastReview ?? undefined, next)) refreshPending = true
    lastReview = next
    // Coalesce changes while a draft, dialog or request owns the form. The
    // blocking signals also wake this effect on cancel, even at the same revision.
    if (!refreshPending || form.busy() || form.dirty() || editing() || renaming() || removing() || toggle()) return
    refreshPending = false
    form.reload()
  })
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
    <Form form={form} firstSetup={verifying()} hasModel={form.ready() && !!form.draft().routes.chat.model}>
      <If when={form.ready()}>
        <View class="h-8 flex-row items-center gap-2 px-4">
          <Icon name="plug" />
          <Text class="flex-1 text-sm font-semibold text-foreground">{text("provider_connections")}</Text>
          <Button
            id="instance-add"
            label={nativeText("addProvider")}
            compact
            disabled={form.busy() || form.dirty()}
            onPress={() => editing.set({})}
          />
        </View>
        <If when={props.magpie === true && localMagpieOrigin(props.base, true)}>
          <ProviderMagpie
            latest={props.magpieReview}
            initialReview={props.reviewMagpie}
            base={props.base}
            disabled={form.busy() || form.dirty() || !!editing()}
            apply={form.apply}
          />
        </If>
        <Card horizontal>
          <If when={!form.current().instances.length}>
            <Text class="text-sm text-muted-foreground">{nativeText("noProviders")}</Text>
          </If>
          <Each of={form.current().instances} key={(i) => i.id}>
            {(item) => (
              <View class="flex-row items-center gap-2 py-3">
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="truncate text-sm font-medium text-foreground">{item().label || item().type}</Text>
                  <Text testID={"instance-summary-" + item().id} class="truncate text-xs text-muted-foreground">
                    {({ openai: "OpenAI", anthropic: "Anthropic", gemini: "Gemini", bodhi: "Bodhi" }[item().type] ??
                      item().type) +
                      protocolSummary(item()) +
                      " · " +
                      item().models.length +
                      nativeText(item().models.length === 1 ? "oneModelSuffix" : "modelSuffix") +
                      (item().id === form.current().primary ? nativeText("defaultSuffix") : "") +
                      (item().enabled ? "" : nativeText("disabledSuffix"))}
                  </Text>
                </View>
                <View tooltip={hint(nativeText("providerInUse"), !item().enabled || !inUse(item().id))}>
                  <Toggle
                    compact
                    id={"toggle-" + item().id}
                    label={(item().enabled ? text("disable_4e6fd0e2") : text("enable_action")) + item().label}
                    value={item().enabled}
                    disabled={form.busy() || form.dirty() || (item().enabled && inUse(item().id))}
                    change={() => toggle.set(item())}
                  />
                </View>
                <Button
                  compact
                  id={"instance-edit-" + item().id}
                  label={text("edit_05183656")}
                  disabled={form.busy() || form.dirty()}
                  onPress={() => editing.set({ item: item() })}
                />
                <IconButton
                  icon="edit"
                  id={"rename-" + item().id}
                  label={text("rename_0d0cbac2")}
                  disabled={form.busy() || form.dirty()}
                  onPress={() => {
                    title.set(item().label)
                    renaming.set(item())
                  }}
                />
                <IconButton
                  icon="trash"
                  id={"instance-delete-" + item().id}
                  label={nativeText("deleteProvider")}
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
        </Card>
        <Card>
          <View class="flex-row items-center gap-2">
            <Icon name="chat" />
            <Text class="text-sm font-semibold text-foreground">{text("default_model_preferences_acdce210")}</Text>
          </View>
          <If when={verifying()}>
            <Text testID="first-model-hint" class="text-sm text-muted-foreground">
              {text(modelPending(props.base) ? "model_probe_unconfirmed" : "model_probe_description")}
            </Text>
          </If>
          <Each of={names()} key={(key) => key}>
            {(key) => (
              <Role
                name={key()}
                base={props.base}
                owner={props.owner}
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
              accessibilityLabel={text("provider_by_task")}
              accessibilityState={{ expanded: advanced() }}
              class="h-10 flex-row items-center gap-2 rounded-lg hover:bg-accent"
              onPress={() => advanced.set(!advanced())}
            >
              <Icon name="tune" />
              <Text class="text-sm text-muted-foreground">{text("provider_by_task")}</Text>
              <Text class="flex-1 text-xs text-muted-foreground">
                {"·  " + nativeText("configured") + " " + configured()}
              </Text>
              <Icon name={advanced() ? "down" : "next"} />
            </View>
          </View>
        </Card>
        <If when={!!editing()}>
          <ProviderForm
            protocolSupported={protocolSupported()}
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
            title={nativeText("deleteProviderTitle")}
            subject={removing()?.label}
            description={nativeText("deleteProviderWarning")}
            action={text("delete_2f9daa82")}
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
            title={nativeText("renameProvider")}
            action={text("save_a3030bf8")}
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
            <TextField
              testID="provider-name"
              disabled={form.busy()}
              value={title()}
              accessibilityLabel={nativeText("providerName")}
              onChange={(event) => {
                title.set(event.value)
                props.onDirty?.(event.value !== renaming()?.label)
              }}
              class="w-full"
            />
            <If when={!!form.error()}>
              <Text class="text-sm text-destructive">{form.error()}</Text>
            </If>
          </Modal>
        </If>
        <If when={!!toggle()}>
          <Modal
            title={toggle()?.enabled ? nativeText("disableProvider") : nativeText("enableProvider")}
            description={toggle()?.label}
            danger={toggle()?.enabled}
            action={toggle()?.enabled ? text("disable_4e6fd0e2") : text("enable_action")}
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
    return (state.custom ? text("retry_effective_custom") : text("retry_effective_default"))
      .replace("{{v0}}", state.draft.max_attempts)
      .replace("{{v1}}", String(Number(state.draft.total_budget_ms) / 1000))
  }
  function change(key: keyof RetryDraft, value: string) {
    form.edit({ ...form.draft(), [key]: value })
  }
  return (
    <Form form={form}>
      <If when={form.ready()}>
        <Card gap={4}>
          <Text class="text-base font-semibold text-foreground">{summary()}</Text>
          <Text class="text-sm text-muted-foreground">{text("retry_description")}</Text>
          <Button
            compact
            id="retry-advanced"
            label={open() ? nativeText("hideAdvanced") : text("advanced_settings_44455611")}
            onPress={() => expanded.set(!open())}
          />
          <If when={open()}>
            <Each of={retryFields} key={(field) => field.key}>
              {(field) => (
                <View class="gap-2 border-t border-border pt-3">
                  <Text class="text-sm font-medium text-foreground">{text(field().label)}</Text>
                  <TextField
                    testID={field().key}
                    accessibilityLabel={text(field().label)}
                    disabled={form.busy()}
                    value={form.draft()[field().key]}
                    onChange={(event) => change(field().key, event.value)}
                    class="w-full"
                  />
                  <Text class="text-xs text-muted-foreground">{text(field().hint)}</Text>
                </View>
              )}
            </Each>
          </If>
        </Card>
      </If>
    </Form>
  )
}

const contexts = choices(["16K", "32K", "64K", "128K", "200K", "256K", "258K", "400K", "1M", "2M"])
const outputs = () => [
  { value: "", label: text("automatic_model_limit") },
  ...choices(["4K", "8K", "16K", "32K", "64K", "128K"]),
]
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
    if (!saved || row.pattern !== saved.pattern) return text("model_limits_unsaved_draft")
    const value = windows().get(row.pattern)
    const edited = JSON.stringify(row) !== JSON.stringify(saved)
    return value
      ? (edited ? text("model_limits_current_context") : text("model_limits_effective_context")).replace(
          "{{tokens}}",
          value,
        )
      : edited
        ? text("model_limits_unsaved_draft")
        : text("model_limits_saved_unverified")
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
        <Card gap={2}>
          <Text class="text-sm text-foreground">{text("limits_plain")}</Text>
          <If when={!!form.current().fallback}>
            <Text class="text-xs text-muted-foreground">
              {text("model_limits_compatibility_fallback") + " · " + form.current().fallback}
            </Text>
          </If>
          <Text class="text-xs text-muted-foreground">{text("limits_reserve_hint")}</Text>
        </Card>
        <Each of={form.draft()} key={(r) => r.id}>
          {(row) => (
            <Card>
              <View class="flex-row items-center gap-3">
                <View class="min-w-0 flex-1">
                  <SelectField
                    id={"pattern-" + row().id}
                    value={row().pattern}
                    label={nativeText("modelName")}
                    editable
                    options={choices(form.current().models)}
                    placeholder={nativeText("chooseModel")}
                    disabled={form.busy()}
                    onChange={(pattern) => update(row().id, { pattern })}
                  />
                </View>
                <Button
                  compact
                  label={text("remove_6135d415")}
                  id={"remove-" + row().id}
                  disabled={form.busy()}
                  onPress={() => form.edit(form.draft().filter((r) => r.id !== row().id))}
                />
              </View>
              <Text class="text-xs text-muted-foreground">{status(row())}</Text>
              <FieldGroup>
                <Field label={text("model_limits_context_limit")}>
                  <SelectField
                    id={"context-" + row().id}
                    label={text("model_limits_context_limit")}
                    value={row().context}
                    options={contexts}
                    editable
                    disabled={form.busy()}
                    onChange={(context) => update(row().id, { context })}
                  />
                </Field>
                <Field label={text("max_output_d6601037")}>
                  <SelectField
                    id={"output-" + row().id}
                    label={text("max_output_d6601037")}
                    value={row().output}
                    options={
                      form.current().unlimited
                        ? [...outputs(), { value: "unlimited", label: text("unlimited_model_output") }]
                        : outputs()
                    }
                    editable
                    disabled={form.busy()}
                    onChange={(output) => update(row().id, { output })}
                  />
                </Field>
                <Field label={text("safety_margin_40253c60")}>
                  <TextField
                    testID={"margin-" + row().id}
                    accessibilityLabel={text("safety_margin_40253c60")}
                    value={row().margin}
                    placeholder={text("automatic_model_limit")}
                    disabled={form.busy()}
                    onChange={(event) => update(row().id, { margin: event.value })}
                    class="w-full"
                  />
                </Field>
              </FieldGroup>
            </Card>
          )}
        </Each>
        <View class="flex-row gap-2">
          <Button id="limit-add" compact label={text("runtime_models_add")} disabled={form.busy()} onPress={add} />
          <Button
            id="limit-clear"
            compact
            label={nativeText("clearAll")}
            disabled={form.busy() || !form.draft().length}
            onPress={() => reset.set(true)}
          />
        </View>
        <If when={reset()}>
          <Modal
            title={text("clear_all_model_limits_86ec2499")}
            description={nativeText("clearLimitsHint")}
            danger
            action={nativeText("clearAll")}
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
