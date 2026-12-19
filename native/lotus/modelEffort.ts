export const ORDINARY_EFFORTS = ["auto", "none", "low", "medium", "high", "xhigh", "max"] as const
export type OrdinaryEffort = (typeof ORDINARY_EFFORTS)[number]
export type PickerSelection = OrdinaryEffort | "ultra"
const ROOT_EFFORTS = [...ORDINARY_EFFORTS, "ultra"] as const

export const effortLabels = {
  auto: "auto_7eb336e4",
  none: "reasoning_none",
  low: "low_aa9e366f",
  medium: "medium_a567bdaa",
  high: "high_b1c27820",
  xhigh: "extra_high_392d0dce",
  max: "max_9730c15f",
  ultra: "ultra_orchestration_5857fcd7",
} as const
export const effortAccents: Partial<Record<PickerSelection, string>> = {
  low: "#5294ed",
  medium: "#428cff",
  high: "#3b82f6",
  xhigh: "#818cf8",
  max: "#a78bfa",
  ultra: "#bd8bfa",
}

export interface PickerModelRef {
  provider: string
  model: string
}
export interface ModelGroup {
  provider: string
  label: string
  models: string[]
}

export interface ModelPickerProps {
  modelGroups: ModelGroup[]
  model: string
  modelProvider?: string
  onModelChange: (model: PickerModelRef) => void
  modelDisabled?: boolean
  allowReadOnly?: boolean
  value: OrdinaryEffort
  onChange: (effort: PickerSelection) => void
  disabled?: boolean
  allowUltra?: boolean
  thinkingMode?: "standard" | "ultra" | null
  menuPlacement?: "up" | "down"
  menuAlign?: "left" | "right"
}

/** Read current props on demand. Committing requests a change; only the host confirms it. */
export function modelPickerState(props: ModelPickerProps) {
  const efforts = (): readonly PickerSelection[] => (props.allowUltra ? ROOT_EFFORTS : ORDINARY_EFFORTS)
  const selected = (): PickerSelection => (props.allowUltra && props.thinkingMode === "ultra" ? "ultra" : props.value)
  const unconfirmed = () => Boolean(props.allowUltra && props.thinkingMode === null)
  const effortDisabled = () => Boolean(props.disabled || unconfirmed())
  const unavailableModels = () => Boolean(props.modelDisabled || props.modelGroups.length === 0)
  const triggerDisabled = () => effortDisabled() && unavailableModels() && !props.allowReadOnly
  const index = () => Math.max(0, efforts().indexOf(selected()))
  const providerLabel = () =>
    props.modelGroups.find((group) => group.provider === props.modelProvider)?.label ?? props.modelProvider
  const filter = (query: string): ModelGroup[] => {
    const term = query.trim().toLowerCase()
    if (!term) return props.modelGroups
    return props.modelGroups.flatMap((group) => {
      if ((group.label + " " + group.provider).toLowerCase().includes(term)) return [group]
      const models = group.models.filter((model) => model.toLowerCase().includes(term))
      return models.length ? [{ ...group, models }] : []
    })
  }
  const commitEffort = (i: number) => {
    const next = efforts()[i]
    if (!effortDisabled() && next && next !== selected()) props.onChange(next)
  }
  const chooseModel = (provider: string, model: string) => {
    if (
      unavailableModels() ||
      !props.modelGroups.some((group) => group.provider === provider && group.models.includes(model))
    )
      return false
    props.onModelChange({ provider, model })
    return true
  }
  return {
    efforts,
    selected,
    unconfirmed,
    effortDisabled,
    unavailableModels,
    triggerDisabled,
    index,
    providerLabel,
    filter,
    commitEffort,
    chooseModel,
  }
}
