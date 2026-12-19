import { hint } from "../lotus-kit"
import { Canvas, Text, View, token } from "nsh"
import { getUsagePercentage, getUsageDenominator, getPrefixCachePercentage } from "../../src/shared/types/tokenUsage"
import type { Conversation } from "./conversation"

export function ContextRing(props: { chat: Conversation }) {
  const usage = () => props.chat.info()?.tokenUsage
  const pct = () => {
    const u = usage()
    if (!u || !getUsageDenominator(u)) return null
    return Math.round(u.contextPressure ? getUsagePercentage(u) : Math.min(100, getUsagePercentage(u)))
  }
  const cached = () => {
    const u = usage(),
      rate = u?.prefixCache && getPrefixCachePercentage(u.prefixCache)
    if (rate != null && Number.isFinite(rate)) return "Cache " + Math.round(rate) + "%"
    return typeof u?.cacheReadInputTokens === "number" ? "Cache --" : ""
  }
  const hintText = () => {
    const u = usage()
    return u
      ? "上下文用量  " +
          (u.contextPressure?.estimatedInputTokens ?? u.totalTokens) +
          " / " +
          getUsageDenominator(u) +
          "    " +
          cached()
      : ""
  }
  return (
    <If when={pct() !== null}>
      <View
        accessible
        focusable
        role="button"
        testID="context-ring"
        accessibilityLabel={hintText()}
        tooltip={hint(hintText())}
        onPress={() => props.chat.inspect("details")}
        class="h-8 flex-row items-center gap-1.5 rounded-lg px-1.5 hover:bg-accent"
      >
        <Canvas
          style={{ width: 16, height: 16 }}
          draw={(ctx) => {
            ctx.lineWidth = 2
            ctx.lineCap = "round"
            ctx.strokeStyle = token("border")
            ctx.beginPath()
            ctx.arc(8, 8, 6, 0, 2 * Math.PI)
            ctx.stroke()
            ctx.strokeStyle = token("foreground")
            ctx.beginPath()
            ctx.arc(8, 8, 6, -Math.PI / 2, -Math.PI / 2 + Math.min(1, (pct() ?? 0) / 100) * Math.PI * 2)
            ctx.stroke()
          }}
        />
        <Text class="text-sm text-muted-foreground">{pct()}%</Text>
        <Text class="text-xs text-muted-foreground">{cached()}</Text>
      </View>
    </If>
  )
}
