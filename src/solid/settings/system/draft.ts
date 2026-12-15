import { createSignal } from "solid-js"

// Keep untouched inputs live. A draft owns both the user's value and the
// value they started editing, even if a watcher update arrives mid-edit.
export function createField<T>(read: () => T) {
  const [draft, setDraft] = createSignal<{ base: T; value: T }>()
  return {
    value: () => draft() ? draft()!.value : read(),
    base: () => draft() ? draft()!.base : read(),
    dirty: () => draft() !== undefined,
    set(value: T) {
      setDraft((previous) => Object.is(value, read()) ? undefined : { base: previous ? previous.base : read(), value })
    },
    clear() { setDraft(undefined) },
  }
}
