import { Button, Card } from "../lotus-kit"
import { cleanup, signal, View, Text, openUrl } from "nsh"
import {
  parsePolicy,
  publisherPayload,
  publisherChangeConfirmed,
  type PublisherPolicy,
  type PublisherPolicyChange,
  type OfficialPublisher,
} from "../../src/services/plugin/publisherValidation"
import { parseNpmSource, sameNpmSource } from "../../src/services/plugin/npmSource"
import { parseState, type MiniLMState } from "../../src/services/plugin/localModelValidation"
import { text } from "./preferences"
import { catalogDenied, get, loadCatalog } from "./CatalogService"
import { post, readBeforeChange, same, type Action, type Field, type Values } from "./CatalogActions"
import { ensure, unconfirmed, conflict } from "./ProviderAPI"

const publisherPath = "plugins/publishers"
const modelPath = "plugins/models/minilm"
const sources = { auto: "自动选择", npm: "npm", tencent: "腾讯云", npmmirror: "npmmirror", custom: "自定义" }
const readPolicy = async (base: string) => parsePolicy(await get(base, publisherPath))
const readModel = async (base: string) => parseState(await get(base, modelPath))
const status = (value: MiniLMState) => {
  switch (value.status) {
    case "ready":
      return text("model_ready")
    case "missing":
      return text("model_missing")
    case "invalid":
      return text("model_invalid")
    case "failed":
      return text(`model_error_${value.error ?? "internal"}`)
    case "downloading":
      return text("model_progress")
        .replace("{{v0}}", (value.received_bytes / 1e6).toFixed(1))
        .replace("{{v1}}", (value.total_bytes / 1e6).toFixed(1))
  }
}
function publisherAction(
  base: string,
  policy: PublisherPolicy,
  title: string,
  description: string,
  fields: Field[],
  getChange: (v: Values) => PublisherPolicyChange,
  publisher?: OfficialPublisher,
): Action {
  return {
    id: "policy",
    title,
    danger: true,
    fields,
    review(v) {
      const change = getChange(v)
      if (change.type === "set_npm_source")
        return (
          description +
          "\n" +
          (change.npm_source.source === "custom" ? change.npm_source.registry : sources[change.npm_source.source])
        )
      return (
        description +
        "\n" +
        (publisher ? [publisher] : policy.publishers)
          .map((p) => p.key.label + " · " + p.id + "\nEd25519  " + p.key.public_key)
          .join("\n")
      )
    },
    async apply(v, active) {
      const change = getChange(v)
      const latest = await readBeforeChange(readPolicy(base))
      ensure(active() && same(policy, latest), conflict)
      const body = publisherPayload(policy, change)
      // Some versions return an empty acknowledgement. Only a fresh signed-key inventory counts.
      await post(base, publisherPath, "POST", body).catch(error => {
        if (catalogDenied(error)) throw error
      })
      ensure(active(), unconfirmed)
      const fresh = await readPolicy(base)
      ensure(active() && publisherChangeConfirmed(policy, change, fresh), unconfirmed)
      return { page: await loadCatalog(base, "plugins"), notice: "已核对发布者与软件源配置。" }
    },
  }
}
function sourceEditor(base: string, policy: PublisherPolicy) {
  const current = policy.npm_source!
  return publisherAction(
    base,
    policy,
    "npm 软件源",
    "更改后将通过以下软件源下载 npm 插件：",
    [
      {
        key: "source",
        label: "软件源",
        options: Object.entries(sources).map(([value, label]) => ({ value, label })),
        value: current.source,
      },
      {
        key: "registry",
        label: "自定义 HTTPS 地址",
        value: current.source === "custom" ? current.registry : "",
        show: (v) => v.source === "custom",
      },
    ],
    (v) => {
      const source = parseNpmSource({ source: v.source, registry: v.registry })
      ensure(source, "请填写不含凭据、查询参数和片段的 HTTPS 软件源。")
      ensure(!sameNpmSource(source, current), "请修改当前软件源。")
      return { type: "set_npm_source", npm_source: source }
    },
  )
}
export function CatalogAdmin(props: { base: string; busy: boolean; choose: (action: Action) => void }) {
  const { base } = props
  const policy = signal<PublisherPolicy | null>(null),
    model = signal<MiniLMState | null>(null),
    error = signal(""),
    checking = signal(false)
  let alive = true,
    timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => {
    alive = false
    if (timer !== undefined) clearTimeout(timer)
  })
  const live = () => alive && props.base === base
  const disabled = () => props.busy || checking()
  function observe(value: MiniLMState, remaining = 120) {
    if (!live()) return
    model.set(value)
    if (timer !== undefined) clearTimeout(timer)
    if (value.status === "downloading" && remaining > 0)
      timer = setTimeout(() => {
        if (!live()) return
        if (disabled()) observe(value, remaining - 1)
        else void inspect("model", remaining - 1)
      }, 1500)
  }
  async function inspect(kind: "model" | "policy", remaining = 120) {
    if (disabled() || !live()) return
    checking.set(true)
    error.set("")
    try {
      if (kind === "model") observe(await readModel(base), remaining)
      else {
        const result = await readPolicy(base)
        if (live()) policy.set(result)
      }
    } catch {
      if (live()) {
        if (kind === "model") model.set(null)
        else policy.set(null)
        error.set(kind === "model" ? text("model_unavailable") : text("plugin_publishers_read_failed"))
      }
    } finally {
      if (live()) checking.set(false)
    }
  }
  function select(action: Action) {
    if (disabled()) return
    policy.set(null)
    props.choose(action)
  }
  function setMode() {
    const current = policy()!
    const previous = current.publisher_mode === "explicit"
    select(
      publisherAction(
        base,
        current,
        text("plugin_publishers_review"),
        text(previous ? "plugin_publishers_review_defaults" : "plugin_publishers_review_explicit"),
        [],
        () => ({ type: "set_mode", publisher_mode: previous ? "follow_defaults" : "explicit" }),
      ),
    )
  }
  function choose(publisher: OfficialPublisher, trust: boolean) {
    select(
      publisherAction(
        base,
        policy()!,
        text("plugin_publishers_review"),
        text(trust ? "plugin_publishers_review_trust" : "plugin_publishers_review_revoke"),
        [],
        () => ({ type: trust ? "trust" : "revoke", publisher_id: publisher.id }),
        publisher,
      ),
    )
  }
  function install() {
    const expected = model()
    if (!expected || disabled()) return
    props.choose({
      id: "minilm",
      title: text("model_install"),
      action: text("model_install"),
      fields: [],
      review: () => "将在当前 Bamboo 主机下载并安装 MiniLM（约 " + (expected.total_bytes / 1e6).toFixed(1) + " MB）。",
      async apply(_, active) {
        const latest = await readModel(base)
        ensure(
          live() && active() && same(latest, expected) && !["ready", "downloading"].includes(latest.status),
          conflict,
        )
        const result = parseState(await post(base, modelPath + "/install", "POST", undefined, 120000))
        ensure(live() && active(), unconfirmed)
        observe(result)
        return { page: await loadCatalog(base, "plugins"), notice: status(result) }
      },
    })
  }
  return (
    <View class="gap-3">
      <View class="flex-row flex-wrap gap-2">
        <Button
          compact
          id="publishers"
          label={text("plugin_publishers_title")}
          disabled={disabled()}
          onPress={() => void inspect("policy")}
        />
        <Button
          compact
          id="model-status"
          label={text("plugin_local_models")}
          disabled={disabled()}
          onPress={() => void inspect("model")}
        />
      </View>
      <If when={!!error()}>
        <Text class="text-sm text-destructive">{error()}</Text>
      </If>
      <If when={!!policy()}>
        <Card>
          <Text class="text-sm font-semibold text-foreground">
            {text(policy()?.publisher_mode === "explicit" ? "plugin_publishers_explicit" : "plugin_publishers_follow")}
          </Text>
          <If when={policy()?.enforcement === "off"}>
            <Text class="text-xs text-destructive">{text("plugin_publishers_off")}</Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <Button
              compact
              id="publishers-mode"
              label={text(
                policy()?.publisher_mode === "explicit"
                  ? "plugin_publishers_use_defaults"
                  : "plugin_publishers_use_explicit",
              )}
              disabled={disabled()}
              onPress={setMode}
            />
            <If when={!!policy()?.npm_source}>
              <Button
                compact
                id="publishers-source"
                label={"npm · " + sources[policy()?.npm_source?.source ?? "auto"]}
                disabled={disabled()}
                onPress={() => select(sourceEditor(base, policy()!))}
              />
            </If>
            <Button
              id="publishers-collapse"
              compact
              label="收起"
              disabled={disabled()}
              onPress={() => policy.set(null)}
            />
          </View>
          <Each of={policy()?.publishers ?? []} key={(p) => p.id}>
            {(p) => (
              <View class="gap-2">
                <Text class="text-sm text-foreground">
                  {p().key.label +
                    " · " +
                    text(
                      p().trusted
                        ? "plugin_publishers_trusted"
                        : p().revoked
                          ? "plugin_publishers_revoked"
                          : "plugin_publishers_untrusted",
                    )}
                </Text>
                <Text class="text-xs text-muted-foreground">{p().key.public_key}</Text>
                <View class="flex-row gap-2">
                  <If when={!p().trusted}>
                    <Button
                      id={"trust-" + p().id}
                      compact
                      disabled={disabled()}
                      label={text("plugin_publishers_trust")}
                      onPress={() => choose(p(), true)}
                    />
                  </If>
                  <If when={!p().revoked}>
                    <Button
                      id={"revoke-" + p().id}
                      compact
                      disabled={disabled()}
                      label={text("plugin_publishers_revoke")}
                      onPress={() => choose(p(), false)}
                    />
                  </If>
                </View>
              </View>
            )}
          </Each>
        </Card>
      </If>
      <If when={!!model()}>
        <Card gap={2}>
          <Text class="text-sm font-semibold text-foreground">{text("model_minilm_title")}</Text>
          <Text class="text-xs text-muted-foreground">{text("model_minilm_description")}</Text>
          <Text testID="model-summary" class="text-sm text-foreground">
            {model() ? status(model()!) : ""}
          </Text>
          <View class="flex-row flex-wrap gap-2">
            <If when={model()?.status !== "ready" && model()?.status !== "downloading"}>
              <Button
                id="model-install"
                compact
                disabled={disabled()}
                label={text(model()?.status === "missing" ? "model_install" : "model_reinstall")}
                onPress={install}
              />
            </If>
            <Button
              id="model-release"
              compact
              label={text("model_release_details")}
              onPress={() =>
                void openUrl("https://github.com/bigduu/Bamboo-agent/releases/tag/model-minilm-zh-en-v1").catch(() => {
                  if (live()) error.set("无法打开发行说明。")
                })
              }
            />
            <Button
              id="model-collapse"
              compact
              label="收起"
              disabled={disabled()}
              onPress={() => {
                if (timer !== undefined) clearTimeout(timer)
                model.set(null)
              }}
            />
          </View>
        </Card>
      </If>
    </View>
  )
}
