import { Canvas, Path2D, token } from "nsh"

const strokes = {
  branch: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 0c0 8-12 4-12 7M6 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  stageTodo: "M12 3a9 9 0 1 0 .01 0",
  stageDoing: "M12 3a9 9 0 1 0 .01 0M12 9a3 3 0 1 0 .01 0",
  stageTesting: "M10 3h4M18 5l2 2M21 11v3M19 18l-2 2M13 21h-3M6 19l-2-2M3 13v-3M5 6l2-2M9 12l2 2 4-4",
  stageDone: "M12 3a9 9 0 1 0 .01 0M8 12l3 3 5-6",
  board: "M3 4h18v16H3ZM8 8v6M12 8v3M16 8v8",
  bolt: "M14 2 4 14h7l-1 8 10-12h-7Z",
  minus: "M5 12h14",
  plus: "M12 4v16M4 12h16",
  clip: "M21 11l-9 9a6.4 6.4 0 0 1-9-9l9-9a4.5 4.5 0 0 1 6.4 6.4L10 17a2.4 2.4 0 0 1-3.4-3.4l8.5-8.5",
  split: "M3 4h18v16H3ZM12 4v16",
  download: "M12 3v13M7 11l5 5 5-5M4 16v5h16v-5",
  exchange: "M3 7h18l-4-4m4 14H3l4 4M21 7l-4 4M3 17l4-4",
  terminal: "M3 5l7 7-7 7M12 19h9",
  image: "M3 3h18v18H3ZM3 17l5-5 4 4 4-6 5 7M8 8h.1",
  tune: "M4 6h4m4 0h8M4 18h8m4 0h4M8 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  bell: "M4 17h16l-2-3V9a6 6 0 1 0-12 0v5ZM10 20q2 2 4 0",
  cpu: "M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3",
  gauge: "M3 18a10 10 0 1 1 18 0ZM12 14l5-5",
  plug: "M9 3v5m6-5v5M6 8h12v4a6 6 0 0 1-6 6v3m0-3a6 6 0 0 1-6-6Z",
  blocks: "M3 5h7v7H3Zm0 10h7v6H3Zm10 0h7v6h-7ZM17 2l5 5-5 5-5-5Z",
  book: "M12 6q-5-3-10-1v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  page: "M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h5",
  database: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  globe: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0h20M12 2q-9 10 0 20 9-10 0-20",
  network: "M9 3h6v5H9ZM3 16h6v5H3Zm12 0h6v5h-6ZM12 8v4m-6 4v-4h12v4",
  monitor: "M3 4h18v13H3Zm9 13v4m-4 0h8",
  share:
    "M3 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0m0 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0M9 11l6-4m-6 6 6 4",
  chart: "M3 3v18h18M8 17v-5m5 5V5m5 12V9",
  sun: "M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  moon: "M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10",
  fade: "M6 8l6-5 6 5M6 16l6 5 6-5",
  language: "M3 5h11M8 3v2m4 0Q10 13 3 17M5 8q2 4 6 6M11 21l5-12 5 12m-8-4h6",
  keyboard: "M2 5h20v14H2ZM6 9h.5m3 0h.5m3 0h.5m3 0h.5M6 12h.5m3 0h.5m3 0h.5m3 0h.5M8 15h8",
  palette: "M12 2a10 10 0 1 0 0 20c4 0-2-6 3-6h2c8 0 5-14-5-14ZM7 11h.1M10 7h.1M15 7h.1M18 11h.1",
  arrowLeft: "M20 12H4M11 5l-7 7 7 7",
  back: "M15 18l-6-6 6-6",
  next: "M9 18l6-6-6-6",
  check: "M20 6 9 17l-5-5",
  clear: "M18 6 6 18M6 6l12 12",
  reset: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5",
  ultra: "M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z",
  alert: "M12 2a10 10 0 1 0 .01 0M12 7v6m0 4h.01",
  brand:
    "M10.5 21c-2.4 1.7-5.7.7-7-1.8-1.5-2.8-.3-5.9 2.3-7.2-.4-3 1.8-5.6 4.8-5.3a5.8 5.8 0 0 1 10.8 0c3-.3 5.2 2.3 4.8 5.3 2.6 1.3 3.8 4.4 2.3 7.2-1.3 2.5-4.6 3.5-7 1.8M16 6.5c-2.6 2.7-2.6 5.2 0 7.5 2.6-2.3 2.6-4.8 0-7.5ZM7.5 12.5c.3 4.3 2.6 6.3 6.4 5.5-.6-3.7-2.8-5.5-6.4-5.5ZM24.5 12.5c-.3 4.3-2.6 6.3-6.4 5.5.6-3.7 2.8-5.5 6.4-5.5ZM16 14v8c0 3.2-2.2 5.7-5.5 6.5M16 22c0 3.2 2.2 5.7 5.5 6.5M11 15.5l5 6 5-6M6 29.5c6.7-2 13.3-2 20 0",
  chat: "M5 4h14q2 0 2 2v10q0 2-2 2H8l-5 3V6q0-2 2-2Z",
  edit: "M13 6l5 5M4 20l4.8-1L21 6.8a2 2 0 0 0 0-2.8L20 3a2 2 0 0 0-2.8 0L5 15.2Z",
  new: "M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M9 15l1-4 9-9 3 3-9 9Z",
  settings:
    "M12 8a4 4 0 1 0 .01 0M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2M12 4a8 8 0 1 0 .01 0",
  search: "M10 3a7 7 0 1 0 .01 0M15 15l6 6",
  folder: "M2 6q0-2 2-2h6l3 3h7q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 10h20",
  panel: "M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4Q3 3 4 3ZM13 3v18M18 9l-2 3 2 3",
  right: "M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4Q3 3 4 3ZM11 3v18M8 9l-2 3 2 3",
  more: "M4 12h.1M12 12h.1M20 12h.1",
  close: "M6 6l12 12M18 6 6 18",
  down: "M6 9l6 6 6-6",
  send: "M12 20V4M5 11l7-7 7 7",
  stop: "M6 6h12v12H6Z",
  refresh: "M3 4v6h6M3 10a9 9 0 1 1 1 7",
  history: "M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l4 2",
  shield: "M12 2l8 4v6q0 6-8 10-8-4-8-10V6ZM12 8v4M12 16v.1",
  copy: "M9 9h12v12H9ZM15 5V3H3v12h2",
  pin: "M12 16v6M7 3h10v3l-2 1v5l4 3v1H5v-1l4-3V7L7 6Z",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
  stars: "M9 5l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM18 2v6M15 5h6M19 16v5M16.5 18.5h5",
  calendar: "M3 5h18v16H3ZM7 2v6M17 2v6M3 10h18M8 15h.1M12 15h.1M16 15h.1",
  help: "M12 2a10 10 0 1 0 .01 0M9 9a3 3 0 1 1 4 3q-1 .5-1 2M12 17v.1",
  focus: "M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5",
  target: "M12 2a10 10 0 1 0 .01 0M12 6a6 6 0 1 0 .01 0M12 10a2 2 0 1 0 .01 0",
  list: "M10 5h11M10 12h11M10 19h11M3 5l1 1 2-2M3 12l1 1 2-2M3 19l1 1 2-2",
}
export type Glyph = keyof typeof strokes
export const glyphNames: readonly Glyph[] = Object.freeze(Object.keys(strokes) as Glyph[])

export interface IconProps {
  name: Glyph
  size?: number
  color?: string
}

export function Icon(props: IconProps) {
  return (
    <Canvas
      accessible={false}
      class="pointer-events-none shrink-0"
      style={{ width: props.size ?? 16, height: props.size ?? 16 }}
      draw={(ctx, size) => {
        const axis = props.name === "brand" ? 32 : 24
        ctx.scale(size.width / axis, size.height / axis)
        ctx.strokeStyle = props.color ?? token("muted-foreground")
        ctx.lineWidth = props.name === "more" ? 3.5 : 1.7
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        ctx.stroke(new Path2D(strokes[props.name]))
      }}
    />
  )
}
