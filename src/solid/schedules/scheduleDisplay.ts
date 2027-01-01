import { createUiLocale } from "../shell/uiText"

export function createScheduleDisplay() {
  const locale = createUiLocale()
  return {
    time(value: string | null | undefined) {
      if (!value) return "-"
      const date = new Date(value)
      return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale(), { hour12: false })
    },
    errorMessage(error: unknown) {
      return error instanceof Error ? error.message : String(error)
    },
  }
}
