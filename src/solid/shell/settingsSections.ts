// Keep the URL allowlist independent of the lazy settings views and their icons.
export const settingsScopes = {
  general: "device", notifications: "both", system: "both",
  providers: "server", "config-share": "server", "model-limits": "server",
  retry: "server", mcp: "server", clusters: "server", plugins: "server",
  skills: "server", prompts: "server", schedules: "server", jiandu: "server",
  permissions: "server", masking: "server", env: "server", metrics: "server",
} as const

export type SettingsTab = keyof typeof settingsScopes

export const canOpenSettingsTab = (id: SettingsTab, owner: boolean) => owner || settingsScopes[id] !== "server"
