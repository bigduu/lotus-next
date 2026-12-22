# Project workspace recordings

[English demo](project-workspace-en.gif) · [简体中文演示](project-workspace-zh.gif)

The bilingual recordings show the web client in Chromium using a simulated
host, following the [project creation tests](../../e2e/project-creation.spec.ts).
Choose the Harbor folder, create a project and start a chat in that directory.
The typed message stays in the composer. No request goes to a model.

## Earlier live-host recording

The [earlier recording](project-workspace.gif) uses Linux Chromium with Lotus Next 1131c275cb441694a41f996228d9f91473d920f5
and Bamboo 025641317c5703226052a4b94a52d1844615c352. It creates and selects a
temporary project without submitting a task. [Frame](project-workspace.png) · [Project response](project-evidence.json) · [Isolation evidence](isolation-evidence.json)

### Reproduce the earlier recording

Build Bamboo from the recorded revision. Start a disposable loopback host with
separate fresh Bamboo and Jiandu data directories.

```sh
DEMO_DATA=$(mktemp -d /tmp/lotus-readme-data-XXXXXX)
DEMO_MEMORY=$(mktemp -d /tmp/lotus-readme-memory-XXXXXX)
BAMBOO_JIANDU_DATA_DIR="$DEMO_MEMORY" \
  /absolute/path/to/source-built/bamboo serve \
  --bind 127.0.0.1 --port 9562 --data-dir "$DEMO_DATA" --workers 2
```

Mark setup complete on that disposable server for the provider-free recording.

```sh
curl -fsS -X POST http://127.0.0.1:9562/api/v1/bamboo/setup/complete
```

Start Lotus with `npm run dev -- --host 127.0.0.1`. Use a fresh workspace and
the [recording script](record-project.cjs), then pass its VIDEO path to FFmpeg.

```sh
DEMO_WORKSPACE="$(mktemp -d)" node docs/demos/record-project.cjs
# Set VIDEO to the path printed by the recorder.
ffmpeg -ss 1 -i "$VIDEO" \
  -filter_complex 'fps=8,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=3' \
  -loop 0 -y docs/demos/project-workspace.gif
```

[Original trace and reproduction notes](https://github.com/bigduu/lotus-next/blob/4fb6c83536edcff7fe3c62e5e8ff9dcc12ee6b58/docs/demos/README.md)

## Lotus Kit

The [native gallery](../../native/lotus-gallery/App.tsx) exercises the same controls as the
client. Run `nsh run --target macos` in `native/lotus-gallery` with NSH 0.10.1 and its
matching macOS runtime. Resize the window to try the compact layout. Each example
keeps its data in memory. Resetting an example leaves the selected theme in place.

### Use a control

Import from [the public entry](../../native/lotus-kit/index.ts). For a separate NSH
project, copy the `lotus-kit` directory alongside the app and keep the relative import.
The example below keeps the choice in the host. Filtering or dismissing the popup
leaves the previous choice intact.

```tsx
import { signal } from "nsh"
import { Card, Field, SelectField } from "../lotus-kit"

export function SortField() {
  const order = signal("recent")
  return (
    <Card>
      <Field label="排序方式">
        <SelectField
          id="sort"
          label="排序方式"
          searchable
          value={order()}
          options={[
            { value: "recent", label: "最近使用" },
            { value: "name", label: "按名称" },
          ]}
          onChange={order.set}
        />
      </Field>
    </Card>
  )
}
```

| Area | Public components |
| --- | --- |
| Actions | `Button`, `IconButton`, `Checkbox`, `Toggle`, `ToggleRow`, `Segments` |
| Input and layout | `TextField`, `SelectField`, `Field`, `FieldGroup`, `Card`, `SettingRow`, `PaneHeading` |
| Overlays | `hint`, `Floating`, `Menu`, `DialogFrame`, `Modal` |
| Content | `Icon`, `glyphNames`, `Markdown`, `TrendChart`, `InlineImage`, `ImageViewer`, `ImageDialog`, `Diagram`, `PDFViewer` |
| Workbench | `ResizeHandle`, `Tabs`, `GraphView`, `DiffViewer`, `LinkDialog` |

- The host owns requests, persistence, link handling and display data. Markdown reports link taps and disables HTML. Remote images require the caller's `allowImages` opt-in and a separate user action for each image. Use `setMediaRenderer` to provide cancellable document and diagram renderers. The [native adapter](../../native/lotus/MediaRenderer.ts) supplies these when the [packager](../../native/package-macos.py) installs both helpers. Without an adapter, diagrams retain their source and PDF files remain downloadable. Pass finite, nonnegative chart values in series order.
- Use the host's NSH theme. The [shared palette adapter](../../native/lotus-theme.ts) maps Lotus colors for both apps. `focusRing()` and `typography` are available to custom views.
- Call `setKitLabels` with the active translations when changing locale. It replaces the shared strings for the current runtime. Omitted keys revert to Chinese defaults.
- Mount dialogs conditionally and remove them on dismissal. A destructive `Modal` initially focuses Cancel. Put focusable controls in the trigger of a popover and keep selection in the host.

Run `nsh check`, `nsh test` and `nsh test --target macos` from the gallery and the client separately.
The repository test suite also checks imports across the Kit boundary. The client and gallery
build and run with NSH alone. Packaged media uses PDFKit and Rust.
