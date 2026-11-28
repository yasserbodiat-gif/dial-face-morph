# Dial face morph: developer handover

A single brand tile that morphs between 11 expressions and 6 UI states.
Live demo: <https://yasserbodiat-gif.github.io/dial-face-morph/>

This document covers how it works and how to drop it into Angular or Flutter.

## What's in the repo

| Path | What it is |
|---|---|
| `index.html` | The design prototype (the live demo). Reference for how it should look and feel. |
| `data/dial-face-data.json` | **Source of truth for the 11 expressions.** Every feature pre-sampled into outlines. Shared by both platforms. |
| `engine/dial-face.ts` | Framework-agnostic TypeScript engine. Renders into an `<svg>`. |
| `angular/dial-face.component.ts` | `<dial-face>` standalone Angular component wrapping the engine. |
| `flutter/lib/dial_face_engine.dart` | Dart port of the engine. Pure Dart, no Flutter imports. |
| `flutter/lib/dial_face.dart` | `DialFace` Flutter widget (Ticker + CustomPainter). |
| `flutter/pubspec.yaml`, `flutter/assets/` | Package setup, with a copy of the data file. |
| `exports/svg/standard/`, `exports/svg/inverted/` | Static SVG of every expression and state, for design files, docs and fallbacks. |

## Usage

### Angular

Copy `engine/dial-face.ts`, `data/dial-face-data.json` and
`angular/dial-face.component.ts` into the app, fix the two import paths at the
top of the component, and make sure `tsconfig.json` has
`"resolveJsonModule": true`.

```html
<dial-face [state]="uploadState" label="Uploading your documents" size="96px" />
<dial-face state="success" [inverted]="true" />
```

| Input | Type | Default | Notes |
|---|---|---|---|
| `state` | `DialFaceId` | `'happy'` | Changing it morphs. |
| `inverted` | `boolean` | `false` | Blue tile, orange features. |
| `size` | CSS size | `'120px'` | Includes room for the bounce (see Layout). |
| `label` | `string` | the state id | Accessible name. Pass real text. |

The engine runs its own `requestAnimationFrame` loop outside Angular's zone,
so it never triggers change detection.

Using the engine without Angular:

```ts
import { DialFace } from './engine/dial-face';
import data from './data/dial-face-data.json';

const face = new DialFace(svgElement, data, { initial: 'happy' });
face.setState('loading');
face.setInverted(true);
face.destroy(); // when removed from the page
```

### Flutter

Add the `flutter/` folder as a local package (or copy `lib/` and the asset
into the app), then load the data once and share it:

```dart
final data = DialFaceData.fromJson(
  await rootBundle.loadString('packages/dial_face/assets/dial-face-data.json'),
);

DialFace(data: data, state: 'loading', semanticLabel: 'Uploading your documents', size: 96);
```

Use `assets/dial-face-data.json` as the path instead if you copied the asset
into the app itself. Changing `state` morphs, and `inverted: true` swaps the
colours. The widget paints with a `CustomPainter` driven by a `Ticker`, so it
doesn't rebuild every frame.

## The ids

**Expressions** (brand personality, static once settled):
`grin`, `starstruck`, `wink`, `happy`, `cheeky`, `delighted`, `surprised`,
`cool`, `laughing`, `flustered`, `overjoyed`

**UI states:**

| id | Icon | Motion | Loops? |
|---|---|---|---|
| `loading` | three dots | wave bounce, 1.1 s cycle | yes |
| `success` | tick | draws on over 0.4 s, big bounce | no |
| `error` | X | decaying shake, about 1 s | no |
| `warning` | ! | single hop, 0.4 s | no |
| `empty` | ∅ | gentle breathe | yes |
| `processing` | arc | spins, arc length breathes | yes |

Looping states keep animating for as long as they're shown. One-shot states
play once and then hold still.

## How the morph works

The same five steps run in both engines.

1. **Everything is outlines.** Each feature (an eye, a mouth, a tick) is a
   closed outline of exactly 120 points on a 196 × 196 grid, drawn with a fill
   and a round-cornered stroke. Lines such as the tick are stored as an outline
   that goes out along the line and comes back, drawn with a thick stroke, so
   lines and filled shapes can morph into each other.
2. **A fixed pool of paths.** The tile always has 5 feature paths (blue) and 3
   cut-out paths (orange, used only by Grin's teeth).
3. **Matching.** When the state changes, each new feature takes the nearest
   existing path, so eyes stay eyes and a mouth stays a mouth. Paths the new
   state doesn't need shrink into the nearest remaining feature, and new
   features grow out of hidden paths.
4. **No twisting.** Each path's point order is rotated so every point travels
   the shortest distance.
5. **Springs.** Every point is pulled towards its target by a damped spring,
   which gives the jelly wobble. The whole tile also gets a squash-and-stretch
   kick on each change, plus a slow idle "breathe".

The expressions come from `data/dial-face-data.json`. The six UI states are
drawn by code (`STATES` in the TypeScript engine, `dialStates` in Dart)
because they animate over time.

## Tuning

All values sit in `TUNING` (TypeScript) and `DialTuning` (Dart). Keep the two
identical.

| Value | Default | Effect |
|---|---|---|
| `stiffness` | 230 | How hard shapes pull towards the target. Higher is snappier. |
| `damping` | 16 | Lower means more wobble. |
| `squashStiffness` / `squashDamping` | 260 / 11 | Whole-tile bounce. |
| `squashKickScale` | 9 | Bounce strength. Each state has its own `kick` multiplier. |
| `breatheAmount` | 0.01 | Idle scale wobble (1%). |
| `substeps` | 3 | Physics steps per frame. Keep at 3 or more for stability. |

## Design tokens

| Token | Value |
|---|---|
| Orange (tile) | `#FF6E00` |
| Blue (features) | `#0028C7` |
| Inverted | the two swap |
| Tile | 196 × 196 rounded square, corner radius ≈ 44 |

## Layout

The tile is drawn inside a 256-unit box: the 196 tile plus 30 units on every
side, so the bounce never clips. At `size` 120 the visible tile is about 92 px.
Overflow is left visible in the browser, so neighbouring content isn't clipped
either way.

## Accessibility

- **Don't use the face as the only signal.** Error and warning must also have
  text, and ideally an icon in the UI. The tile adds personality on top.
- **Give it a real label.** Pass the label (Angular) or `semanticLabel`
  (Flutter), for example "Payment failed", not "error".
- **Reduced motion is respected.** In the browser this follows
  `prefers-reduced-motion`; in Flutter it follows `disableAnimations`. States
  then show at rest with calmer springs and no bounce.

## Performance

About 8 paths of 120 points, stepped 3 times a frame. That's trivial on any
modern phone. Each instance runs its own loop, so for lists of many tiles,
render the static SVG exports and keep the animated version for the one that
matters.

## Verification status

| Part | Status |
|---|---|
| TypeScript engine | Type-checked with `strict` mode on, and run in Chromium through expression → state → inverted changes. Matches the demo. |
| Angular component | Type-checked against `@angular/core` 18. Not yet run inside an Angular app. |
| Dart engine and Flutter widget | **Not compiled or run yet.** It's a line-for-line port of the TypeScript engine, but the Dart SDK wasn't available where it was written. Run `flutter analyze` first and compare against the demo. |

## Changing the artwork

- **Tweak a UI state:** edit its entry in `STATES` (TypeScript) **and**
  `dialStates` (Dart).
- **Change or add an expression:** the expressions are sampled from the
  designer's SVGs into `data/dial-face-data.json`. That conversion was done
  with the prototype and isn't a standalone script yet. Ask for one if
  expressions will change often. Limits per expression: at most 5 blue
  features and 3 orange cut-outs.
- **Keep the copies in step:** after changing `data/dial-face-data.json`, copy
  it to `flutter/assets/` too.
