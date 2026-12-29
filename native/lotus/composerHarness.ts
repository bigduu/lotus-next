export const bootstrap = { body: {
  schema_version: 1,
  api: { canonical_base_path: "/api/v1" },
  server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} }
