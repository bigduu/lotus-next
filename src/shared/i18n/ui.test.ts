import { afterEach, describe, expect, it, vi } from "vitest"
import i18n, { changeLocale, i18nReady } from "./runtime"
import { APP_LOCALE_STORAGE_KEY, resolveInitialLocale, SUPPORTED_APP_LOCALES } from "./types"
import { uiText, uiList } from "./text"
import { uiEnUs } from "./resources/ui-en-US"
import { uiZhCn } from "./resources/ui-zh-CN"
import { groupChats } from "@/lib/groupChats"
import { describeRunFailure } from "@/lib/runFailureGuidance"
import { WEEKDAY_OPTIONS } from "@/lib/settings/scheduleModel"
import { TASK_TEMPLATES } from "@/lib/taskTemplates"

const placeholders = (value: string) => [...value.matchAll(/{{\s*([^},]+)[^}]*}}/g)].map((match) => match[1]).sort()

afterEach(() => vi.restoreAllMocks())

describe("English UI localization", () => {
  it.each([
    ["en-US", "Subagents", "Awaiting approval", "Messages", "Team usage & contributions"],
    ["zh-CN", "子代理", "待授权", "消息记录", "团队用量与贡献"],
    ["zh-TW", "子代理", "待授權", "訊息記錄", "團隊用量與貢獻"],
    ["ja-JP", "サブエージェント", "承認待ち", "メッセージ", "チームの使用量と貢献"],
    ["fr-FR", "Sous-agents", "À approuver", "Messages", "Utilisation et contributions"],
    ["hi-IN", "उप-एजेंट", "मंज़ूरी बाकी", "संदेश", "टीम का उपयोग और योगदान"],
  ] as const)("localizes the subagent workspace and preserves history counts in %s", async (locale, title, pending, messages, team) => {
    await changeLocale(locale)
    expect(uiText("subagent_workbench_tab")).toBe(title)
    expect(uiText("subagent_count", { count: 5 })).toBe(title + " · 5")
    expect(uiText("subagent_pending_approval")).toBe(pending)
    expect(uiText("subagent_messages")).toBe(messages)
    expect(uiText("team_usage")).toBe(team)
    expect(uiText("cleared_session_subagents", { count: 2 })).toContain("2")
    expect(uiText("subagent_open_conversation", { title: "検証 / A" })).toContain("検証 / A")
    for (const key of ["subagent_delegation", "subagent_other_records", "subagent_other_states", "subagent_status_help", "team_members", "child_tool_elapsed", "subagent_finished_page", "team_coverage"] as const) {
      expect(placeholders(uiText(key)), key).toEqual(placeholders(uiEnUs[key]))
    }
  })

  it("keeps every UI key and interpolation present in both base locales", () => {
    expect(Object.keys(uiEnUs).sort()).toEqual(Object.keys(uiZhCn).sort())
    for (const key of Object.keys(uiEnUs) as Array<keyof typeof uiEnUs>) {
      expect(uiEnUs[key].trim(), key).not.toBe("")
      expect(placeholders(uiEnUs[key]), key).toEqual(placeholders(uiZhCn[key]))
    }
  })

  it.each([
    ["en-US", "Could not load content: Image viewing area"],
    ["zh-CN", "加载内容失败:图片查看区"],
    ["zh-TW", "無法載入「圖片檢視區」。"],
    ["ja-JP", "「画像表示領域」を読み込めませんでした。"],
    ["fr-FR", "Impossible de charger « Zone de visualisation de l’image »."],
    ["hi-IN", "“चित्र देखने का क्षेत्र” लोड नहीं हो सका।"],
  ] as const)("localizes the image viewer download failure in %s", async (locale, expected) => {
    await changeLocale(locale)
    expect(uiText("could_not_load_content_1df3cf32", { v0: uiText("image_preview_viewport") })).toBe(expected)
  })

  it.each([
    ["en-US", "Sessions", "Tickets", "New Session"],
    ["zh-CN", "会话", "工单", "新建会话"],
    ["zh-TW", "對話", "工單", "新增對話"],
    ["ja-JP", "セッション", "チケット", "新規セッション"],
    ["fr-FR", "Sessions", "Tickets", "Nouvelle session"],
    ["hi-IN", "सत्र", "टिकट", "नया सत्र"],
  ] as const)("distinguishes sessions and tickets in both entry points in %s", async (locale, sessions, tickets, create) => {
    await changeLocale(locale)
    expect(uiText("sessions_c980de33")).toBe(sessions)
    expect(uiText("supervisor_sessions_title")).toBe(sessions)
    expect(uiText("new_session_58e21b87")).toBe(create)
    expect(uiText("supervisor_work_tab")).toBe(tickets)
    expect(uiText("project_work_title")).toBe(tickets)
    expect(uiText("project_work_open_board", { project: "Zenith" })).toContain("Zenith")
    expect(uiText("assignment_health_executor")).not.toContain("Worker")
    expect(uiText("work_execution_worker_session")).not.toContain("Worker")
    expect(uiText("owner_ticket_title")).not.toBe(tickets)
    expect(uiText("work_execution_session")).not.toContain("Worker")
  })

  it.each([
    ["en-US", "Quick task", "Move to category…", "Uncategorized"],
    ["zh-CN", "快速任务", "移动到分类…", "未分类"],
    ["zh-TW", "快速任務", "移至分類…", "未分類"],
    ["ja-JP", "クイックタスク", "カテゴリーに移動…", "未分類"],
    ["fr-FR", "Tâche rapide", "Déplacer vers une catégorie…", "Sans catégorie"],
    ["hi-IN", "त्वरित कार्य", "श्रेणी में ले जाएँ…", "बिना श्रेणी"],
  ] as const)("localizes quick tasks and session categories in %s", async (locale, task, move, none) => {
    await changeLocale(locale)
    expect(uiText("quick_task")).toBe(task)
    expect(uiText("category_move")).toBe(move)
    expect(uiText("project_category_none")).toBe(none)
    const name = "Support & 調査 / __new__"
    const project = "Zenith *"
    expect(uiText("quick_classified", { name })).toContain(name)
    expect(uiText("category_drag_preview", { project, name })).toContain(`${project} / ${name}`)
    expect(uiText("project_category_count", { total: 205 })).toContain("205")
    const keys = [
      "close_3fd47edc", "sidebar_session_drag_hint", "sidebar_cross_project_drop_unavailable", "new_session_c57c30bc",
      "project_browse_categories", "quick_moved", "quick_open", "quick_task", "quick_start", "quick_project",
      "quick_category", "quick_auto", "quick_classifying", "quick_creating", "quick_classified", "quick_unclassified",
      "quick_mode_failed", "quick_check_creation", "quick_creation_failed", "quick_category_invalid", "quick_request_changed",
      "quick_choose_project", "quick_in_category", "quick_unavailable", "category_drag_current", "category_drag_hint",
      "category_drag_preview", "category_move", "category_new", "category_name", "category_rules", "category_moved",
      "category_undo", "category_undone", "category_view", "category_conflict", "category_save_failed", "project_category",
      "project_category_search", "project_category_all", "project_category_none", "project_category_count",
      "project_category_loading", "project_category_empty", "project_category_session_gone", "project_category_error",
      "project_category_unsupported", "project_category_matches", "picker_search_projects", "picker_show_more",
      "no_matching_options_e4a57cc0", "project_actions_4bc7fa27", "session_actions_e6f6d875", "retry_b8784c8d",
      "save_a3030bf8", "saving_ff509c9b", "unassigned_52496e5a", "unknown_project_9714067d",
    ] as const
    for (const key of keys) {
      const translated = i18n.getResource(locale, "translation", `ui.${key}`)
      expect(translated, key).toEqual(expect.any(String))
      // These two short drag labels use the same characters in both Chinese scripts.
      if (locale === "zh-TW" && key !== "category_drag_current" && key !== "category_drag_preview") {
        expect(translated, key).not.toBe(uiZhCn[key])
      }
      expect(placeholders(translated), key).toEqual(placeholders(uiEnUs[key]))
      if (locale !== "en-US") expect(translated, key).not.toBe(uiEnUs[key])
    }
  })

  it.each(SUPPORTED_APP_LOCALES)("localizes cache diagnostics and the call count in %s", async locale => {
    await changeLocale(locale)
    const keys = (Object.keys(uiEnUs) as Array<keyof typeof uiEnUs>).filter(key => key.startsWith("cache_diag_"))
    expect(keys).toContain("cache_diag_title")
    for (const key of keys) {
      const translated = i18n.getResource(locale, "translation", `ui.${key}`)
      expect(translated, key).toEqual(expect.any(String))
      expect(placeholders(translated), key).toEqual(placeholders(uiEnUs[key]))
      if (locale !== "en-US") expect(translated, key).not.toBe(uiEnUs[key])
    }
    expect(uiText("cache_diag_recent", { total: 27 })).toContain("27")
  })

  it("keeps guest guidance and local role presets usable in every supported locale", async () => {
    for (const locale of SUPPORTED_APP_LOCALES) {
      await changeLocale(locale)
      expect(uiText("discussion_guest_local_hint")).toContain(uiText("discussion_add_local_agent"))
      const instructions = uiText("discussion_guest_agent_instructions", { v0: "[link]" })
      expect(instructions).toContain("[link]")
      expect(instructions).toContain("Accept: text/markdown")
      const roles = ["implementer", "reviewer", "researcher"] as const
      const labels = roles.map(role => uiText(`discussion_preset_${role}`))
      expect(new Set([...labels, uiText("discussion_preset_custom")]).size).toBe(4)
      for (const role of roles) {
        const value = uiText(`discussion_preset_${role}_role`)
        expect(value.trim()).not.toBe("")
        expect(new TextEncoder().encode(value).length).toBeLessThanOrEqual(512)
        if (locale !== "en-US") expect(value).not.toBe(uiEnUs[`discussion_preset_${role}_role`])
      }
    }
  })

  it("localizes startup recovery in every supported language", async () => {
    const keys = ["startup_failed", "startup_recovery_hint", "startup_reload", "startup_reset_layout", "startup_reset_failed"] as const
    for (const locale of SUPPORTED_APP_LOCALES) {
      await changeLocale(locale)
      for (const key of keys) {
        expect(uiText(key), locale).toBeTruthy()
        if (locale !== "en-US") expect(uiText(key), locale).not.toBe(uiEnUs[key])
      }
    }
  })

  it("localizes model discovery guidance in every supported locale", async () => {
    const keys = [
      "provider_discovery_authentication",
      "provider_discovery_endpoint",
      "provider_discovery_network",
      "provider_discovery_unknown",
    ] as const
    for (const locale of SUPPORTED_APP_LOCALES) {
      await changeLocale(locale)
      const guidance = keys.map((key) => uiText(key))
      expect(new Set(guidance).size, locale).toBe(keys.length)
      const combined = uiText("provider_discovery_instance_saved", { guidance: guidance[0] })
      expect(combined, locale).toContain(guidance[0])
      expect(combined, locale).not.toBe(guidance[0])
      if (locale !== "en-US") {
        for (const [index, key] of keys.entries()) {
          expect(guidance[index], locale).not.toBe(uiEnUs[key])
        }
        expect(combined, locale).not.toBe(uiEnUs.provider_discovery_instance_saved.replace("{{guidance}}", guidance[0]))
      }
    }
  })

  it("localizes acknowledged fork recovery in every supported locale", async () => {
    const keys = ["session_fork_created_not_opened", "session_fork_retry_open", "session_fork_opening"] as const
    for (const locale of SUPPORTED_APP_LOCALES) {
      await changeLocale(locale)
      for (const key of keys) {
        const value = i18n.getResource(locale, "translation", `ui.${key}`)
        expect(value, locale).toEqual(expect.any(String))
        if (locale !== "en-US") expect(value, locale).not.toBe(uiEnUs[key])
      }
    }
  })

  it("uses saved preference before browser language and defaults to English", () => {
    const language = vi.spyOn(window.navigator, "language", "get")
    for (const [browser, expected] of [["en-GB", "en-US"], ["zh-Hans", "zh-CN"], ["zh-HK", "zh-TW"], ["de-DE", "en-US"]]) {
      language.mockReturnValue(browser)
      localStorage.removeItem(APP_LOCALE_STORAGE_KEY)
      expect(resolveInitialLocale()).toBe(expected)
    }
    localStorage.setItem(APP_LOCALE_STORAGE_KEY, "en-US")
    language.mockReturnValue("zh-CN")
    expect(resolveInitialLocale()).toBe("en-US")
    localStorage.setItem(APP_LOCALE_STORAGE_KEY, "invalid")
    expect(resolveInitialLocale()).toBe("zh-CN")
  })

  it("persists a selection for the next startup and updates document language", async () => {
    await changeLocale("en-US", { persist: true })
    expect(localStorage.getItem(APP_LOCALE_STORAGE_KEY)).toBe("en-US")
    expect(resolveInitialLocale()).toBe("en-US")
    expect(document.documentElement.lang).toBe("en-US")
    await changeLocale("zh-CN", { persist: true })
    expect(uiText("language_label")).toBe("语言")
    expect(resolveInitialLocale()).toBe("zh-CN")
    expect(document.documentElement.lang).toBe("zh-CN")
  })

  it("keeps switching usable when preference storage throws", async () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new DOMException("Blocked") })
    await expect(changeLocale("en-US", { persist: true })).resolves.toBeUndefined()
    expect(uiText("language_label")).toBe("Language")
  })

  it("lets the latest lazy selection win", async () => {
    await Promise.all([changeLocale("fr-FR", { persist: true }), changeLocale("en-US", { persist: true })])
    expect(i18n.language).toBe("en-US")
    expect(localStorage.getItem(APP_LOCALE_STORAGE_KEY)).toBe("en-US")
  })

  it("falls back to English for a missing Chinese key", async () => {
    await i18nReady
    i18n.addResource("en-US", "translation", "localeTest.fallback", "English fallback")
    await changeLocale("zh-CN")
    expect(i18n.t("localeTest.fallback")).toBe("English fallback")
  })

  it("handles English plurals, interpolates names verbatim and formats calendar groups", async () => {
    await changeLocale("en-US")
    expect(uiText("enable_action")).toBe("Enable")
    expect(uiText("enabled_f4f0ead1")).toBe("Enabled")
    expect(uiText("root_session_label")).toBe("Root session")
    expect(uiText("pinned_section")).toBe("Pinned")
    expect(uiText("pin_173f88d2")).toBe("Pin")
    expect(groupChats([{ id: "pinned", pinned: true, createdAt: 1 }] as Parameters<typeof groupChats>[0], new Date())[0].label).toBe("Pinned")
    expect(uiText("goal_set_action")).toBe("Set")
    expect(uiList(["Bash", "write_file"])).toBe("Bash, write_file")
    expect(uiText("sessions_4e5cc041", { count: 1, v0: "1" })).toBe("1 session")
    expect(uiText("sessions_4e5cc041", { count: 2, v0: "2" })).toBe("2 sessions")
    expect(uiText("approval_rule_example")).not.toMatch(/[、。]/)
    expect(uiText("reasoning_none")).toBe("None")
    expect(uiText("close_3fd47edc")).toBe("Close")
    expect(uiText("apply_63c73c47")).toBe("Application")
    expect(uiText("delete_schedule_confirmation", { name: "Nightly 用户 build" })).toBe("Delete “Nightly 用户 build”?")
    expect(uiText("project_sessions", { count: 1 })).toBe("1 session")
    expect(uiText("project_sessions", { count: 2 })).toBe("2 sessions")
    expect(uiText("tool_calls_bdfa142a", { v0: 1, count: 1 })).toBe("1 tool call")
    const title = "用户 <script>{{name}}</script>"
    expect(uiText("delete_session_description", { title })).toContain(title)
    const groups = groupChats([{ id: "date", createdAt: new Date("2026-07-06T12:00:00").getTime() }] as Parameters<typeof groupChats>[0], new Date("2026-07-10T12:00:00"))
    expect(groups[0].label).toBe("July 6")
    await changeLocale("zh-CN")
    expect(groups[0].key).toBe("2026-07-06")
    expect(groupChats([{ id: "date", createdAt: new Date("2026-07-06T12:00:00").getTime() }] as Parameters<typeof groupChats>[0], new Date("2026-07-10T12:00:00"))[0].label).toBe("7月6日")
  })

  it("localizes every editable template at selection time and keeps model instructions stable", async () => {
    await changeLocale("zh-CN")
    const simplified = TASK_TEMPLATES.map(({ prefill }) => prefill)
    await changeLocale("en-US")
    const english = TASK_TEMPLATES.map(({ title, description, prefill, taskPrompt }) => ({ title, description, prefill, taskPrompt }))
    for (const locale of SUPPORTED_APP_LOCALES) {
      await changeLocale(locale)
      const drafts = new Set<string>()
      for (const [index, template] of TASK_TEMPLATES.entries()) {
        const source = english[index]!
        const context = `${locale} / ${template.id}`
        expect(template.taskPrompt, context).toBe(source.taskPrompt)
        if (template.id === "blank") {
          expect(template.prefill, context).toBe("")
          expect(template.taskPrompt, context).toBeUndefined()
          continue
        }
        if (locale === "zh-TW") expect(template.prefill, context).not.toBe(simplified[index])
        expect(template.prefill.trim(), context).not.toBe("")
        expect(drafts.has(template.prefill), context).toBe(false)
        drafts.add(template.prefill)
        for (const key of ["prefill", "title", "description"] as const) {
          expect(template[key], context).not.toMatch(/^ui\./)
          if (locale !== "en-US") expect(template[key], context).not.toBe(source[key])
        }
      }
    }
  })

  it("updates shared labels without translating model prompts or backend diagnostics", async () => {
    const prompt = TASK_TEMPLATES.find((item) => item.taskPrompt)?.taskPrompt
    const diagnostic = "HTTP 429: 后端原始消息; request_id=abc"
    await changeLocale("en-US")
    expect(WEEKDAY_OPTIONS[0].label).toBe("Mon")
    expect(describeRunFailure(diagnostic)?.title).toBe("Model service rate limited")
    expect(diagnostic).toBe("HTTP 429: 后端原始消息; request_id=abc")
    await changeLocale("zh-CN")
    expect(WEEKDAY_OPTIONS[0].label).toBe("一")
    expect(TASK_TEMPLATES.find((item) => item.taskPrompt)?.taskPrompt).toBe(prompt)
  })

  it.each([
    ["en-US", "Add provider", "Edit “Relay”"],
    ["zh-CN", "新增提供方", "编辑“Relay”"],
    ["zh-TW", "新增提供方", "編輯「Relay」"],
    ["ja-JP", "プロバイダーを追加", "「Relay」を編集"],
    ["fr-FR", "Ajouter un fournisseur", "Modifier « Relay »"],
    ["hi-IN", "प्रोवाइडर जोड़ें", "“Relay” में बदलाव करें"],
  ] as const)("names the inline provider editors in %s", async (locale, add, edit) => {
    await changeLocale(locale)
    expect(uiText("provider_editor_add_heading")).toBe(add)
    expect(uiText("provider_editor_edit_heading", { name: "Relay" })).toBe(edit)
  })

  it.each([
    ["en-US", "Use policy", "Forced only", "Skip prompts"],
    ["zh-CN", "按需确认", "仅强制确认", "不再询问"],
    ["zh-TW", "按需確認", "僅強制確認", "不再詢問"],
    ["ja-JP", "既定", "通常の承認を省略", "自動"],
    ["fr-FR", "Par défaut", "Ignorer les demandes courantes", "Automatique"],
    ["hi-IN", "डिफ़ॉल्ट", "सामान्य अनुरोध छोड़ें", "स्वचालित"],
  ] as const)("localizes Settings permission modes and rules in %s", async (locale, defaultMode, bypass, auto) => {
    await changeLocale(locale)
    expect(uiText("settings_permission_mode_default")).toBe(defaultMode)
    expect(uiText("settings_permission_mode_bypass")).toBe(bypass)
    expect(uiText("settings_permission_mode_auto")).toBe(auto)
    for (const key of [
      "settings_hint_permissions",
      "default_permissions_for_new_sessions_5ac6c44c",
      "permission_scope_next",
      "permission_scope_session",
      "permission_scope_supervisor",
      "settings_permission_default_effect",
      "settings_permission_bypass_effect",
      "settings_permission_auto_effect",
      "settings_permission_rule_count",
      "settings_permission_no_additional_rules",
      "approval_rule_example",
    ] as const) {
      const copy = i18n.getResource(locale, "translation", `ui.${key}`)
      expect(copy).toEqual(expect.any(String))
      if (locale !== "en-US") expect(copy).not.toBe(uiEnUs[key])
      if (locale === "zh-TW") expect(copy).not.toBe(uiZhCn[key])
      expect(placeholders(copy), key).toEqual(placeholders(uiEnUs[key]))
    }
  })

  it.each([
    ["en-US", "Enable debug", "Enabled", "Disabled", "Skill state saved", "Failed to save skill state"],
    ["zh-CN", "启用 debug", "已启用", "已禁用", "技能状态已保存", "保存技能状态失败"],
    ["zh-TW", "啟用 debug", "已啟用", "已停用", "已儲存技能狀態", "無法儲存技能狀態"],
    ["ja-JP", "debug を有効にする", "有効", "無効", "スキルの状態を保存しました", "スキルの状態を保存できませんでした"],
    ["fr-FR", "Activer debug", "Activée", "Désactivée", "État de la compétence enregistré", "Impossible d’enregistrer l’état de la compétence"],
    ["hi-IN", "debug को सक्षम करें", "सक्षम", "अक्षम", "स्किल की स्थिति सहेज दी गई", "स्किल की स्थिति सहेजी नहीं जा सकी"],
  ] as const)("localizes skill names, states and save feedback in %s", async (locale, name, enabled, disabled, saved, failed) => {
    await changeLocale(locale)
    expect(uiText("enable_57077dfa", { v0: "debug" })).toBe(name)
    expect(uiText("skill_state_enabled")).toBe(enabled)
    expect(uiText("skill_state_disabled")).toBe(disabled)
    expect(uiText("skill_state_saved")).toBe(saved)
    expect(uiText("failed_to_save_skill_state_369d373b")).toBe(failed)
  })

  it.each([
    ["en-US", "Data unavailable", "Showing previously loaded data", "Last updated"],
    ["zh-CN", "数据暂不可用", "显示此前加载的数据", "上次更新"],
    ["zh-TW", "資料暫時無法取得", "顯示先前載入的資料", "上次更新"],
    ["ja-JP", "データを取得できません", "以前に読み込んだデータを表示しています", "最終更新"],
    ["fr-FR", "Données indisponibles", "Affichage des données chargées précédemment", "Dernière mise à jour"],
    ["hi-IN", "डेटा उपलब्ध नहीं है", "पहले लोड किया गया डेटा दिखाया जा रहा है", "अंतिम अपडेट"],
  ] as const)("localizes Metrics refresh states and timestamp in %s", async (locale, unavailable, stale, updated) => {
    await changeLocale(locale)
    expect(uiText("metrics_data_unavailable")).toBe(unavailable)
    expect(uiText("metrics_showing_previous_data")).toBe(stale)
    expect(uiText("last_updated_5d5c7605", { v0: "12:00" })).toBe(` · ${updated} 12:00`)
  })

  it.each([
    ["en-US", "Unsaved draft", "Saved, window unverified", "Current effective window 72K", "Safety margin (tokens)"],
    ["zh-CN", "未保存的草稿", "已保存，容量待确认", "当前容量 72K", "预留空间（Token）"],
    ["zh-TW", "未儲存的草稿", "已儲存，視窗待確認", "目前生效的視窗 72K", "安全餘量（Token）"],
    ["ja-JP", "未保存の下書き", "保存済み・ウィンドウ未確認", "現在の有効ウィンドウ 72K", "安全マージン（トークン）"],
    ["fr-FR", "Brouillon non enregistré", "Enregistré, fenêtre non vérifiée", "Fenêtre effective actuelle 72K", "Marge de sécurité (jetons)"],
    ["hi-IN", "न सहेजा गया ड्राफ़्ट", "सहेजा गया, विंडो की पुष्टि बाकी", "वर्तमान प्रभावी विंडो 72K", "सुरक्षा मार्जिन (टोकन)"],
  ] as const)("localizes Model Limits draft and effective window in %s", async (locale, draft, pending, current, margin) => {
    await changeLocale(locale)
    expect(uiText("model_limits_unsaved_draft")).toBe(draft)
    expect(uiText("model_limits_saved_unverified")).toBe(pending)
    expect(uiText("model_limits_current_context", { tokens: "72K" })).toBe(current)
    const caps = [
      uiText("model_limits_output_configured", { tokens: "8K" }),
      uiText("model_limits_output_reported", { tokens: "8K" }),
      uiText("model_limits_output_both", { tokens: "8K" }),
    ]
    expect(new Set(caps).size).toBe(3)
    for (const cap of caps) expect(cap).toContain("8K")
    if (locale !== "en-US") {
      expect(uiText("model_limits_output_unknown")).not.toBe(uiEnUs.model_limits_output_unknown)
    }
    expect(uiText("safety_margin_40253c60")).toBe(margin)
  })

  it.each([
    ["en-US", "Test saved channels", "Save your changes before testing.", "Test requested for ntfy"],
    ["zh-CN", "测试已保存的渠道", "请先保存更改，再测试。", "已请求测试 ntfy"],
    ["zh-TW", "測試已儲存的管道", "請先儲存變更，再測試。", "已要求測試 ntfy"],
    ["ja-JP", "保存済みのチャネルをテスト", "テストする前に変更を保存してください。", "テストを要求しました（ntfy）"],
    ["fr-FR", "Tester les canaux enregistrés", "Enregistrez vos modifications avant de lancer le test.", "Test demandé pour ntfy"],
    ["hi-IN", "सहेजे गए चैनलों की जाँच करें", "जाँच करने से पहले अपने बदलाव सहेजें।", "ntfy की जाँच का अनुरोध किया गया"],
  ] as const)("localizes saved notification tests in %s", async (locale, action, hint, result) => {
    await changeLocale(locale)
    expect(uiText("notification_test_saved_channels")).toBe(action)
    expect(uiText("notification_test_save_first")).toBe(hint)
    expect(uiText("notification_test_requested", { v0: "ntfy" })).toBe(result)
  })

  it.each([
    ["LLM error: API error: HTTP 400 Bad Request: bad tool schema", "模型服务拒绝了请求", "确认服务商支持所选模型和请求设置后再试。"],
    ["LLM error: API error: Anthropic API error: HTTP 400 Bad Request: unsupported parameter", "模型服务拒绝了请求", "确认服务商支持所选模型和请求设置后再试。"],
    ["LLM error: API error: HTTP 401 Unauthorized: invalid credentials", "模型服务拒绝了访问", "检查服务商凭据和模型访问权限后再试。"],
    ["LLM error: Authentication error: Gemini authentication failed", "模型服务拒绝了访问", "检查服务商凭据和模型访问权限后再试。"],
    ["LLM error: API error: Bodhi/OpenAI proxy HTTP 401 Unauthorized: invalid credentials", "模型服务拒绝了访问", "检查服务商凭据和模型访问权限后再试。"],
    ["LLM error: API error: Bodhi/Gemini proxy HTTP 400 Bad Request: invalid parameter", "模型服务拒绝了请求", "确认服务商支持所选模型和请求设置后再试。"],
    ["LLM error: API error: Bodhi/Anthropic proxy HTTP 403 Forbidden: access denied", "模型服务拒绝了访问", "检查服务商凭据和模型访问权限后再试。"],
    ["LLM error: Anthropic upstream request failed (HTTP 401): error body timed out", "模型服务拒绝了访问", "检查服务商凭据和模型访问权限后再试。"],
    ["Empty assistant response from LLM (response_id=None)", "模型返回了空响应", "检查服务商运行状态，或换用可用的模型后再试。"],
    ["Stream timed out: phase=semantic_idle, deadline_ms=10000", "模型响应超时", "检查服务商连接，并在重试前查看已生成的内容。"],
  ])("localizes recovery guidance for %s", async (detail, title, action) => {
    await changeLocale("zh-CN")
    expect(describeRunFailure(detail)).toEqual({ title, action })
  })

  it("does not take an HTTP status mentioned in an upstream error body as the request status", async () => {
    await changeLocale("en-US")
    expect(describeRunFailure("LLM error: API error: HTTP 500: upstream also mentioned HTTP 401")).toBeNull()
    expect(describeRunFailure("LLM error: API error: HTTP 401: upstream also mentioned HTTP 429")?.title)
      .toBe("Model service rejected access")
  })

  it.each([
    "The model returned no summary. Lower the reasoning effort for the model used for context compression, then try again.",
    "Context compression could not finish. Your conversation history was preserved.",
  ])("localizes an interrupted reply after compression fails: %s", async (detail) => {
    await changeLocale("zh-CN")
    expect(describeRunFailure(`Turn 1 failed terminally: ${detail}`)).toEqual({
      title: "回复因上下文压缩中断",
      action: "你的消息和聊天记录已保留。",
    })
  })
})
