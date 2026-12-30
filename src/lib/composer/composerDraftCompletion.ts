import { Extension } from "@tiptap/core"
import { closeHistory } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import type { DraftCompletion } from "@services/chat/draftCompletion"
import { composerSlice, composerText } from "./composerDocument"

const debounceMs = 700
type Suggestion = { completion: DraftCompletion; suffix: string }
type Attempt = { completion: DraftCompletion; doc: ProseMirrorNode; timer?: number }
const key = new PluginKey<Suggestion | null>("composer-draft-completion")

export function refreshDraftCompletion(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(key, null))
}

function atDraftEnd({ doc, selection }: EditorState): boolean {
  return selection.empty && selection.to === doc.content.size - 1
}

function canSuggest(view: EditorView): boolean {
  return !view.isDestroyed && !view.composing && view.dom.dataset.composing !== "true"
    && view.hasFocus() && atDraftEnd(view.state)
}

export const ComposerDraftCompletion = Extension.create<{
  getCompletion: () => DraftCompletion | undefined
  announce: (suffix: string) => void
}>({
  name: "composerDraftCompletion",
  addOptions: () => ({ getCompletion: () => undefined, announce: () => {} }),
  addProseMirrorPlugins() {
    const { getCompletion, announce } = this.options
    let attempt: Attempt | undefined

    function cancel() {
      if (!attempt) return
      window.clearTimeout(attempt.timer)
      attempt = undefined
    }

    function schedule(view: EditorView) {
      const completion = getCompletion()
      if (!completion || !canSuggest(view)) { cancel(); return }
      const { doc } = view.state
      if (attempt?.doc === doc && attempt.completion === completion) return
      cancel()

      const draft = composerText(doc)
      const current: Attempt = { completion, doc }
      attempt = current
      const valid = () => attempt === current && getCompletion() === completion && canSuggest(view) && view.state.doc === doc
      const show = (suffix: string | null) => {
        if (suffix?.trim() && valid()) {
          view.dispatch(view.state.tr.setMeta(key, { completion, suffix } satisfies Suggestion))
        }
      }
      const cached = completion.select(draft)
      if (cached) void cached.then(show)
      else current.timer = window.setTimeout(() => {
        if (valid()) void completion.predict(draft).then(show)
      }, debounceMs)
    }

    function dismiss(view: EditorView) {
      if (key.getState(view.state)) refreshDraftCompletion(view)
    }

    return [new Plugin<Suggestion | null>({
      key,
      state: {
        init: () => null,
        apply: (transaction, suggestion, _previous, state) => {
          if (transaction.docChanged || !atDraftEnd(state)) return null
          const next = transaction.getMeta(key) as Suggestion | null | undefined
          return next === undefined ? suggestion : next
        },
      },
      props: {
        attributes(state) {
          const suggestion = key.getState(state)
          return { class: suggestion && suggestion.completion === getCompletion() ? "has-draft-completion" : "" }
        },
        decorations(state) {
          const suggestion = key.getState(state)
          if (!suggestion || suggestion.completion !== getCompletion()) return null
          const widget = Decoration.widget(state.selection.to, (view) => {
            const element = view.dom.ownerDocument.createElement("span")
            element.setAttribute("data-draft-completion", "")
            element.setAttribute("aria-hidden", "true")
            element.textContent = suggestion.suffix
            return element
          }, { side: 1, ignoreSelection: true, key: suggestion.suffix })
          return DecorationSet.create(state.doc, [widget])
        },
        handleKeyDown(view, event) {
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !canSuggest(view)) return false
          const suggestion = key.getState(view.state)
          if (event.key === "Escape") {
            getCompletion()?.dismiss(composerText(view.state.doc))
            cancel()
            dismiss(view)
            return !!suggestion
          }
          if (!suggestion || suggestion.completion !== getCompletion() || event.repeat
            || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
            || (event.key !== "Tab" && event.key !== "ArrowRight")) return false

          const transaction = closeHistory(view.state.tr)
            .replaceSelection(composerSlice(suggestion.suffix, view.state.schema))
          suggestion.completion.dismiss(composerText(transaction.doc))
          cancel()
          view.dispatch(transaction.scrollIntoView())
          return true
        },
        handleDOMEvents: {
          focus(view) { schedule(view); return false },
          blur(view) { cancel(); dismiss(view); return false },
          compositionstart(view) { cancel(); dismiss(view); return false },
          compositionend(view) {
            // The editor clears its composition guard on the next frame.
            window.requestAnimationFrame(() => schedule(view))
            return false
          },
        },
      },
      view: () => ({
        update(view, previous) {
          if (previous.doc !== view.state.doc) getCompletion()?.select(composerText(view.state.doc))
          const suggestion = key.getState(view.state)
          announce(suggestion && suggestion.completion === getCompletion() ? suggestion.suffix : "")
          schedule(view)
        },
        destroy() { cancel(); announce("") },
      }),
    })]
  },
})
