import { APP_LOCALE_STORAGE_KEY, DEFAULT_APP_LOCALE, isSupportedAppLocale, type AppLocale } from "./localeOptions"
export * from "./localeOptions"

export const resolveInitialLocale = (): AppLocale => {
  if (typeof window === "undefined") {
    return DEFAULT_APP_LOCALE;
  }

  try {
    const localStorageRef = window.localStorage as Partial<Storage> | undefined;
    const savedLocale =
      localStorageRef && typeof localStorageRef.getItem === "function"
        ? localStorageRef.getItem(APP_LOCALE_STORAGE_KEY)
        : null;

    if (isSupportedAppLocale(savedLocale)) {
      return savedLocale;
    }
  } catch {
    // Ignore storage read failures and continue with browser locale fallback.
  }

  const browserLocale = window.navigator.language?.toLowerCase() ?? "";
  if (browserLocale.startsWith("zh")) {
    if (
      browserLocale.includes("tw") ||
      browserLocale.includes("hk") ||
      browserLocale.includes("mo") ||
      browserLocale.includes("hant")
    ) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  if (browserLocale.startsWith("fr")) {
    return "fr-FR";
  }
  if (browserLocale.startsWith("ja")) {
    return "ja-JP";
  }
  if (browserLocale.startsWith("hi")) {
    return "hi-IN";
  }

  return DEFAULT_APP_LOCALE;
};
