import { InlineImage, Diagram } from "./Media"
import { Text, View, token, type JSX } from "nsh"
import { TextView, type TextViewCodeBlock, type TextViewDocument, type TextViewSelectionEvent } from "nsh/base"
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

export type MarkdownSelection = TextViewSelectionEvent

export interface MarkdownProps {
  id?: string
  content: string
  streaming?: boolean
  allowImages?: boolean
  onLink?: (url: string) => void
  enhanced?: {
    document: TextViewDocument
    render: (block: TextViewCodeBlock, fallback: () => JSX.Element) => JSX.Element
  }
  onSelectionChange?: (event: MarkdownSelection) => void
}

/** No HTML. Remote image loads require an explicit choice in an enabled context. */
export function Markdown(props: MarkdownProps) {
  return (
    <TextView
      testID={props.id}
      class="w-full min-w-0"
      selectable
      onSelectionChange={props.onSelectionChange}
      markdown={props.enhanced ? undefined : props.content}
      document={props.enhanced?.document}
      options={{ streaming: !!props.streaming, html: false, images: !!props.allowImages }}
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
      renderImage={(image) => <InlineImage src={image.src} alt={image.alt} />}
      renderCodeBlock={(block) =>
        block.language?.toLowerCase() === "mermaid" ? (
          <Diagram code={block.code} streaming={props.streaming} fallback={() => <FencedCode block={block} />} />
        ) : block.id && props.enhanced ? (
          props.enhanced.render(block, () => <FencedCode block={block} />)
        ) : (
          <FencedCode block={block} />
        )
      }
    />
  )
}
