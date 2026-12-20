import { split } from "nsh"
import { Input, type InputProps } from "nsh/base"

const field = "rounded-[10px] border border-input bg-background text-sm text-foreground"
const compact = "h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground"
const variants = {
  default: field + " h-10 px-3",
  compact,
  inline: compact + " min-w-0 flex-1",
  textarea: field + " h-24 p-3",
  plain: "text-sm text-foreground",
  unstyled: "",
}

export interface TextFieldProps extends InputProps {
  /** Multiline fields default to textarea. Use plain inside a decorated container. */
  variant?: keyof typeof variants
  /** Preserve typed code and JSON. Disable system substitutions at the input, without rewriting user text. */
  verbatim?: boolean
}

/** Keep NSH's live props, input ref, selection and composition events on the native editor. */
export function TextField(props: TextFieldProps) {
  const [appearance, input] = split(props, [
    "variant",
    "class",
    "multiline",
    "verbatim",
    "autoCorrect",
    "autoCapitalize",
  ])
  const variant = () => appearance.variant ?? (appearance.multiline ? "textarea" : "default")
  return (
    <Input
      {...input}
      multiline={appearance.multiline ?? variant() === "textarea"}
      autoCorrect={appearance.verbatim ? false : appearance.autoCorrect}
      autoCapitalize={appearance.verbatim ? "none" : appearance.autoCapitalize}
      class={variants[variant()] + (appearance.class ? " " + appearance.class : "")}
    />
  )
}
