# Reading a long local reply

## Reproduce

Use Node 24, Playwright Chromium and the [paired chat setup](../verification.md#paired-chat).
Set `LOTUS_REAL_CHAT_BINARY` and `LOTUS_REAL_BAMBOO_REVISION` for a local Bamboo build.
The provider runs on loopback with synthetic content. No workspace or Project is selected.

```sh
npm run build
npx playwright test --config=playwright.chat-pair.config.ts -g 'local JSONL stream'
LOTUS_PROFILE_READING=1 npx playwright test --config=playwright.chat-pair.config.ts -g 'local JSONL stream'
```

The first run sends 42 sections, scrolls up once on desktop and phone widths,
and checks the first fully visible heading and its pixel offset across completion.
It also checks explicit return to latest and a separate run with no reader input.

The second run writes `reading.trace.json` and `reading.json` per case under
`test-results-real-bamboo-local-pair`. Open the traces in Chromium's Performance panel.
Use the sending and wheel marks, then find the task containing the committed mark
(the first saved Markdown subtree). The summary records Long Tasks and event delivery
delays in milliseconds. Keep the two reports together. The next run replaces the directory.

## Reference recording

Lotus production assets with the reader fix on top of 60483331, Bamboo
c072f6b0e, Chromium 151.0.7922.34, 390 × 844, 4× CPU slowdown.
A fresh browser context received 110 chunks of numbered Chinese prose, headings,
inline code, links and a JavaScript fence every sixth section. The control replaced
Markdown punctuation with ASCII letters. Both payloads used 28,693 UTF-8 bytes
and the same 95 ms provider delay. These are single lab runs with tracing enabled.

| Measurement | Markdown | Plain |
| --- | ---: | ---: |
| Long Tasks from send through the saved reply check | 57 | 26 |
| Combined Long Task duration | 5,759 ms | 1,809 ms |
| Longest task | 939 ms | 191 ms |
| Longest task after the wheel input | 321 ms | 191 ms |
| Wheel event delivery delay | 17 ms | 23 ms |
| Shift key delivery delay during reading | 7 ms | 34 ms |
| Style updates before the commit task | 360 ms | 453 ms |
| Layout before the commit task | 880 ms | 894 ms |
| Paint before the commit task | 581 ms | 479 ms |
| Commit task including replacement | 321 ms | 191 ms |
| Layout inside that task | 78 ms | 42 ms |

The 939 ms stall began 881 ms after send. Of 3,066 CPU samples in that task,
3,020 included the Shiki highlighting stack. The scroll happened later.
From the wheel mark up to the commit task, Markdown parsing and repair accounted
for 7,010 of 27,775 samples (25%), and Solid or Markdown rendering accounted for
7,822 (28%). The corresponding control shares were 4,654 of 23,221 (20%) and
4,950 (21%). In the Markdown commit task, 244 of 1,069 samples involved parsing
and 787 involved rendering. The expensive cold highlight and repeated parsing
remain opportunities for separate performance work. The scroll fix addresses
position and does not claim a reduction in CPU time.

For attribution, build a separate copy with `npx vite build --sourcemap hidden --outDir ../trace-assets`
and verify the JavaScript bytes match before mapping V8 call frames. Classify each
stack once, in order of highlighting (Shiki, TextMate or Oniguruma), parsing
(markdownTree, remark, mdast, micromark, remend, hast or unified), then Solid,
Markdown rendering or prose reveal. Totals include idle, browser and other samples.
Style, layout and paint are timeline durations and can overlap sampled stacks.
Input delays describe dispatch to a listener. They do not measure time to paint.

## Scroll diagnosis

On dev, the first measurement of the saved row added its height change to a
reader already inside the live reply. At 390 px the requested scroll offset
went from 2,812 to 10,541 px and clamped at 7,382 px. The reader moved from
section 16 to 41. On desktop, section 13 became 106 in the longer run.
The corrected layout uses the same gap before and after commitment and preserves
the measured offset. A separate late wheel check at section 41 of 42 exercised
the deferred measurement path. The jump button follows actual distance while
automatic clamping leaves the reader's follow preference alone.
