import { beforeEach, describe, expect, it } from "vitest"
import {
  clearUsedModels,
  getUsedModelRoutes,
  getUsedModels,
  recordUsedModel,
  removeUsedModel,
} from "./usedModels"

describe("used model registry", () => {
  beforeEach(() => clearUsedModels())

  it("keeps acknowledged models in most-recently-used order", () => {
    recordUsedModel("gpt-5")
    recordUsedModel("glm-5.3")
    recordUsedModel("  gpt-5  ")

    expect(getUsedModels()).toEqual(["gpt-5", "glm-5.3"])
  })

  it("removes one discovery entry without disturbing the others", () => {
    recordUsedModel("gpt-5")
    recordUsedModel("glm-5.3")

    expect(removeUsedModel("glm-5.3")).toEqual(["gpt-5"])
    expect(getUsedModels()).toEqual(["gpt-5"])
  })

  it("retains legacy model IDs and tracks the latest acknowledged provider", () => {
    localStorage.setItem("zenith.usedModels.v1", JSON.stringify(["older", "shared"]))
    recordUsedModel("shared", "primary")
    recordUsedModel("shared", "secondary")

    expect(getUsedModelRoutes()).toEqual([
      { model: "shared", provider: "secondary" },
      { model: "older" },
    ])
    expect(JSON.parse(localStorage.getItem("zenith.usedModels.v1")!)).toEqual(["shared", "older"])

    recordUsedModel("shared")
    expect(getUsedModelRoutes()[0]).toEqual({ model: "shared" })
  })

  it("recovers from malformed legacy storage", () => {
    localStorage.setItem("zenith.usedModels.v1", "{bad json")

    expect(getUsedModels()).toEqual([])
    expect(recordUsedModel("claude-opus-4.1")).toEqual(["claude-opus-4.1"])
  })
})
