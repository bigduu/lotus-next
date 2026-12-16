import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import {
  searchSessionContent,
  type SessionContentMatch,
  SESSION_CONTENT_SEARCH_MAX_QUERY_CHARS,
} from "@services/chat/sessionContentSearch"
import { createUiText } from "./uiText"

const SEARCH_DELAY_MS = 250

type SearchState = {
  query: string
  result: SessionContentMatch[] | "unavailable"
}

export function SessionContentSearch(props: {
  query: string
  emptySessions: JSX.Element
  onSelect: (match: SessionContentMatch) => void
}) {
  const text = createUiText()
  const [state, setState] = createSignal<SearchState>()
  const tooLong = createMemo(() => Array.from(props.query).length > SESSION_CONTENT_SEARCH_MAX_QUERY_CHARS)
  const result = () => {
    if (tooLong()) return "too-long"
    const current = state()
    return current?.query === props.query ? current.result : undefined
  }
  const matches = () => {
    const current = result()
    return Array.isArray(current) ? current : []
  }

  createEffect(() => [props.query, tooLong()] as const, ([query, invalid]) => {
    setState(undefined)
    if (!query || invalid) return
    const controller = new AbortController()
    const publish = (result: SearchState["result"]) => {
      if (!controller.signal.aborted && props.query === query) setState({ query, result })
    }
    const timer = setTimeout(() => {
      void searchSessionContent(query, controller.signal).then(publish, () => publish("unavailable"))
    }, SEARCH_DELAY_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  })

  const status = () => {
    const current = result()
    if (current === "too-long") return text("session_content_search_query_too_long", { max: SESSION_CONTENT_SEARCH_MAX_QUERY_CHARS })
    if (current === undefined) return text("session_content_search_loading")
    if (current === "unavailable") return text("session_content_search_unavailable")
    return current.length ? null : text("session_content_search_empty")
  }

  return <>
    <section aria-label={text("session_content_search_matches")} class="mb-2">
      <h2 class="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">{text("session_content_search_matches")}</h2>
      <Show when={status()}>{(message) => <p role="status" class="px-2 py-1 text-xs text-muted-foreground">{message()}</p>}</Show>
      <Show when={matches().length > 0}><div class="sidebar-search-result">
        <For each={matches()} keyed={(match) => JSON.stringify([match.session_id, match.message_id])}>{(match) => (
          <button type="button" class="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => props.onSelect(match())}>
            <span class="block truncate text-sm font-medium">{match().session_title}</span>
            <span class="line-clamp-2 break-words text-xs text-muted-foreground">{match().content_preview}</span>
          </button>
        )}</For>
      </div></Show>
    </section>
    <Show when={result() !== undefined && !matches().length}>{props.emptySessions}</Show>
  </>
}
