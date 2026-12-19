import { Scroll, View, Text, signal, cleanup, windowSize } from "nsh"
import { Input } from "nsh/base"
import { Button, Modal } from "./ui"
import { SelectField } from "./SelectField"
import { settingsField } from "./settingsStyle"
import { SettingError, unconfirmed } from "./ProviderAPI"
import type { Action, Values } from "./CatalogActions"

export function CatalogDialog(props: {
  action: Omit<Action, "apply">
  preflight?: (v: Values) => Promise<string>
  busy: boolean
  dirty: (dirty: boolean) => void
  cancel: () => void
  submit: (values: Values) => Promise<void>
}) {
  const action = props.action
  const initial = Object.fromEntries(action.fields.map((f) => [f.key, f.value ?? ""]))
  const values = signal<Values>(initial)
  const review = signal(!action.fields.length)
  const error = signal(""),
    preview = signal(""),
    checking = signal(false)
  const notice = signal(action.fields.length ? "" : action.review(initial))
  let alive = true
  cleanup(() => {
    alive = false
  })
  const busy = () => props.busy || checking()
  function edit(key: string, value: string) {
    if (busy()) return
    values.set({ ...values(), [key]: value })
    error.set("")
    preview.set("")
    props.dirty(JSON.stringify(initial) !== JSON.stringify(values()))
  }
  async function check() {
    if (!action.preview || busy()) return
    checking.set(true)
    error.set("")
    preview.set("")
    try {
      const result = await action.preview(values())
      if (alive) preview.set(result)
    } catch (failure) {
      if (alive) error.set(failure instanceof SettingError ? failure.message : "无法预览，请检查输入。")
    } finally {
      if (alive) checking.set(false)
    }
  }
  function errorText(failure: unknown) {
    error.set(failure instanceof SettingError ? failure.message : "检查未完成，请稍后重试。")
  }
  async function confirm() {
    if (busy()) return
    error.set("")
    try {
      const message = action.review(values())
      if (!review()) {
        if (props.preflight) {
          checking.set(true)
          try {
            const result = await props.preflight(values())
            if (!alive) return
            notice.set(message + "\n" + result)
          } catch (error) {
            if (alive) errorText(error)
            return
          } finally {
            if (alive) checking.set(false)
          }
        } else notice.set(message)
        review.set(true)
        return
      }
      await props.submit(values())
    } catch (failure) {
      if (!alive) return
      error.set(failure instanceof SettingError ? failure.message : unconfirmed)
    }
  }
  function cancel() {
    if (props.busy) return
    if (review() && action.fields.length) {
      review.set(false)
      error.set("")
      return
    }
    props.cancel()
  }
  return (
    <Modal
      title={action.title}
      width={520}
      danger={review() && action.danger}
      disabled={busy()}
      cancel={cancel}
      action={checking() ? "检查中…" : props.busy ? "处理中…" : review() ? (action.action ?? "确认保存") : "下一步"}
      confirm={() => void confirm()}
    >
      <Scroll class="shrink" style={{ maxHeight: Math.max(64, windowSize().height - 202) }}>
        <View class="px-1 gap-3">
          <If
            when={review()}
            else={
              <>
                <If when={!!action.description}>
                  <Text class="text-sm text-muted-foreground">{action.description}</Text>
                </If>
                <Each of={action.fields.filter((f) => !f.show || f.show(values()))} key={(f) => f.key}>
                  {(f) => (
                    <View class="gap-1.5">
                      <Text class="text-sm font-medium text-foreground">{f().label}</Text>
                      <If
                        when={!!f().options}
                        else={
                          <Input
                            testID={"catalog-field-" + f().key}
                            accessibilityLabel={f().label}
                            value={values()[f().key]}
                            multiline={f().multiline}
                            masked={f().masked}
                            readonly={busy()}
                            placeholder={f().placeholder}
                            class={
                              f().multiline
                                ? "h-24 rounded-[10px] border border-input bg-background p-3 text-sm text-foreground"
                                : settingsField
                            }
                            onChange={(e) => edit(f().key, e.value)}
                          />
                        }
                      >
                        <SelectField
                          id={"catalog-field-" + f().key}
                          label={f().label}
                          options={f().options ?? []}
                          value={values()[f().key]}
                          disabled={busy()}
                          onChange={(v) => edit(f().key, v)}
                        />
                      </If>
                      <If when={!!f().hint}>
                        <Text class="text-xs leading-4 text-muted-foreground">{f().hint}</Text>
                      </If>
                    </View>
                  )}
                </Each>
                <If when={!!action.preview}>
                  <Button
                    id="catalog-preview"
                    compact
                    disabled={busy()}
                    label={checking() ? "正在预览…" : "预览"}
                    onPress={() => void check()}
                  />
                  <If when={!!preview()}>
                    <Text testID="catalog-preview-result" class="text-sm text-foreground">
                      {preview()}
                    </Text>
                  </If>
                </If>
              </>
            }
          >
            <Text class="text-sm leading-5 text-foreground">{notice()}</Text>
          </If>
        </View>
      </Scroll>
      <If when={!!error()}>
        <Text testID="catalog-action-error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
    </Modal>
  )
}
