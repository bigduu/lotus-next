import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { createRetryableImport } from "@/runtime/createRetryableImport"
import { Button } from "../ui/button"
import type { SessionContentSearch } from "./SessionContentSearch"
import { createUiText } from "./uiText"

const searchUrl = "./SessionContentSearch.tsx"
const loadSearch = createRetryableImport<typeof import("./SessionContentSearch")>(
  () => import("./SessionContentSearch"),
  attempt => import(/* @vite-ignore */ `${searchUrl}?message-search-retry=${attempt}`),
)

export function LazySessionContentSearch(props: ComponentProps<typeof SessionContentSearch>) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  return <Show when={attempt()} keyed>{(_attempt) => {
    const Search = lazy(loadSearch, { export: "SessionContentSearch" })
    return <Errored fallback={() => <>
      <div class="flex flex-wrap items-center gap-2 px-2 py-1 text-xs">
        <p role="status">{text("session_content_search_unavailable")}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>
          {text("retry_b8784c8d")}
        </Button>
      </div>
      {props.emptySessions}
    </>}>
      <Loading fallback={<p role="status" class="px-2 py-1 text-xs text-muted-foreground">{text("session_content_search_loading")}</p>}>
        <Search {...props} />
      </Loading>
    </Errored>
  }}</Show>
}
