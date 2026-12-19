import { labels } from "./labels"
import { Image, PanResponder, signal, View, Text, windowSize } from "nsh"
import { IconButton } from "./Button"
import { DialogFrame } from "./Dialog"

export interface ImageViewerProps {
  src: string
  label: string
  id: string
  height: number
}
const clip = (n: number, max: number) => Math.max(-max, Math.min(n, max))
export function viewportAt(width: number, height: number, scale: number, x: number, y: number) {
  const z = Math.min(8, Math.max(1, scale))
  return { z, x: clip(x, (width * (z - 1)) / 2), y: clip(y, (height * (z - 1)) / 2) }
}
export function ImageViewer(p: ImageViewerProps) {
  const width = signal(0),
    pos = signal({ z: 1, x: 0, y: 0 })
  let start = pos()
  function zoom(z: number, x = width() / 2, y = p.height / 2) {
    const old = pos(),
      ratio = Math.max(1, Math.min(8, z)) / old.z
    pos.set(
      viewportAt(
        width(),
        p.height,
        z,
        old.x * ratio + (x - width() / 2) * (1 - ratio),
        old.y * ratio + (y - p.height / 2) * (1 - ratio),
      ),
    )
  }
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => pos().z > 1,
    onPanResponderGrant: () => {
      start = pos()
    },
    onPanResponderMove: (_, g) => pos.set(viewportAt(width(), p.height, start.z, start.x + g.dx, start.y + g.dy)),
  })
  return (
    <View class="gap-1">
      <View
        testID={p.id}
        {...pan.panHandlers}
        class="relative w-full overflow-hidden rounded-xl bg-muted"
        focusable
        accessible
        accessibilityLabel={p.label}
        style={{ height: p.height }}
        onLayout={(e) => width.set(e.bounds.size.width)}
        onWheel={(e) =>
          zoom(pos().z * Math.exp(-e.delta.y * (e.deltaMode === "lines" ? 0.14 : 0.006)), e.position.x, e.position.y)
        }
        onPinch={(e) => zoom(pos().z * (1 + e.delta), e.position.x, e.position.y)}
        onKeyDown={(e) => {
          const { z, x, y } = pos()
          if (e.key === "0" || e.key === "Escape") zoom(1)
          if (e.key === "+" || e.key === "=") zoom(z * 1.25)
          if (e.key === "-") zoom(z / 1.25)
          if (e.key.startsWith("Arrow"))
            pos.set(
              viewportAt(
                width(),
                p.height,
                z,
                x + (e.key === "ArrowLeft" ? 32 : e.key === "ArrowRight" ? -32 : 0),
                y + (e.key === "ArrowUp" ? 32 : e.key === "ArrowDown" ? -32 : 0),
              ),
            )
        }}
      >
        <Image
          class="absolute pointer-events-none"
          accessibilityLabel={p.label}
          src={p.src}
          style={{
            objectFit: "contain",
            width: width() * pos().z,
            height: p.height * pos().z,
            left: (width() * (1 - pos().z)) / 2 + pos().x,
            top: (p.height * (1 - pos().z)) / 2 + pos().y,
          }}
        />
      </View>
      <View class="flex-row items-center justify-center gap-2">
        <IconButton
          id={p.id + "-minus"}
          icon="minus"
          label="−"
          disabled={pos().z <= 1}
          onPress={() => zoom(pos().z / 1.25)}
        />
        <View role="button" focusable accessible accessibilityLabel="100%" onPress={() => zoom(1)}>
          <Text testID={p.id + "-scale"} class="text-xs text-muted-foreground">
            {Math.round(100 * pos().z) + "%"}
          </Text>
        </View>
        <IconButton
          id={p.id + "-plus"}
          icon="plus"
          label="+"
          disabled={pos().z >= 8}
          onPress={() => zoom(pos().z * 1.25)}
        />
        <IconButton id={p.id + "-reset"} icon="focus" label="100%" onPress={() => zoom(1)} />
      </View>
    </View>
  )
}
export function ImageDialog(p: { src: string; title: string; close: () => void }) {
  return (
    <DialogFrame title={p.title} variant="preview" onDismiss={p.close}>
      <View testID="image-preview" class="gap-2 rounded-2xl border border-border bg-background p-3 shadow-lg">
        <View class="flex-row items-center pl-2">
          <Text class="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{p.title}</Text>
          <IconButton icon="close" id="close-preview" label={labels().close} onPress={p.close} />
        </View>
        <ImageViewer
          src={p.src}
          label={p.title}
          id="zoom-image"
          height={Math.max(60, Math.min(windowSize().height * 0.72, windowSize().height - 154))}
        />
      </View>
    </DialogFrame>
  )
}
