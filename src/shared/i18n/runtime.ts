import i18n from "i18next";
import { discussionGuestUi } from "./resources/discussionGuestUi";
import { loadBaseResource } from "./resources";
import {
  APP_LOCALE_STORAGE_KEY,
  DEFAULT_APP_LOCALE,
  type AppLocale,
  resolveInitialLocale,
  SUPPORTED_APP_LOCALES,
} from "./types";

type TranslationResource = { translation: Record<string, unknown> };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const deepMerge = <T extends Record<string, unknown>>(
  base: T,
  patch: Record<string, unknown>,
): T => {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const baseValue = result[key];
    if (isPlainObject(baseValue) && isPlainObject(value)) {
      result[key] = deepMerge(baseValue, value);
      continue;
    }
    result[key] = value;
  }
  return result as T;
};

const localeResourceBuilders: Partial<Record<AppLocale, () => Promise<TranslationResource>>> = {
  "fr-FR": async () => {
    const [baseResource, { frAutoOverrides }, { buildFrFullTranslation }] = await Promise.all([
      loadBaseResource("en-US"),
      import("./generated/frAutoOverrides"),
      import("./resources/fr-FR"),
    ]);
    return { translation: deepMerge(buildFrFullTranslation(baseResource.translation), frAutoOverrides) };
  },
  "hi-IN": async () => {
    const [baseResource, { hiAutoOverrides }, { buildHiFullTranslation }] = await Promise.all([
      loadBaseResource("en-US"),
      import("./generated/hiAutoOverrides"),
      import("./resources/hi-IN"),
    ]);
    return { translation: deepMerge(buildHiFullTranslation(baseResource.translation), hiAutoOverrides) };
  },
  "ja-JP": async () => {
    const [baseResource, { buildJaTranslation }] = await Promise.all([
      loadBaseResource("en-US"),
      import("./resources/ja-JP"),
    ]);
    return { translation: buildJaTranslation(baseResource.translation) };
  },
  "zh-TW": async () => {
    const [baseResource, { buildZhTwTranslation }] = await Promise.all([
      loadBaseResource("zh-CN"),
      import("./resources/zh-TW"),
    ]);
    return { translation: buildZhTwTranslation(baseResource.translation) };
  },
};

const localeResourceCache = new Map<AppLocale, Promise<TranslationResource>>();

const loadLocaleResource = (locale: AppLocale): Promise<TranslationResource> => {
  const cached = localeResourceCache.get(locale);
  if (cached) {
    return cached;
  }

  const promise = (async () => {
    if (locale === "en-US" || locale === "zh-CN") {
      const baseResource = await loadBaseResource(locale);
      return baseResource as TranslationResource;
    }

    const builder = localeResourceBuilders[locale];
    if (!builder) {
      throw new Error(`No i18n resource loader registered for locale: ${locale}`);
    }

    const resource = await builder();
    return { translation: deepMerge(resource.translation, { ui: discussionGuestUi[locale] }) };
  })();

  localeResourceCache.set(locale, promise);
  void promise.catch(() => {
    if (localeResourceCache.get(locale) === promise) localeResourceCache.delete(locale);
  });
  return promise;
};

const ensureLocaleResource = async (locale: AppLocale) => {
  if (i18n.hasResourceBundle(locale, "translation")) {
    return;
  }

  const resource = await loadLocaleResource(locale);
  i18n.addResourceBundle(locale, "translation", resource.translation, true, false);
};

// ---------------------------------------------------------------------------
// i18n initialization — only load fallback locale plus the active initial locale.
// Additional locales are added on-demand via `changeLocale()`.
// ---------------------------------------------------------------------------

const initialLocale = resolveInitialLocale();

const syncDocumentLanguage = (locale: string) => {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
};
i18n.on("languageChanged", syncDocumentLanguage);

export const i18nReady = (async () => {
  const [fallback, selected] = await Promise.all([
    loadLocaleResource(DEFAULT_APP_LOCALE),
    initialLocale === DEFAULT_APP_LOCALE ? undefined : loadLocaleResource(initialLocale).catch(() => undefined),
  ]);
  const initialResources: Record<string, TranslationResource> = { [DEFAULT_APP_LOCALE]: fallback };
  if (selected) initialResources[initialLocale] = selected;
  const startupLocale = selected ? initialLocale : DEFAULT_APP_LOCALE;

  if (!i18n.isInitialized) {
    await i18n.init({
      resources: initialResources,
      lng: startupLocale,
      fallbackLng: DEFAULT_APP_LOCALE,
      supportedLngs: SUPPORTED_APP_LOCALES,
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
      returnNull: false,
    });
    return;
  }

  await ensureLocaleResource(startupLocale);
  if (i18n.language !== startupLocale) {
    await i18n.changeLanguage(startupLocale);
  }
})();

/**
 * Change the active locale, ensuring its translation resources are loaded first.
 * Non-base locales are built lazily on first use and cached in i18n's store.
 */
let localeChangeVersion = 0;
export const changeLocale = async (locale: AppLocale, options: { persist?: boolean } = {}) => {
  const version = ++localeChangeVersion;
  await i18nReady;
  await ensureLocaleResource(locale);
  // A slow lazy import must not overwrite a later choice.
  if (version !== localeChangeVersion) return;
  await i18n.changeLanguage(locale);
  if (version !== localeChangeVersion || !options.persist) return;
  try {
    window.localStorage.setItem(APP_LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage can be blocked. Keep the current tab usable.
  }
};

export default i18n;
