# Dial Face Morph

Conceptual design v2_3. A single brand tile that morphs between 11 face
expressions and 6 universal UI states (loading, success, error, warning, empty,
processing), with an inverted colour option.

**Developers: start with [HANDOVER.md](HANDOVER.md)** for the Angular and
Flutter versions, the SVG exports and how the morph works.

The demo is `index.html`: static HTML, CSS and JS, with no build step and
no dependencies.

## Deploying

`netlify.toml` publishes the repo root with no build command. In Netlify:
**Add new site → Import an existing project → GitHub →** pick this repo.
Every push to `main` then goes live.

## Local preview

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.
