import { cleanup, createMotion, Easing, reduceMotion, signal, token, View, type ViewRef } from "nsh"

interface SliderProps {
  value: number
  last: number
  accent: string
  label: string
  description?: string
  valueLabel: string
  disabled: boolean
  ultra: boolean
  sliderRef: (node: ViewRef) => void
  onPreview: (index: number | null) => void
  onCommit: (index: number) => void
}

const keys = ["left", "right", "up", "down", "home", "end", "pageup", "pagedown"]
const clamp = (n: number, last: number) => Math.min(last, Math.max(0, n))

// Native keyframes animate only while the Ultra panel is visible.
function Meteor(props: { y: number; duration: number; delay: number }) {
  const motion = createMotion({
    enter: {
      keyframes: { translateX: [262, -48], opacity: [0, { offset: 0.15, value: 0.9 }, { offset: 0.8, value: 0.9 }, 0] },
      duration: props.duration,
      delay: props.delay,
      iterations: "infinite",
      easing: Easing.linear,
    },
  })
  cleanup(() => motion.stop())
  return (
    <View
      class="absolute"
      style={{
        ...motion.style,
        width: 26,
        height: 2,
        top: props.y,
        backgroundImage: "linear-gradient(90deg, #fff, transparent)",
      }}
    />
  )
}

export function EffortSlider(props: SliderProps) {
  const width = signal(0)
  let ref: ViewRef | undefined
  let focusFrame: number | undefined
  cleanup(() => {
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
  })
  let initialFocus = true
  let held: number | null = null
  const center = () => 16 + (Math.max(0, width() - 32) * props.value) / props.last
  const pointerIndex = (x: number) => clamp(Math.round(((x - 16) * props.last) / Math.max(1, width() - 32)), props.last)
  const keyboardIndex = (key: string): number | null => {
    switch (key) {
      case "ArrowLeft":
      case "ArrowDown":
        return clamp(props.value - 1, props.last)
      case "ArrowRight":
      case "ArrowUp":
        return clamp(props.value + 1, props.last)
      case "Home":
      case "PageDown":
        return 0
      case "End":
      case "PageUp":
        return props.last
      default:
        return null
    }
  }
  const cancel = () => {
    held = null
    props.onPreview(null)
  }
  return (
    <View
      testID="effort-slider"
      ref={(node) => {
        ref = node
        props.sliderRef(node)
      }}
      accessible
      focusable
      role="adjustable"
      accessibilityLabel={props.label}
      accessibilityDescription={props.description}
      accessibilityValue={{ min: 0, max: props.last, now: props.value, text: props.valueLabel }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ actionName }) => {
        if (!props.disabled && (actionName === "increment" || actionName === "decrement"))
          props.onCommit(clamp(props.value + (actionName === "increment" ? 1 : -1), props.last))
      }}
      disabled={props.disabled}
      captureKeys={keys}
      onLayout={({ bounds }) => {
        width.set(bounds.size.width)
        if (initialFocus && bounds.size.width > 0 && !props.disabled) {
          initialFocus = false
          focusFrame = requestAnimationFrame(() => {
            if (!props.disabled) ref?.focus()
          })
        }
      }}
      onPress={() => ref?.focus()}
      onBlur={cancel}
      onKeyDown={({ key }) => {
        const next = keyboardIndex(key)
        if (!props.disabled && next !== null) {
          held = next
          props.onPreview(next)
        }
      }}
      onKeyUp={({ key, cancelled }) => {
        if (cancelled) return cancel()
        if (!props.disabled && held !== null && keyboardIndex(key) !== null) {
          const next = held
          held = null
          props.onCommit(next)
        }
      }}
      onStartShouldSetResponder={() => !props.disabled}
      onResponderGrant={(event) => {
        ref?.focus()
        props.onPreview(pointerIndex(event.locationX))
      }}
      onResponderMove={(event) => props.onPreview(pointerIndex(event.locationX))}
      onResponderRelease={(event) => props.onCommit(pointerIndex(event.locationX))}
      onResponderTerminate={cancel}
      class="relative h-8 w-full rounded-full bg-muted"
      style={{ opacity: props.disabled ? 0.4 : 1 }}
      focusVisibleStyle={{ outlineWidth: 2, outlineStyle: "solid", outlineColor: token("ring"), outlineOffset: 2 }}
    >
      <View
        class="pointer-events-none absolute left-0 top-0 h-8 rounded-full"
        style={{
          width: props.ultra ? width() : center(),
          backgroundColor: props.accent,
          backgroundImage: props.ultra ? "linear-gradient(100deg, #4458e8, #9064ef 55%, #c494f6)" : undefined,
        }}
      >
        <If when={props.ultra && !reduceMotion()}>
          <View class="absolute inset-0 overflow-hidden rounded-full">
            <Meteor y={7} duration={1600} delay={0} />
            <Meteor y={15} duration={2700} delay={350} />
            <Meteor y={24} duration={2100} delay={700} />
          </View>
        </If>
      </View>
      <View class="pointer-events-none absolute inset-0 flex-row items-center justify-between px-4">
        <Each of={Array.from({ length: props.last + 1 }, (_, i) => i)} key={(i) => i}>
          {() => <View class="size-1 rounded-full" style={{ backgroundColor: "#ffffff70" }} />}
        </Each>
      </View>
      <View
        class="pointer-events-none absolute top-0 size-8 rounded-full bg-white shadow-sm"
        style={{ left: center() - 16, borderWidth: 1, borderColor: "#00000012" }}
      />
    </View>
  )
}
