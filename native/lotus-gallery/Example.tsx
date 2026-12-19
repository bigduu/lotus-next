import { Text, View, type JSX } from "nsh"
import { Card } from "../lotus-kit"

export function Example(props: { title: string; components: string; children: JSX.Element }) {
  return (
    <Card gap={4}>
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <Text class="text-base font-semibold text-foreground">{props.title}</Text>
        <Text class="font-mono text-xs text-muted-foreground">{props.components}</Text>
      </View>
      {props.children}
    </Card>
  )
}
