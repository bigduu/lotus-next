import { setKitLabels } from "../lotus-kit"
import { setLocale } from "nsh/i18n"
import { cleanup, signal, Storage } from "nsh"
import { isSupportedAppLocale, type AppLocale } from "../../src/shared/i18n/localeOptions"
import { zhCnTranslation } from "../../src/shared/i18n/resources/zh-CN"
import { enUsTranslation } from "../../src/shared/i18n/resources/en-US"
import { buildZhTwTranslation } from "../../src/shared/i18n/resources/zh-TW"
import { buildJaTranslation } from "../../src/shared/i18n/resources/ja-JP"
import { buildHiFullTranslation } from "../../src/shared/i18n/resources/hi-IN"
import { buildFrFullTranslation } from "../../src/shared/i18n/resources/fr-FR"
import { isGlobalAccentPreset, type GlobalAccentPreset } from "../../src/shared/theme/accentPalette"
import {
  isHexColor,
  isUserMessageColorPreset,
  type UserMessageColorPreset,
} from "../../src/shared/theme/userMessageColors"
import { installTheme } from "../lotus-theme"

export type LabelKey = keyof typeof zhCnTranslation.translation.ui
const localizers: Record<AppLocale, () => Record<string, string>> = {
  "zh-CN": () => zhCnTranslation.translation.ui,
  "en-US": () => enUsTranslation.translation.ui,
  "zh-TW": () => buildZhTwTranslation(zhCnTranslation.translation).ui,
  "fr-FR": () => buildFrFullTranslation(enUsTranslation.translation).ui,
  "hi-IN": () => buildHiFullTranslation(enUsTranslation.translation).ui,
  "ja-JP": () => buildJaTranslation(enUsTranslation.translation).ui,
}
const dictionary = signal<Record<string, string>>(localizers["zh-CN"]())
export function text(key: LabelKey) {
  return dictionary()[key] ?? zhCnTranslation.translation.ui[key]
}

const language = signal<AppLocale>("zh-CN")

/** Native-only copy. Shared strings should use text() and the Lotus dictionary. */
export function localize(zh: string, en: string, tw = en, ja = en, fr = en, hi = en): string {
  const variants: Record<AppLocale, string> = {
    "zh-CN": zh,
    "en-US": en,
    "zh-TW": tw,
    "ja-JP": ja,
    "fr-FR": fr,
    "hi-IN": hi,
  }
  return variants[language()]
}

function applyLocale(locale: AppLocale) {
  language.set(locale)
  setLocale(locale)
  const strings = localizers[locale]()
  dictionary.set(strings)
  const label = (key: LabelKey) => strings[key] ?? zhCnTranslation.translation.ui[key]
  setKitLabels(
    {
      search: label("search_44ce7ae9"),
      searchPlaceholder: label("search_a249f60c"),
      empty: label("no_matching_options_e4a57cc0"),
      cancel: label("cancel_2cd0f3be"),
      close: label("close_3fd47edc"),
      refresh: label("refresh_aee88743"),
      refreshing: label("syncing_954ec984"),
      wrap: label("wrap_bd609a8e"),
    },
    locale,
  )
}

type Preferences = {
  locale: AppLocale
  accent: GlobalAccentPreset
  bubble: UserMessageColorPreset
  customAccent: string
  customBubble: string
  advanced: boolean
  completion: boolean
}
const storageKey = "lotus.preferences.v1"
const initial: Preferences = {
  locale: "zh-CN",
  accent: "neutral",
  bubble: "neutral",
  customAccent: "#202020",
  customBubble: "#345448",
  advanced: true,
  completion: false,
}
function decode(raw: string | null): Preferences {
  const data = raw ? JSON.parse(raw) : null
  return {
    locale: isSupportedAppLocale(data?.locale) ? data.locale : initial.locale,
    accent: isGlobalAccentPreset(data?.accent) ? data.accent : initial.accent,
    bubble: isUserMessageColorPreset(data?.bubble) ? data.bubble : initial.bubble,
    customAccent: isHexColor(data?.customAccent) ? data.customAccent : initial.customAccent,
    customBubble: isHexColor(data?.customBubble) ? data.customBubble : initial.customBubble,
    advanced: data?.advanced !== false,
    completion: data?.completion === true,
  }
}
export function createPreferences() {
  applyLocale(initial.locale)
  const prefs = signal(initial)
  const error = signal("")
  let revision = 0
  let gone = false
  let writes = Promise.resolve()
  cleanup(() => {
    gone = true
  })
  function apply(next: Preferences) {
    const prev = prefs()
    if (prev.locale !== next.locale) {
      applyLocale(next.locale)
    }
    if (
      prev.accent !== next.accent ||
      prev.bubble !== next.bubble ||
      prev.customAccent !== next.customAccent ||
      prev.customBubble !== next.customBubble
    )
      installTheme(next)
    prefs.set(next)
  }
  void Storage.getItem(storageKey)
    .then((raw) => {
      if (!gone && !revision) apply(decode(raw))
    })
    .catch(() => {
      if (!gone && !revision)
        error.set(
          localize(
            "未能读取本机偏好",
            "Could not read preferences on this Mac.",
            "無法讀取本機偏好設定",
            "この Mac の設定を読み込めませんでした。",
            "Impossible de lire les préférences de ce Mac.",
            "इस Mac की प्राथमिकताएँ नहीं पढ़ी जा सकीं।",
          ),
        )
    })
  function change(patch: Partial<Preferences>) {
    const seq = ++revision
    const next = { ...prefs(), ...patch }
    apply(next)
    error.set("")
    writes = writes
      .then(async () => {
        if (seq !== revision) return
        await Storage.setItem(storageKey, JSON.stringify(next))
      })
      .catch(() => {
        if (!gone && seq === revision)
          error.set(
            localize(
              "偏好仅在本次生效，无法写入本机存储",
              "Preferences apply to this session only. They could not be saved on this Mac.",
              "偏好設定只在本次生效，無法儲存到本機。",
              "設定を保存できないため、今回のみ適用します。",
              "Enregistrement impossible. Ces préférences s’appliquent à la session en cours.",
              "प्राथमिकताएँ सहेजी नहीं जा सकीं। वे केवल इस सत्र में लागू होंगी।",
            ),
          )
      })
  }
  return { prefs, change, error }
}
export type LocalPreferences = ReturnType<typeof createPreferences>
