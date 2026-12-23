# Lotus UI v5

Ask for an interactive calculation in ordinary chat, or use `/ui` to include the editable component reference. Turning off automatic interactive answers omits the guidance. The renderer can still display explicit requests and history.

## Writing an answer

Only a closed, unindented, top-level `lotus-jsx` fence in assistant chat text opts in. Write the body of a synchronous function. Plain `jsx` samples, quotes, tool output and unfinished code stay inert.

```lotus-jsx
const [n, setN] = useValue("cups", 2)
return <Stack>
  <Slider label="Cups" min={1} max={10} value={n} onChange={setN} />
  <Row>
    <Button onClick={() => setN(v => Math.min(10, v + 1))}>Add one</Button>
    <Button onClick={() => setN(1)}>Minimum</Button>
  </Row>
</Stack>
```

Use another region in the same prose segment to show the result.

```lotus-jsx
const [n] = useValue("cups", 2)
return <Metric label="Total" value={25*n} unit="CNY" />
```

- Use `useState(initial)` for local state and `useValue(key, initial)` for shared state. Keep hook order stable and values JSON serializable. Rendering must be deterministic. A fresh QuickJS context rebuilds callbacks for each interaction. Setters accept a value or updater function.
- Layout supports fragments, function components, Stack, Row, Grid (cols 2–4), Box, Heading, Text and Badge. Use accent or warm tones. Metric takes label, value and an optional unit.
- Slider, Tabs and Checkbox send a number, selected option or boolean to `onChange`. Tabs takes options and value. Checkbox takes checked. Button uses `onClick`. Callbacks receive no browser event.
- Chart takes title, kind and points. Table takes title, columns and rows. Both reuse native data validation. Simple SVG geometry supports g, rect, circle, ellipse, line, polygon, polyline, path and text. URLs, arbitrary HTML, styles and imports are unsupported.
- Closed regions can be used as the rest of the reply streams. State transfers to matching history in the same viewport. Reopening the session starts from the model's initial values.

## Native evidence and approvals

Keep existing `lotus-ui` JSON v1–v4. It can appear alongside JSX. For example, use this separate fence for recorded file changes.

```lotus-ui
{"version":4,"blocks":[{"type":"diff","source":"turn.fileChanges"}]}
```

Session tasks, changes, retries and approvals use the existing native components and Bamboo policy. Generated controls have no connection to task APIs, the user's filesystem, the DOM or network. Inspect generated calculations before relying on them.

## Runtime limits

The worker loads Sucrase and the QuickJS asm.js build on demand under Bamboo's existing script policy. The guest receives only its sources, serialized local state and local events. The client validates the returned tree before mapping nodes to components. No model script runs in the browser's JavaScript realm.

Each prose segment admits four regions of up to 12,000 UTF-16 code units each. The group shares a 12 MiB guest heap limit, 384 KiB stack limit, 80 ms interrupt deadline, 65,536 code unit result limit, 320 nodes and 14 levels. An outer worker watchdog covers compilation and unresponsive jobs. If a region fails, the group shows source. Native panels remain separate.

Run `npm run test:run -- src/solid/markdown/library/v5` and `npm run test:e2e -- e2e/library.spec.ts -g JSX` to check the interpreter and browser integration.
