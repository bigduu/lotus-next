import { createRoot, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { createSettingsLeave } from "./settingsLeave"

it("checks every mounted form and forgets a closed editor independently", () => {
  const guard = createSettingsLeave()
  const leave = vi.fn()
  let editDirty = false
  const closeAdd = createRoot((dispose) => {
    guard.watch(() => true)
    return dispose
  })
  const closeEdit = createRoot((dispose) => {
    guard.watch(() => editDirty)
    return dispose
  })
  try {
    expect(guard.defer(leave)).toBe(true)
    flush()
    guard.stay()
    flush()
    expect(guard.pending()).toBeNull()
    closeAdd()
    expect(guard.defer(leave)).toBe(false)
    editDirty = true
    expect(guard.defer(leave)).toBe(true)
    flush()
    expect(leave).not.toHaveBeenCalled()
    guard.discard()
    flush()
    expect(leave).toHaveBeenCalledOnce()
  } finally {
    closeEdit()
  }
  expect(guard.defer(leave)).toBe(false)
})

it("keeps the initial destination while a confirmation is already open", () => {
  const guard = createSettingsLeave()
  const first = vi.fn()
  const later = vi.fn()
  const close = createRoot((dispose) => {
    guard.watch(() => true)
    return dispose
  })
  try {
    expect(guard.defer(first)).toBe(true)
    flush()
    expect(guard.defer(later)).toBe(true)
    flush()
    guard.discard()
    flush()
    expect(first).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
    expect(guard.pending()).toBeNull()
  } finally {
    close()
  }
})
