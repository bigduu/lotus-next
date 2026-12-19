export const openAiProtocolCapability = "providers.openai_wire_protocol.v1"
export const openAiProtocols = ["legacy", "chat_completions", "responses"] as const
export type OpenAiProtocol = (typeof openAiProtocols)[number]

export function openAiProtocol(value: unknown): OpenAiProtocol | null {
  if (value == null) return "legacy"
  return openAiProtocols.find((mode) => mode === value) ?? null
}

export function protocolLabel(mode: OpenAiProtocol, text: (key: "provider_protocol_legacy") => string) {
  if (mode === "legacy") return text("provider_protocol_legacy")
  return mode === "chat_completions" ? "Chat Completions" : "Responses"
}
