import { cleanup, Clipboard, Scroll, signal, Text, View, windowSize } from "nsh"
import { Input } from "nsh/base"
import { pendingImports } from "./PendingImports"
import { validatePassphrase } from "../../src/services/config/shareValidation"
import { settingsField } from "./settingsStyle"
import { ToggleRow } from "./DiscussionDialog"
import { Modal } from "./ui"
import { inventoryRows, type Inventory, type ExportOptions } from "./RuntimeExportService"

const toggle = (items: string[], id: string, on: boolean) =>
  on ? [...new Set([...items, id])] : items.filter((x) => x !== id)
const hint = "text-xs leading-5 text-muted-foreground"
type Step = "options" | "unlock" | "review" | "copy"
export function RuntimeExport(props: {
  base: string
  items: Inventory
  exportShare: (items: Inventory, options: ExportOptions) => Promise<string>
  close: (notice?: string) => void
  writing?: (busy: boolean) => void
}) {
  const items = props.items,
    base = props.base
  const step = signal<Step>("options"),
    busy = signal(false),
    error = signal("")
  const allow = signal(false),
    addresses = signal<string[]>([]),
    keys = signal<string[]>([]),
    values = signal<string[]>([])
  const password = signal(""),
    repeat = signal("")
  const eligible = items.providers.some((p) => p.configured) || items.env.some((e) => e.has_value)
  const sensitive = () => keys().length > 0 || values().length > 0
  const extra = () => sensitive() || addresses().length > 0 || !!password()
  let alive = true,
    code = ""
  const valid = () => alive && props.base === base && !pendingImports.has(base)
  function erase() {
    password.set("")
    repeat.set("")
  }
  cleanup(() => {
    alive = false
    if (busy()) props.writing?.(false)
    code = ""
    erase()
  })
  function validation() {
    if (sensitive() && !password()) return "导出密钥或变量值需要口令。"
    if (!password() && !repeat()) return ""
    try {
      validatePassphrase(password())
    } catch {
      return "请输入 12 至 1,024 字节的非空口令。"
    }
    if (password() !== repeat()) return "两次输入的口令不一致。"
    return ""
  }
  function lock() {
    allow.set(false)
    keys.set([])
    values.set([])
    erase()
  }
  function cancel() {
    if (busy()) return
    error.set("")
    if (step() === "unlock") {
      step.set("options")
      return
    }
    code = ""
    erase()
    props.close()
  }
  function enable(on: boolean) {
    if (on) step.set("unlock")
    else lock()
  }
  function summary() {
    return [
      ...items.providers.map(
        (p) =>
          "提供商 · " +
          p.id +
          " (" +
          p.type +
          ")" +
          (addresses().includes(p.id) ? "\n包括完整地址 · " + p.origin : "") +
          (keys().includes(p.id) ? "\n包括 API 密钥" : ""),
      ),
      ...items.env.map((e) => "环境变量 · " + e.name + (values().includes(e.name) ? "（含值）" : "（仅名称）")),
      ...items.scenarios.map((s) => "任务场景 · " + s.name + " → " + s.provider + " / " + s.model),
      ...items.subagent_models.map((s) => "子代理 · " + s.name + " → " + s.provider + " / " + s.model),
    ].join("\n")
  }
  async function confirm() {
    if (!valid() || busy()) return
    error.set("")
    const phase = step()
    if (phase === "unlock") {
      allow.set(true)
      step.set("options")
      return
    }
    if (phase !== "copy" && (validation() || (sensitive() && !allow()))) return
    if (phase === "options" && extra()) {
      step.set("review")
      return
    }
    busy.set(true)
    props.writing?.(true)
    try {
      if (phase !== "copy") {
        const output = await props.exportShare(items, {
          addresses: addresses(),
          keys: keys(),
          values: values(),
          passphrase: password() || undefined,
        })
        if (!valid()) throw Error()
        erase()
        code = output
        // Anything beyond the basic metadata requires a separate user gesture after readback.
        if (phase === "review") {
          step.set("copy")
          return
        }
      }
      if (!code) throw Error()
      const receipt = await Clipboard.writeText(code)
      if (!alive) return
      if (receipt === "failed") throw Error()
      code = ""
      props.close(receipt === "written" ? "分享码已复制" : "已请求复制分享码")
    } catch {
      if (!alive) return
      code = ""
      lock()
      step.set("options")
      error.set("无法安全导出或复制分享码，请刷新后重试。")
    } finally {
      if (alive) {
        busy.set(false)
        props.writing?.(false)
      }
    }
  }
  const title = () =>
    step() === "unlock"
      ? "允许选择敏感项？"
      : step() === "review"
        ? "核对导出内容"
        : step() === "copy"
          ? "分享码已核对"
          : "导出配置"
  const action = () =>
    busy()
      ? "处理中…"
      : step() === "unlock"
        ? "允许逐项选择"
        : step() === "review"
          ? "生成分享码"
          : step() === "copy"
            ? "复制分享码"
            : extra()
              ? "下一步"
              : "导出并复制"
  return (
    <Modal
      title={title()}
      width={528}
      danger={step() === "unlock" || sensitive()}
      action={action()}
      cancel={cancel}
      disabled={!valid() || busy() || (step() === "options" && !!validation())}
      confirm={() => void confirm()}
    >
      <Scroll class="shrink" style={{ maxHeight: Math.max(80, windowSize().height - 206) }}>
        <View class="gap-3 px-1">
          <If when={!!error()}>
            <Text class="text-sm text-destructive" testID="export-error">
              {error()}
            </Text>
          </If>
          <If when={step() === "unlock"}>
            <Text class="text-sm leading-5 text-foreground">
              接收方取得分享码和口令后可以读取所选密钥及变量值。请仅分享给信任的人，并通过另一渠道发送口令。
            </Text>
            <Text class={hint}>{"口令将发给当前 Bamboo 服务 " + base + "。你还需要逐项选择要分享的内容。"}</Text>
          </If>
          <If when={step() === "options"}>
            <Text class={hint}>{"已选 " + inventoryRows(items).length + " 项。默认不含地址、密钥和变量值。"}</Text>
            <If when={eligible}>
              <ToggleRow
                id="export-secrets"
                title="允许逐项选择密钥和变量值"
                value={allow()}
                set={enable}
                disabled={busy()}
              />
            </If>
            <Each of={items.providers} key={(p) => p.id}>
              {(p) => (
                <View class="rounded-xl bg-muted p-3 gap-1">
                  <Text class="text-sm font-medium text-foreground">{p().id + " · " + p().type}</Text>
                  <If when={!!p().origin}>
                    <ToggleRow
                      id={"export-address-" + p().id}
                      title={"包含完整地址 · " + p().origin}
                      value={addresses().includes(p().id)}
                      set={(on) => addresses.set(toggle(addresses(), p().id, on))}
                      disabled={busy()}
                    />
                    <If when={addresses().includes(p().id)}>
                      <Text class={hint}>将包含配置中的完整路径。这里仅显示来源，请确认路径中没有凭据。</Text>
                    </If>
                  </If>
                  <If when={p().configured}>
                    <ToggleRow
                      id={"export-key-" + p().id}
                      title="包含此提供商的 API 密钥"
                      value={keys().includes(p().id)}
                      set={(on) => keys.set(toggle(keys(), p().id, on))}
                      disabled={!allow() || busy()}
                    />
                  </If>
                </View>
              )}
            </Each>
            <Each of={items.env} key={(e) => e.name}>
              {(e) => (
                <View class="rounded-xl bg-muted p-3 gap-1">
                  <Text class="text-sm font-medium text-foreground">
                    {e().name + " · " + (e().secret ? "密钥" : "普通变量")}
                  </Text>
                  <ToggleRow
                    id={"export-value-" + e().name}
                    title={e().has_value ? "包含变量值" : "未设置值，仅导出名称"}
                    value={values().includes(e().name)}
                    set={(on) => values.set(toggle(values(), e().name, on))}
                    disabled={!e().has_value || !allow() || busy()}
                  />
                </View>
              )}
            </Each>
            <Each of={items.scenarios}>
              {(r) => (
                <Text class="text-sm text-foreground">
                  {"任务场景 · " + r().name + " → " + r().provider + " / " + r().model}
                </Text>
              )}
            </Each>
            <Each of={items.subagent_models}>
              {(r) => (
                <Text class="text-sm text-foreground">
                  {"子代理 · " + r().name + " → " + r().provider + " / " + r().model}
                </Text>
              )}
            </Each>
            <Text class="text-sm font-medium text-foreground">
              {sensitive() ? "分享口令（必填）" : "分享口令（可选）"}
            </Text>
            <Input
              testID="export-pass"
              masked
              autoComplete="off"
              accessibilityLabel="分享口令"
              placeholder="12 至 1,024 字节"
              class={settingsField}
              value={password()}
              disabled={busy()}
              onChange={(e) => password.set(e.value)}
            />
            <If when={!!password() || !!repeat()}>
              <Input
                testID="export-repeat"
                masked
                autoComplete="off"
                accessibilityLabel="再次输入口令"
                placeholder="再次输入口令"
                class={settingsField}
                value={repeat()}
                disabled={busy()}
                onChange={(e) => repeat.set(e.value)}
              />
            </If>
            <If when={!!validation()}>
              <Text class={hint}>{validation()}</Text>
            </If>
          </If>
          <If when={step() === "review" || step() === "copy"}>
            <Text class={hint}>{"Bamboo 服务 · " + base}</Text>
            <Text class="text-sm leading-5 text-foreground">{summary()}</Text>
            <Text class={hint}>
              {step() === "copy"
                ? "Bamboo 返回的预览与选择一致。复制后，能访问系统剪贴板的应用可能读取分享码。取消将丢弃本次分享码。"
                : (password() ? "由当前 Bamboo 服务使用口令保护分享码。" : "未设置口令，收件人可直接读取。") +
                  "生成后需再次点击复制。"}
            </Text>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
