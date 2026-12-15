/** A credential value may only be carried by a replacement. */
export type CredentialChange =
  | { action: "keep" }
  | { action: "replace"; value: string }
  | { action: "clear" }

export function credentialChange(value: string, configured: boolean): CredentialChange {
  if (value) {
    if (!value.trim() || isMaskedSecret(value)) throw new Error("Invalid credential replacement")
    return { action: "replace", value }
  }
  return configured ? { action: "keep" } : { action: "clear" }
}

// Also reject placeholders pasted from older Bamboo versions.
export const isMaskedSecret = (v: unknown): boolean =>
  typeof v === "string" && v.trim().length > 0 && [...v.trim()].every((c) => c === "*" || c === ".")
