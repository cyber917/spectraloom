# SpectraLoom — Every song becomes a haunting

A ghost-themed 3D music visualizer that runs entirely in the browser. Built for **Kiroween 2026** (Costume Contest).

Open the page, summon a song, and a haunted scene dances to it: a pale soul orb, séance rings rippling outward, a dozen drifting ghosts, will-o'-the-wisp dust and night fog — all driven by the song's own structure, not a generic spectrum bounce.

## Live demo

**https://cyber917.github.io/spectraloom/visualizer/?events=f4ab6c21c6e43f34**

The demo link pre-loads the analysis timeline for the demo track. Click **Enter the haunting**, then pick the demo audio file (see *Demo track* below) — or pick any song of your own and it runs in real-time analysis mode instead.

## What it does

- **Pre-analyzed mode (the main act).** An offline analysis pipeline turns a song into an `events.json` timeline: beats, sections, loudness/brightness curves, and highlight moments with a ~4 second warm-up. A "director" module reads that timeline while the song plays, so the scene understands the music: beats pulse the rings, choruses flood the scene and push the fog back, quiet passages cool down and drift, and highlights start charging *before* they hit.
- **Real-time fallback.** Upload any mp3/wav with no timeline and the scene is driven live by WebAudio FFT analysis (log-band spectrum, auto gain, beat detection).
- **No backend.** Pure static page: Three.js from CDN, vanilla JS modules, no build step, no account, nothing to install.

## Run it locally

```bash
# from the repo root (so the page can read output/ timelines)
python3 -m http.server 8000
# then open:
# http://localhost:8000/visualizer/?events=f4ab6c21c6e43f34
```

Keys: `H` hides/shows all UI (clean recording), `Space` plays/pauses.

## Demo track & music credit

The bundled timeline (`output/f4ab6c21c6e43f34/events.json`) belongs to:

> Song: Alan Walker - Dreamer [NCS Release]
> Music provided by NoCopyrightSounds
> Free Download/Stream: https://ncs.io/dreamer/mpvgu49

Download the audio free from NCS at https://ncs.io/dreamer and select it in the app. The audio file itself is **not** redistributed in this repo — please grab it from NCS so the artist gets the visit. The song brief the pipeline wrote for this track is in `output/f4ab6c21c6e43f34/song_brief.md`.

## How it was built with Kiro

- The whole project was developed in **Kiro** (IDE + CLI agent sessions) during the Kiroween window, using spec-driven workflows: requirements → design → tasks → implementation → bugfix rounds.
- The spec that drove the beat-alignment work ships in this repo: [`.kiro/specs/beat-timing-fix/`](.kiro/specs/beat-timing-fix/) — including the bugfix notes from the round where the visuals drifted off the beat and were re-aligned.
- The ghost reskin (soul orb, ghosts, séance rings, Creepster display type, the opening gate) was a dedicated Kiro session working from a written reskin brief against the finished visual engine — visuals only, no engine changes.
- The analysis pipeline that produces `events.json` was iterated in Kiro as well; its per-song brief for the demo track is included under `output/`.

## Tech

Three.js (CDN, multi-mirror fallback loader), WebAudio API, vanilla ES modules. Fog, additive particle systems, instanced shards, a ring-buffer shockwave system, and a small camera state machine.

## License

MIT — see [LICENSE](LICENSE). The license covers the code in this repo, not the music; see the credit above.
