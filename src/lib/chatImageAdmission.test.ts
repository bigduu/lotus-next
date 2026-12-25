import { describe, expect, it } from "vitest"
import { chatLimitBytes, exceedsChatLimit, imageRoute } from "./chatImageAdmission"
import type { ProviderInstancesConfig } from "@shared/types/providerConfig"

const chat = { provider: "demo", model: "chat" }
const vision = { provider: "photos", model: "read" }
const config: ProviderInstancesConfig = {
  default_provider_instance_id: null,
  instances: [
    { id: "demo", label: "Chat", type: "openai", enabled: true, config: {
      runtime_models: ["chat", "view"], model_capabilities: { chat: { supports_vision: false }, view: { supports_vision: true } },
    } },
    { id: "photos", label: "Photos", type: "openai", enabled: true, config: { runtime_models: ["read"] } },
  ],
}

describe("image routing", () => {
  it("respects explicit overrides, unknown capabilities and provider-qualified fallbacks", () => {
    expect(imageRoute(config, chat)).toBe("unsupported")
    expect(imageRoute(null, chat)).toBe("unknown")
    expect(imageRoute(config, vision)).toBe("unknown")
    expect(imageRoute(config, { ...chat, model: "view" })).toBe("direct")
    expect(imageRoute({ ...config, defaults: { chat, vision } }, chat)).toEqual(vision)
    expect(imageRoute({ ...config, defaults: { chat, vision: chat } }, chat)).toBe("unsupported")
    const legacy = structuredClone(config)
    legacy.instances[0].config.vision_model = "view"
    expect(imageRoute(legacy, chat)).toEqual({ ...chat, model: "view" })
  })

  it("counts encoded attachments, JSON escaping, prompt and UTF-8 against one inclusive limit", () => {
    const request = { message: "检查", system_prompt: 'tool "one"', images: [{ base64: "AAAA" }, { base64: "" }] }
    const bytes = new TextEncoder().encode(JSON.stringify(request)).length
    request.images[1].base64 = "A".repeat(chatLimitBytes - bytes)
    expect(exceedsChatLimit(request)).toBe(false)
    request.message += "图"
    expect(exceedsChatLimit(request)).toBe(true)
  })
})
