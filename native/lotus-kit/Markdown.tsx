import { Text, View, token } from "nsh"
import { TextView, type TextViewCodeBlock } from "nsh/base"
import { labels } from "./labels"

function FencedCode(props: { block: TextViewCodeBlock }) {
  return (
    <View
      class="w-full min-w-0 gap-1 rounded-xl border border-border p-1.5"
      style={{ backgroundColor: token("sidebar") }}
    >
      <If when={Boolean(props.block.language)}>
        <Text class="h-5 px-1 font-mono text-xs text-muted-foreground">{props.block.language}</Text>
      </If>
      <TextView
        class="w-full min-w-0"
        selectable
        codeBlockLanguageLabel={false}
        document={{ blocks: [{ ...props.block, type: "codeBlock", wrap: false }] }}
        classes={{ codeBlock: "rounded-md border border-border bg-background", codeBlockCode: "font-mono text-sm" }}
        styles={{
          codeBlock: { backgroundColor: token("background"), padding: 0 },
          codeBlockCode: { paddingHorizontal: 12, paddingVertical: 10 },
        }}
        codeBlockActions={[{ id: "copy", label: labels().copyCode }]}
      />
    </View>
  )
}

export interface MarkdownProps {
  id?: string
  content: string
  streaming?: boolean
  onLink?: (url: string) => void
}

/** Links are only reported back to the application. No network or HTML rendering. */
export function Markdown(props: MarkdownProps) {
  return (
    <TextView
      testID={props.id}
      class="w-full min-w-0"
      selectable
      markdown={props.content}
      options={{ streaming: !!props.streaming, html: false, images: false }}
      links="report"
      onLinkPress={(e) => props.onLink?.(e.url)}
      classes={{
        paragraph: "text-base text-foreground",
        heading: "font-semibold text-foreground",
        heading1: "text-2xl",
        heading2: "text-xl",
        heading3: "text-lg",
        code: "rounded bg-muted font-mono text-sm",
        codeBlock: "rounded-xl border border-border bg-card",
        codeBlockCode: "font-mono text-sm",
        blockquote: "border-l-2 border-border pl-3 text-muted-foreground",
      }}
      renderCodeBlock={(block) => <FencedCode block={block} />}
    />
  )
}
