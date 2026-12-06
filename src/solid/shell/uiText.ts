import { createSignal } from "solid-js"
import i18n from "@shared/i18n/runtime"
import { uiLanguage, uiText } from "@shared/i18n/text"

const [locale, setLocale] = createSignal(uiLanguage())
const updateLocale = () => { setLocale(uiLanguage()) }
i18n.on("languageChanged", updateLocale)
import.meta.hot?.dispose(() => i18n.off("languageChanged", updateLocale))

export const createUiLocale = () => locale

const translatedText: typeof uiText = (key, values) => uiText(key, { ...values, lng: locale() })

/** Bind UI copy to locale changes while retaining the mounted Solid owner. */
export const createUiText = () => translatedText
