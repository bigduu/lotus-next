import { afterEach, expect, it, vi } from "vitest"
import { ApiError } from "../api/errors"
import { settingsService } from "../config/SettingsService"
import { serviceFactory } from "../common/ServiceFactory"
import { readSkillSettings, setSkillEnabled } from "./skillSettings"

afterEach(() => vi.restoreAllMocks())

function fixture() {
  return {
    read: vi.spyOn(settingsService, "getTypedSection"),
    patch: vi.spyOn(settingsService, "patchTypedSection").mockResolvedValue({} as never),
    legacyWrite: vi.spyOn(serviceFactory, "setBambooConfig"),
  }
}
const settings = (disabled?: unknown) => ({ status: "healthy", data: { skills: { disabled } } } as never)

it("uses a null base for a missing field and confirms the persisted list", async () => {
  const { read, patch, legacyWrite } = fixture()
  read.mockResolvedValueOnce(settings()).mockResolvedValueOnce(settings(["another", "draft"]))
  expect((await setSkillEnabled("draft", false)).disabled).toEqual(new Set(["another", "draft"]))
  expect(patch).toHaveBeenCalledExactlyOnceWith("tools-skills",
    { skills: { disabled: null } }, { skills: { disabled: ["draft"] } })
  expect(legacyWrite).not.toHaveBeenCalled()
})

it("never follows a rejected section edit with a legacy write", async () => {
  const { read, patch, legacyWrite } = fixture()
  read.mockResolvedValue(settings(["draft"]))
  patch.mockRejectedValueOnce(new ApiError("conflict", 409, "Conflict"))
  await expect(setSkillEnabled("draft", true)).rejects.toMatchObject({ status: 409 })
  expect(legacyWrite).not.toHaveBeenCalled()
})

it("keeps a contradictory readback unconfirmed and skips no-op writes", async () => {
  const { read, patch } = fixture()
  read.mockResolvedValue(settings(["draft"]))
  await expect(setSkillEnabled("draft", true)).rejects.toThrow("Unconfirmed")
  await setSkillEnabled("draft", false)
  expect(patch).toHaveBeenCalledTimes(1)
})

it.each([settings([1]), settings("id"), { status: "healthy", data: null },
  { status: "missing", data: {} }, { status: "invalid", data: {} }])("blocks unsafe settings %j", async value => {
  const { read, patch } = fixture()
  read.mockResolvedValue(value as never)
  await expect(readSkillSettings()).rejects.toThrow()
  expect(patch).not.toHaveBeenCalled()
})
