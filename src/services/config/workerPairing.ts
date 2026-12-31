export type PairingMode = "plan" | "default" | "acceptEdits" | "bypassPermissions";
export type PairingCommand =
  | { action: "invite"; address: string; cluster: string; advertise: boolean }
  | { action: "join"; link: string; fingerprint?: string; label: string; workspace: string; mode: PairingMode; allow_bypass?: true }
  | { action: "approve"; id: string; code: string }
  | { action: "revoke"; id: string }
  | { action: "stop" | "cancel" | "leave" };
