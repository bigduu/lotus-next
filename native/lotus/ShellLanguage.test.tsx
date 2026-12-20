import { expect, open, test } from "nsh/test"
import { APP_LOCALE_NATIVE_NAMES, type AppLocale } from "../../src/shared/i18n/localeOptions"

const origin = "http://127.0.0.1:19325"
const api = origin + "/api/v1/"
const sample = "Atlas · $& {{title}}"
const rows = [
  {
    id: "fixture",
    title: sample,
    kind: "root",
    project_id: null,
    parent_session_id: null,
    pinned: false,
    message_count: 2,
    created_at: "2026-04-19T12:00:00Z",
    is_running: false,
    activity: "idle",
  },
]
async function start() {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1440,
    height: 980,
    storage: { "lotus.backend": origin },
    network: {
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: rows, total: rows.length } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [api + "bootstrap"]: {
        body: {
          schema_version: 1,
          server: { product: "bamboo" },
          api: { canonical_base_path: "/api/v1" },
          auth: { policy: "open", request_state: "local_bypass", password_enabled: false, device_auth_enabled: false },
        },
      },
      [api + "bamboo/settings/provider-instances"]: { body: { instances: [] } },
      [api + "bamboo/permission/default-session-mode"]: { body: { mode: "default", revision: 1 } },
      [api + "bamboo/permission/ask-rules"]: { body: { rules: ["Bash(secret-pattern)"], revision: 1 } },
    },
  })
  await app.waitFor("id:session-fixture")
  return app
}

const cases: [AppLocale, string, string, string, string, string, string][] = [
  ["en-US", "System Settings", "Appearance", "Recent", "Rename", "Approval policy", "Skills and prompts"],
  ["zh-TW", "系統設定", "外觀", "最近", "重新命名", "審批政策", "技能與提示詞"],
  ["ja-JP", "システム設定", "外観", "最近", "名前を変更", "承認ポリシー", "スキルとプロンプト"],
  [
    "fr-FR",
    "Paramètres système",
    "Apparence",
    "Récents",
    "Renommer",
    "Politique d’approbation",
    "Compétences et prompts",
  ],
  ["hi-IN", "सिस्टम सेटिंग", "दिखावट", "हाल के", "नाम बदलें", "मंज़ूरी की नीति", "कौशल और प्रॉम्प्ट"],
  ["zh-CN", "系统设置", "外观", "最近", "重命名", "审批策略", "技能与提示词"],
]
test("switching between six languages updates the open settings page, commands, sidebar and row menus", async () => {
  const app = await start()
  for (const [locale, title, appearance, recent, rename, policy, command] of cases) {
    await app.press("id:settings")
    await app.waitFor("id:language")
    await app.press("id:language")
    await app.press("role:option[" + APP_LOCALE_NATIVE_NAMES[locale] + "]")
    await app.waitFor("text:" + title)
    await app.waitFor("text:" + appearance)
    await app.press("id:tab-permissions")
    await app.waitFor("id:catalog-mode")
    await app.waitFor("text:" + policy)
    expect(app.texts().join("").includes("secret-pattern")).toBe(false)
    await app.press("id:settings-back")
    await app.waitFor("text:" + recent)
    await app.press("id:open-palette")
    await app.waitFor("text:" + command)
    await app.press("id:close-command")
    await app.press("id:more-fixture")
    await app.waitFor("text:" + rename)
    await app.press("id:actions-fixture-delete")
    await app.waitFor("id:confirm")
    expect(app.texts().join("").includes(sample)).toBe(true)
    await app.press("id:cancel")
    await app.waitFor("text:" + sample)
  }
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
}, 90000)
