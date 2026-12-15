import { createMemo, createSignal, createUniqueId, onSettled, Show } from "solid-js"
import {
  getNotificationChannelsConfig, getSafeNotificationErrorMessage, getNotificationSaveRecovery,
  putNotificationChannelsConfig, testNotificationChannels,
  type CredentialChange, type NotificationConfigEnvelope, type NotificationCredentialState,
} from "@services/notification/notificationChannelsApi"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select } from "../../ui/select"
import { Switch } from "../../ui/switch"

type DesktopMode = "auto" | "on" | "off"
const DEFAULT_NTFY_BASE_URL = "https://ntfy.sh"
const DEFAULT_BARK_BASE_URL = "https://api.day.app"
interface Draft {
  desktopMode: DesktopMode
  ntfyEnabled: boolean
  ntfyBaseUrl: string
  ntfyTopic: string
  ntfyToken: CredentialChange
  barkEnabled: boolean
  barkBaseUrl: string
  barkDeviceKey: CredentialChange
}

function editFrom(authority: NotificationConfigEnvelope): Draft {
  const data = authority.data
  return {
    desktopMode: data.desktop.enabled === null ? "auto" : data.desktop.enabled ? "on" : "off",
    ntfyEnabled: data.ntfy.enabled, ntfyBaseUrl: data.ntfy.baseUrl, ntfyTopic: data.ntfy.topic, ntfyToken: { action: "keep" },
    barkEnabled: data.bark.enabled, barkBaseUrl: data.bark.baseUrl, barkDeviceKey: { action: "keep" },
  }
}

function trimmedCredential(change: CredentialChange): CredentialChange {
  return change.action === "replace" ? { action: "replace", value: change.value.trim() } : change
}

function Field(props: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; secret?: boolean; disabled?: boolean
}) {
  return <label class="block">
    <span class="mb-1 block text-xs text-muted-foreground">{props.label}</span>
    <Input type={props.secret ? "password" : "text"} autocomplete={props.secret ? "new-password" : "off"}
      value={props.value} placeholder={props.placeholder} disabled={props.disabled}
      onInput={(event) => props.onChange(event.currentTarget.value)} />
  </label>
}

function CredentialField(props: {
  label: string; change: CredentialChange; state: NotificationCredentialState | undefined; emptyPlaceholder: string
  onChange: (change: CredentialChange) => void
}) {
  const text = createUiText()
  const clearing = () => props.change.action === "clear"
  const hasCredential = () => props.state !== undefined && props.state !== "missing"
  const placeholder = () => {
    if (clearing()) return text("notification_credential_clear_pending")
    if (props.state === "error") return text("notification_credential_unavailable")
    return hasCredential() ? text("configured_leave_blank_to_keep_f3805ede") : props.emptyPlaceholder
  }
  return <div class="space-y-1">
    <Field label={props.label} secret disabled={clearing()}
      value={props.change.action === "replace" ? props.change.value : ""} placeholder={placeholder()}
      onChange={(raw) => props.onChange(raw.trim() ? { action: "replace", value: raw } : { action: "keep" })} />
    <Show when={hasCredential() || clearing()}>
      <Button type="button" size="sm" variant={clearing() ? "default" : "secondary"} aria-pressed={clearing() ? "true" : "false"}
        aria-label={text("notification_clear_credential_label", { v0: props.label })}
        onClick={() => props.onChange({ action: clearing() ? "keep" : "clear" })}>
        {text("notification_clear_credential")}
      </Button>
    </Show>
  </div>
}

export function ChannelsSection(props: {
  observeChanges?: (listener: (invalid: boolean) => void) => () => void
}) {
  const text = createUiText()
  const [config, setConfig] = createSignal<NotificationConfigEnvelope | null>(null)
  const [draft, setDraft] = createSignal<Draft | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [busy, setBusy] = createSignal<"save" | "test" | null>(null)
  const [conflicted, setConflicted] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [saveError, setSaveError] = createSignal<string | null>(null)
  const [saved, setSaved] = createSignal(false)
  const [testError, setTestError] = createSignal<string | null>(null)
  const [attempted, setAttempted] = createSignal<string[] | null>(null)
  const lifetime = new AbortController()
  const alive = () => !lifetime.signal.aborted
  const working = () => !!busy() || loading()
  const canAct = () => !!config() && !loadError() && !working()
  const hasUnsavedChanges = createMemo(() => {
    const authority = config()
    const value = draft()
    if (!authority || !value) return false
    const savedDraft = editFrom(authority)
    return value.desktopMode !== savedDraft.desktopMode
      || value.ntfyEnabled !== savedDraft.ntfyEnabled
      || value.ntfyBaseUrl !== savedDraft.ntfyBaseUrl
      || value.ntfyTopic !== savedDraft.ntfyTopic
      || value.ntfyToken.action !== "keep"
      || value.barkEnabled !== savedDraft.barkEnabled
      || value.barkBaseUrl !== savedDraft.barkBaseUrl
      || value.barkDeviceKey.action !== "keep"
  })
  const canTest = () => canAct() && !conflicted() && !hasUnsavedChanges()
  const needsSaveBeforeTest = () => hasUnsavedChanges() && !conflicted()
  const testSaveHintId = createUniqueId()
  const retryingSave = () => conflicted() && busy() === "save" && !loading()
  let recoveryButton: HTMLButtonElement | undefined
  let focusFrame: number | undefined

  function clearTestResult() {
    setTestError(null)
    setAttempted(null)
  }

  function apply(authority: NotificationConfigEnvelope) {
    setConfig(authority)
    setDraft(editFrom(authority))
    clearTestResult()
  }

  async function load(external = false) {
    if (!alive() || loading()) return
    setLoading(true)
    setLoadError(null)
    try {
      const authority = await getNotificationChannelsConfig({ signal: lifetime.signal })
      if (!alive()) return
      if (external && hasUnsavedChanges() && authority.revision !== config()?.revision) {
        setConflicted(true)
        setSaveError(text("settings_field_conflict"))
      }
      if (draft() && (!external || hasUnsavedChanges() || conflicted())) setConfig(authority)
      else apply(authority)
    } catch (error) {
      if (alive()) setLoadError(getSafeNotificationErrorMessage(error))
    } finally {
      if (alive()) setLoading(false)
    }
  }

  onSettled(() => {
    void load()
    const stop = props.observeChanges?.((invalid) => {
      if (invalid) setLoadError(text("settings_invalid_file"))
      else if (!working()) void load(true)
    })
    return () => {
      stop?.()
      lifetime.abort()
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    }
  })

  function focusConflict() {
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    focusFrame = requestAnimationFrame(() => {
      focusFrame = undefined
      if (alive() && conflicted() && !working() && recoveryButton?.isConnected) recoveryButton.focus()
    })
  }

  async function retryLoad() {
    if (working()) return
    await load()
    if (alive() && conflicted()) focusConflict()
  }

  function loadLatest() {
    const latest = config()
    if (!latest || !canAct() || !conflicted()) return
    apply(latest)
    setConflicted(false)
    setSaveError(null)
  }

  function patch(values: Partial<Draft>) {
    if (working()) return
    setSaved(false)
    if (!conflicted()) setSaveError(null)
    clearTestResult()
    setDraft((before) => before ? { ...before, ...values } : null)
  }

  async function save(retryConflict = false) {
    const before = config()
    const value = draft()
    if (!alive() || !before || !value || !canAct() || conflicted() !== retryConflict) return
    setBusy("save")
    setSaved(false)
    setSaveError(null)
    try {
      const authority = await putNotificationChannelsConfig(before, {
        desktop: { enabled: value.desktopMode === "auto" ? null : value.desktopMode === "on" },
        ntfy: {
          enabled: value.ntfyEnabled, base_url: value.ntfyBaseUrl.trim() || DEFAULT_NTFY_BASE_URL, topic: value.ntfyTopic.trim(),
          credential_change: trimmedCredential(value.ntfyToken),
        },
        bark: {
          enabled: value.barkEnabled, base_url: value.barkBaseUrl.trim() || DEFAULT_BARK_BASE_URL,
          credential_change: trimmedCredential(value.barkDeviceKey),
        },
      })
      if (!alive()) return
      apply(authority)
      setConflicted(false)
      setSaved(true)
    } catch (error) {
      if (!alive()) return
      setSaveError(getSafeNotificationErrorMessage(error))
      const recovery = getNotificationSaveRecovery(error)
      if (recovery === "conflict") setConflicted(true)
      if (recovery !== "none") await load()
    } finally {
      if (alive()) {
        setBusy(null)
        if (conflicted()) focusConflict()
      }
    }
  }

  async function sendTest() {
    if (!alive() || !canTest()) return
    setBusy("test")
    clearTestResult()
    try {
      const result = await testNotificationChannels()
      if (alive()) setAttempted(result.attempted)
    } catch (error) {
      if (alive()) setTestError(getSafeNotificationErrorMessage(error))
    } finally {
      if (alive()) setBusy(null)
    }
  }

  const modes = () => [
    { value: "auto", label: text("auto_on_when_standalone_off_when_embedded_in_bodhi_abe65183") },
    { value: "on", label: text("on_8da97ddd") }, { value: "off", label: text("notifications_off") },
  ]
  return <section class="rounded-lg border p-3" aria-label={text("notification_channels_b2354ceb")}>
    <div class="mb-2 text-xs font-medium text-muted-foreground">{text("notification_channels_b2354ceb")}</div>
    <Show when={draft()}>{(values) => <>
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground">{text("configure_backend_notification_delivery_desktop_ntfy_ba_d7494474")}</p>
      <fieldset disabled={working()} class="min-w-0 space-y-4">
        <div class="space-y-1.5">
          <div class="text-sm font-medium">{text("desktop_notifications_717084d9")}</div>
          <Select class="w-full" label={text("desktop_notifications_717084d9")} disabled={working()}
            options={modes()} value={values().desktopMode} onValueChange={(mode) => patch({ desktopMode: mode as DesktopMode })} />
        </div>
        <div class="space-y-2 border-t pt-3">
          <div class="flex items-center justify-between gap-3">
            <div class="text-sm font-medium">ntfy</div>
            <Switch checked={values().ntfyEnabled} disabled={working()} aria-label={text("enable_ntfy_22f70ff4")}
              onCheckedChange={(ntfyEnabled) => patch({ ntfyEnabled })} />
          </div>
          <Field label="Base URL" value={values().ntfyBaseUrl} placeholder={DEFAULT_NTFY_BASE_URL} onChange={(ntfyBaseUrl) => patch({ ntfyBaseUrl })} />
          <Field label="Topic" value={values().ntfyTopic} onChange={(ntfyTopic) => patch({ ntfyTopic })} placeholder="my-bamboo-topic" />
          <CredentialField label={text("token_optional_self_hosted_397fbbe8")} change={values().ntfyToken}
            state={config()?.data.ntfy.credential.state} onChange={(ntfyToken) => patch({ ntfyToken })}
            emptyPlaceholder={text("not_required_for_public_ntfy_sh_topics_fe732726")} />
        </div>
        <div class="space-y-2 border-t pt-3">
          <div class="flex items-center justify-between gap-3">
            <div class="text-sm font-medium">Bark</div>
            <Switch checked={values().barkEnabled} disabled={working()} aria-label={text("enable_bark_d60caf2b")}
              onCheckedChange={(barkEnabled) => patch({ barkEnabled })} />
          </div>
          <Field label="Base URL" value={values().barkBaseUrl} placeholder={DEFAULT_BARK_BASE_URL} onChange={(barkBaseUrl) => patch({ barkBaseUrl })} />
          <CredentialField label="Device Key" change={values().barkDeviceKey}
            state={config()?.data.bark.credential.state} onChange={(barkDeviceKey) => patch({ barkDeviceKey })}
            emptyPlaceholder={text("device_key_from_the_ios_bark_app_2d3b3e59")} />
        </div>
      </fieldset>
      <div class="mt-4 flex flex-wrap items-end justify-between gap-2 border-t pt-3">
        <div class="space-y-1">
          <Button type="button" size="sm" variant="secondary" disabled={!canTest()} onClick={() => void sendTest()}
            aria-describedby={needsSaveBeforeTest() ? testSaveHintId : undefined}>
            {text(busy() === "test" ? "sending_364970d8" : "notification_test_saved_channels")}
          </Button>
          <Show when={needsSaveBeforeTest()}>
            <p id={testSaveHintId} class="text-xs text-muted-foreground">{text("notification_test_save_first")}</p>
          </Show>
          <Show when={attempted()}>{(names) =>
            <p role="status" class="text-xs text-muted-foreground">{names().length
              ? text("notification_test_requested", { v0: names().join(", ") }) : text("no_channels_enabled_14d78be1")}</p>
          }</Show>
          <Show when={testError()}><p role="alert" class="text-xs text-destructive">{testError()}</p></Show>
        </div>
        <Show when={!conflicted()}>
          <div class="flex items-center gap-2">
            <Show when={saved()}><span role="status" class="text-xs text-emerald-500">{text("saved_1bd91a7d")}</span></Show>
            <Button type="button" size="sm" disabled={!canAct()} onClick={() => void save()}>
              {text(busy() === "save" ? "saving_ff509c9b" : "save_channel_settings_e9951ba0")}
            </Button>
          </div>
        </Show>
      </div>
    </>}</Show>
    <Show when={loading() || (!draft() && !loadError()) || retryingSave()}>
      <p role="status" class="mt-2 text-xs text-muted-foreground">
        {text(retryingSave() ? "saving_ff509c9b" : "loading_4927a53b")}
      </p>
    </Show>
    <Show when={saveError()}><p role="alert" class="mt-2 text-xs text-destructive">{saveError()}</p></Show>
    <Show when={loadError()}>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <p role="alert" class="text-xs text-destructive">{loadError()}</p>
        <Button type="button" size="sm" variant="secondary" ref={(button) => { recoveryButton = button }}
          disabled={working()} onClick={() => void retryLoad()}>{text("notification_refresh_settings")}</Button>
      </div>
    </Show>
    <Show when={conflicted() && !loadError() && !loading()}>
      <p class="mt-2 text-xs text-muted-foreground">{text("notification_conflict_choices")}</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" ref={(button) => { recoveryButton = button }}
          disabled={!canAct()} onClick={loadLatest}>{text("notification_load_latest")}</Button>
        <Button type="button" size="sm" disabled={!canAct()} onClick={() => void save(true)}>
          {text("notification_retry_save")}
        </Button>
      </div>
    </Show>
  </section>
}
