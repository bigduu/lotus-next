import {
  notificationMutation,
  parseNotificationConfigEnvelope,
  type NotificationConfigEnvelope,
  type CredentialChange,
} from "../../src/services/notification/notificationContract"
import { bool, post, required, same, type Values, type Field } from "./CatalogActions"
import { ensure, SettingError, unconfirmed } from "./ProviderAPI"
import type { RuntimeCommand } from "./RuntimeFabric"
import { request } from "./BambooSession"

export const channelPath = "bamboo/config/notifications"
export function readChannels(value: unknown) {
  try {
    return parseNotificationConfigEnvelope(value)
  } catch {
    return undefined
  }
}
export function channelCommands(
  base: string,
  prior: NotificationConfigEnvelope | undefined,
  active: () => boolean,
): RuntimeCommand[] {
  if (!prior) return []
  const { desktop, bark, ntfy } = prior.data
  const fields: Field[] = [
    {
      key: "desktop",
      label: "桌面通知",
      value: desktop.enabled === null ? "auto" : desktop.enabled ? "on" : "off",
      options: [
        { value: "auto", label: "自动" },
        { value: "on", label: "开启" },
        { value: "off", label: "关闭" },
      ],
    },
  ]
  for (const key of ["ntfy", "bark"] as const) {
    const value = prior.data[key],
      name = key === "ntfy" ? "ntfy" : "Bark"
    fields.push(bool(key, name, value.enabled), { key: key + "-url", label: name + " 服务地址", value: value.baseUrl })
    if (key === "ntfy") fields.push({ key: "topic", label: "ntfy 主题", value: ntfy.topic })
    fields.push(
      {
        key: key + "-credential",
        label: name + " 凭据",
        value: "keep",
        options: [
          { value: "keep", label: value.credential.configured ? "保留已配置的凭据" : "不设置" },
          { value: "replace", label: "替换" },
          ...(value.credential.configured ? [{ value: "clear", label: "清除" }] : []),
        ],
      },
      {
        key: key + "-secret",
        label: key === "ntfy" ? "访问令牌" : "设备密钥",
        masked: true,
        show: (v) => v[key + "-credential"] === "replace",
      },
    )
  }
  function prepare(v: Values) {
    function build(key: "ntfy" | "bark", fallback: string) {
      const before = prior!.data[key]
      const base_url = v[key + "-url"].trim() || fallback
      const action = v[key + "-credential"]
      ensure(action === "keep" || action === "clear" || action === "replace")
      ensure(
        action !== "keep" || !before.credential.configured || before.baseUrl === base_url,
        "更改服务地址时请替换或清除原有凭据。",
      )
      const credential_change: CredentialChange =
        action === "replace" ? { action, value: required(v[key + "-secret"], "凭据") } : { action }
      return { enabled: v[key] === "yes", base_url, credential_change }
    }
    try {
      const data = {
        desktop: { enabled: v.desktop === "auto" ? null : v.desktop === "on" },
        ntfy: { ...build("ntfy", "https://ntfy.sh"), topic: v.topic.trim() },
        bark: build("bark", "https://api.day.app"),
      }
      ensure(!data.ntfy.enabled || data.ntfy.topic, "启用 ntfy 时请填写主题。")
      ensure(
        !data.bark.enabled ||
          data.bark.credential_change.action === "replace" ||
          (bark.credential.configured && data.bark.credential_change.action === "keep"),
        "启用 Bark 时请设置设备密钥。",
      )
      return notificationMutation(prior!, data)
    } catch (error) {
      if (error instanceof SettingError) throw error
      throw new SettingError("请检查地址、主题和凭据格式。")
    }
  }
  const edit: RuntimeCommand = {
    id: "edit",
    title: "编辑渠道",
    fields,
    danger: true,
    review(v) {
      const { data } = prepare(v).body
      const destinations = [
        data.ntfy.enabled ? data.ntfy.base_url : "",
        data.bark.enabled ? data.bark.base_url : "",
      ].filter(Boolean)
      return (
        "保存通知设置，替换或清除的凭据无法恢复。" +
        (destinations.length ? "后续通知会发送至 " + destinations.join("、") + "。" : "")
      )
    },
    async apply(v) {
      const { body, verify } = prepare(v)
      const result = verify(await post(base, channelPath, "PUT", body))
      return (next) => next.channels?.revision === result.revision && same(next.channels.data, result.data)
    },
  }
  const test: RuntimeCommand = {
    id: "test",
    title: "测试渠道",
    action: "发送",
    fields: [],
    danger: true,
    review: () => "Bamboo 将向已启用的通知渠道发送测试消息，可能触达其他订阅人。",
    async apply() {
      const fresh = readChannels(await (await request(base + "/api/v1/" + channelPath)).json())
      ensure(
        active() &&
          fresh &&
          fresh.revision === prior!.revision &&
          fresh.credentialRevision === prior!.credentialRevision &&
          same(fresh.data, prior!.data),
      )
      const result = await post(base, "notifications/test", "POST")
      ensure(Array.isArray(result.attempted) && result.attempted.every((v) => typeof v === "string"), unconfirmed)
      const count = result.attempted.length
      test.notice = "已尝试发送至 " + count + " 个通知渠道，请查看接收端。"
      return (next) => next.channels?.revision === prior!.revision
    },
  }
  return [edit, test]
}
