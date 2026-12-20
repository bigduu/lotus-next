export type AppLocale = "en-US" | "zh-CN" | "zh-TW" | "fr-FR" | "ja-JP" | "hi-IN";

export const APP_LOCALE_STORAGE_KEY = "lotus_ui_locale_v1";
export const DEFAULT_APP_LOCALE: AppLocale = "en-US";
export const SUPPORTED_APP_LOCALES: AppLocale[] = [
  "en-US",
  "zh-CN",
  "zh-TW",
  "fr-FR",
  "ja-JP",
  "hi-IN",
];

export const APP_LOCALE_NATIVE_NAMES = {
  "en-US": "English", "zh-CN": "简体中文", "zh-TW": "繁體中文",
  "fr-FR": "Français", "ja-JP": "日本語", "hi-IN": "हिन्दी",
} satisfies Record<AppLocale, string>;

export const isSupportedAppLocale = (value: string | null | undefined): value is AppLocale => {
  if (!value) {
    return false;
  }

  return SUPPORTED_APP_LOCALES.includes(value as AppLocale);
};
