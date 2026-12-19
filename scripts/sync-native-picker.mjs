// Run node --experimental-strip-types scripts/sync-native-picker.mjs after editing Lotus translations.
// Compile just the native picker's vocabulary. The app needs neither Vite
// nor the web translation runtime at launch.
import { readFile, writeFile } from "node:fs/promises"
import { createServer } from "vite"
import { effortLabels } from "../native/lotus/modelEffort.ts"

const file = new URL("../native/lotus/locales/picker.json", import.meta.url)
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const { default: i18n, i18nReady, changeLocale } = await vite.ssrLoadModule("/src/shared/i18n/runtime.ts")
  const keys = [
    "back_2d1d8c1e", "clear_model_search_ff2b5895", "effort_levels", "model_and_reasoning_effort",
    "model_list_ea4bf042", "no_matching_models_4b5e0ae1", "reasoning_level_c8c14507", "restore_auto_reasoning",
    "search_models_8ec7b052", "search_models_93a8734c", "select_a_model_1afed6a8", "unconfirmed_c098e854",
    ...Object.values(effortLabels), ...Object.keys(effortLabels).map(level => `effort_hint_${level}`),
  ]
  const translations = { _version: 2 }
  await i18nReady
  for (const [locale, tags] of Object.entries({
    "en-US": ["en"], "zh-CN": ["zh"], "zh-TW": ["zh-TW", "zh-Hant", "zh-HK", "zh-MO"],
    "fr-FR": ["fr"], "ja-JP": ["ja"], "hi-IN": ["hi"],
  })) {
    await changeLocale(locale, { persist: false })
    for (const key of keys) {
      const value = i18n.getResource(locale, "translation", "ui." + key)
      if (typeof value !== "string" || !value.trim()) throw new Error(`Missing ${locale} label ${key}`)
      const entry = translations[key] ??= {}
      for (const tag of tags) entry[tag] = value
    }
  }
  const json = JSON.stringify(translations, null, 2) + "\n"
  if (process.argv.includes("--check")) {
    if (await readFile(file, "utf8") !== json) throw new Error("Run node --experimental-strip-types scripts/sync-native-picker.mjs")
  } else {
    await writeFile(file, json)
  }
} finally {
  await vite.close()
}
