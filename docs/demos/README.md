# Project workspace recording

![Lotus Next creates a demo project and selects it for the next task.](project-workspace.gif)

The recording uses Linux Chromium with Lotus Next 1131c275cb441694a41f996228d9f91473d920f5
and Bamboo 025641317c5703226052a4b94a52d1844615c352. It creates and selects a
temporary project without submitting a task. [Frame](project-workspace.png) · [Project response](project-evidence.json) · [Isolation evidence](isolation-evidence.json)

## Reproduce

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
