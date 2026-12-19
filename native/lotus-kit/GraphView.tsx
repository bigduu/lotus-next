import { labels } from "./labels"
import { Canvas, Path2D, Scroll, View, Text, computed, signal, token, type JSX } from "nsh"
import { IconButton } from "./Button"
import { focusRing } from "./tokens"

export interface GraphLayout {
  width: number
  height: number
  nodeWidth: number
  nodeHeight: number
  positions: Map<string, { x: number; y: number }>
  edges: { path: string; from: string; to: string; kind: string }[]
}
export interface GraphViewProps {
  id: string
  layout: GraphLayout
  nodes: { id: string; title: string; subtitle?: string; done?: boolean; active?: boolean }[]
  selected?: string
  select?: (id: string) => void
  labels?: { zoomIn: string; zoomOut: string; fit: string }
  children?: JSX.Element
}

export function GraphView(p: GraphViewProps) {
  const zoom = signal<number | "fit" | null>(null),
    available = signal(360)
  const ratio = computed(() => Math.min(1, available() / Math.max(1, p.layout.width)))
  const scale = computed(() => {
    const mode = zoom()
    return mode === "fit" ? ratio() : (mode ?? Math.max(0.72, ratio()))
  })
  function adjust(factor: number) {
    zoom.set(Math.max(Math.min(0.25, ratio()), Math.min(2, scale() * factor)))
  }
  const nodes = computed(() =>
    p.nodes.flatMap((n) => {
      const point = p.layout.positions.get(n.id)
      return point ? [{ ...n, ...point }] : []
    }),
  )
  const size = () => ({ width: p.layout.width * scale(), height: p.layout.height * scale() })
  return (
    <View class="gap-1" onLayout={(e) => available.set(Math.max(1, e.bounds.size.width - 2))}>
      <View class="flex-row flex-wrap items-center justify-between gap-1">
        <View class="min-w-0 shrink">{p.children}</View>
        <View class="flex-row items-center gap-1">
          <IconButton
            icon="minus"
            id={p.id + "-out"}
            label={p.labels?.zoomOut ?? labels().zoomOut}
            onPress={() => adjust(0.8)}
          />
          <View role="button" accessible focusable accessibilityLabel="100%" onPress={() => zoom.set(1)}>
            <Text class="text-xs text-muted-foreground">{Math.round(scale() * 100) + "%"}</Text>
          </View>
          <IconButton
            icon="plus"
            id={p.id + "-in"}
            label={p.labels?.zoomIn ?? labels().zoomIn}
            onPress={() => adjust(1.25)}
          />
          <IconButton
            icon="focus"
            id={p.id + "-fit"}
            label={p.labels?.fit ?? labels().fit}
            onPress={() => zoom.set("fit")}
          />
        </View>
      </View>
      <Scroll
        horizontal
        testID={p.id + "-viewport"}
        class="rounded-xl border border-border bg-muted"
        style={{ height: size().height + 2 }}
      >
        <View class="items-center" style={{ width: Math.max(available(), size().width) }}>
          <View testID={p.id} class="relative" style={size()}>
            <Canvas
              class="absolute inset-0"
              draw={(ctx) => {
                ctx.scale(scale(), scale())
                for (const edge of p.layout.edges) {
                  const hot = p.selected === edge.to || p.selected === edge.from
                  ctx.lineWidth = hot ? 2 : 1.4
                  ctx.globalAlpha = hot || !p.selected ? 1 : 0.35
                  ctx.strokeStyle = token(hot ? "primary" : "muted-foreground")
                  ctx.setLineDash(edge.kind === "step" ? [5, 4] : [])
                  ctx.stroke(new Path2D(edge.path))
                  const end = /L ([-.\d]+) ([-.\d]+)$/.exec(edge.path)
                  if (edge.kind === "dependency" && end) {
                    const x = Number(end[1]),
                      y = Number(end[2])
                    ctx.fillStyle = token(hot ? "primary" : "muted-foreground")
                    ctx.beginPath()
                    ctx.moveTo(x - 4, y)
                    ctx.lineTo(x + 4, y)
                    ctx.lineTo(x, y + 8)
                    ctx.closePath()
                    ctx.fill()
                  }
                }
              }}
            />
            <Each of={nodes()} key={(n) => n.id}>
              {(node) => (
                <View
                  testID={p.id + "-node-" + node().id}
                  role="button"
                  accessible
                  focusable={!!p.select}
                  accessibilityLabel={[node().title, node().subtitle].filter(Boolean).join(" · ")}
                  accessibilityState={{ selected: p.selected === node().id }}
                  onPress={() => p.select?.(node().id)}
                  focusVisibleStyle={focusRing()}
                  class="absolute justify-center overflow-hidden rounded-xl border bg-background"
                  style={{
                    left: node().x * scale(),
                    top: node().y * scale(),
                    width: p.layout.nodeWidth * scale(),
                    height: p.layout.nodeHeight * scale(),
                    paddingHorizontal: 10 * scale(),
                    borderColor: token(p.selected === node().id ? "primary" : "border"),
                    borderWidth: p.selected === node().id ? 2 : 1,
                  }}
                >
                  <Text class="line-clamp-2 font-medium text-foreground" style={{ fontSize: 13 * scale() }}>
                    {node().title}
                  </Text>
                  <If when={!!node().subtitle}>
                    <View class="flex-row items-center gap-1" style={{ marginTop: 5 * scale() }}>
                      <Text
                        class={
                          node().done ? "text-green-600" : node().active ? "text-blue-500" : "text-muted-foreground"
                        }
                        style={{ fontSize: (node().done ? 13 : 9) * scale() }}
                      >
                        {node().done ? "✓" : "●"}
                      </Text>
                      <Text
                        class={node().done ? "truncate font-medium text-green-600" : "truncate text-muted-foreground"}
                        style={{ fontSize: 12 * scale() }}
                      >
                        {node().subtitle}
                      </Text>
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </View>
      </Scroll>
    </View>
  )
}
