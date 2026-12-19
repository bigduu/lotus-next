/** Settings tabs visible in simple mode (lotus-next tab ids, see Settings.tsx). */
export const SIMPLE_MODE_SETTINGS_TABS = new Set([
  "general",
  "providers",
  "config-share",
  "model-limits",
  "mcp",
  "permissions",
  "schedules",
  "notifications",
  "prompts",
  "system",
]);

/**
 * Settings tabs only visible in advanced mode (lotus-next tab ids).
 *
 * Ported from legacy lotus's classification (skills / hooks / masking /
 * env-vars / clusters / metrics / sessions / config): `env-vars` → `env`;
 * legacy's model-limits tab stays independently visible; hooks/sessions/config
 * are consolidated into next's `system` tab, which stays visible in simple
 * mode but hides those advanced sections (see SettingsSystem).
 */
export const ADVANCED_ONLY_SETTINGS_TABS = new Set([
  "skills",
  "env",
  "masking",
  "clusters",
  "metrics",
  "jiandu",
]);
