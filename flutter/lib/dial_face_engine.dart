// Dial face morph engine, Dart port of engine/dial-face.ts.
//
// Pure Dart (no Flutter imports) so it can be unit-tested on its own.
// lib/dial_face.dart wraps it in a widget. Keep this file in step with the
// TypeScript engine: same tuning values, same states, same matching rules.

import 'dart:convert';
import 'dart:math' as math;

// ---------------------------------------------------------------------------
// Tuning. Same values as TUNING in engine/dial-face.ts.
// ---------------------------------------------------------------------------

class DialTuning {
  static const stiffness = 230.0;
  static const damping = 16.0;
  static const stiffnessReduced = 140.0;
  static const dampingReduced = 26.0;
  static const substeps = 3;
  static const maxFrameSeconds = 0.033;
  static const squashStiffness = 260.0;
  static const squashDamping = 11.0;
  static const squashKickScale = 9.0;
  static const breatheAmount = 0.01;
  static const breatheSpeed = 2.2;
  static const newSlotPenalty = 2500.0;
}

const int kPoints = 120; // points per outline, must match the data file
const double kSide = 196; // tile grid
const double kMid = kSide / 2;

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

class Pt {
  double x, y;
  Pt(this.x, this.y);
  Pt copy() => Pt(x, y);
}

/// One feature: a closed outline, drawn with a fill (fa 0 or 1) and a round stroke of width sw.
class DialPart {
  final List<Pt> pts;
  final double sw;
  final double fa;
  const DialPart(this.pts, this.sw, this.fa);
}

class DialLayers {
  final List<DialPart> fg;
  final List<DialPart> bg;
  const DialLayers(this.fg, this.bg);
  List<DialPart> of(int layer) => layer == 0 ? fg : bg;
}

class DialItem {
  final String id;
  final String name;
  final bool isState; // false = brand expression
  final bool live; // rebuilds targets every frame
  final bool loops;
  final double kick;
  final double restAt;
  final DialLayers Function(double t) parts;
  const DialItem(this.id, this.name, this.isState, this.live, this.loops, this.kick, this.restAt, this.parts);
}

/// Parsed data/dial-face-data.json.
class DialFaceData {
  final int orange;
  final int blue;
  final Map<String, int> slots;
  final List<DialItem> expressions;
  DialFaceData._(this.orange, this.blue, this.slots, this.expressions);

  factory DialFaceData.fromJson(String source) {
    final j = jsonDecode(source) as Map<String, dynamic>;
    if (j['pointsPerShape'] != kPoints) {
      throw StateError('dial-face: data has ${j['pointsPerShape']} points per shape, engine expects $kPoints');
    }
    int hex(String s) => 0xFF000000 | int.parse(s.substring(1), radix: 16);
    DialPart part(dynamic p) {
      final raw = (p['pts'] as List).cast<num>();
      final pts = <Pt>[for (var i = 0; i < raw.length; i += 2) Pt(raw[i].toDouble(), raw[i + 1].toDouble())];
      return DialPart(pts, (p['sw'] as num).toDouble(), (p['fa'] as num).toDouble());
    }

    final faces = <DialItem>[];
    for (final f in j['faces'] as List) {
      final layers = DialLayers(
        [for (final p in f['fg'] as List) part(p)],
        [for (final p in f['bg'] as List) part(p)],
      );
      faces.add(DialItem(f['id'] as String, f['name'] as String, false, false, false, 0.16, 0, (_) => layers));
    }
    final colors = j['colors'] as Map<String, dynamic>;
    final slots = (j['slots'] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as int));
    return DialFaceData._(hex(colors['orange'] as String), hex(colors['blue'] as String), slots, faces);
  }
}

// ---------------------------------------------------------------------------
// Geometry for the UI state icons
// ---------------------------------------------------------------------------

double _clamp01(double v) => v < 0 ? 0 : (v > 1 ? 1 : v);
double _ease(double v) => v * v * (3 - 2 * v);
double _sign(double v) => v > 0 ? 1 : (v < 0 ? -1 : 0);

Pt _centroid(List<Pt> pts) {
  var x = 0.0, y = 0.0;
  for (final p in pts) {
    x += p.x;
    y += p.y;
  }
  return Pt(x / pts.length, y / pts.length);
}

DialPart _blob(double cx, double cy, double rx, double ry, [double n = 2]) {
  final pts = <Pt>[];
  for (var i = 0; i < kPoints; i++) {
    final a = (i / kPoints) * math.pi * 2, c = math.cos(a), s = math.sin(a);
    pts.add(Pt(cx + rx * _sign(c) * math.pow(c.abs(), 2 / n), cy + ry * _sign(s) * math.pow(s.abs(), 2 / n)));
  }
  return DialPart(pts, 0, 1);
}

DialPart _ring(double cx, double cy, double rx, double ry, double w) => DialPart(_blob(cx, cy, rx, ry).pts, w, 0);

DialPart _stroke(List<Pt> points, double w, [double progress = 1]) {
  final seg = <double>[0];
  for (var i = 1; i < points.length; i++) {
    final dx = points[i].x - points[i - 1].x, dy = points[i].y - points[i - 1].y;
    seg.add(seg[i - 1] + math.sqrt(dx * dx + dy * dy));
  }
  final total = seg.last * math.max(0.0001, progress);
  const half = kPoints ~/ 2;
  final fwd = <Pt>[];
  var j = 1;
  for (var i = 0; i < half; i++) {
    final d = total * i / (half - 1);
    while (j < points.length - 1 && seg[j] < d) {
      j++;
    }
    final a = points[j - 1], b = points[j];
    final span = seg[j] - seg[j - 1];
    final f = (d - seg[j - 1]) / (span == 0 ? 1 : span);
    fwd.add(Pt(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f));
  }
  final back = [for (final p in fwd.reversed) p.copy()];
  return DialPart([...fwd, ...back], w * (progress > 0.02 ? 1 : progress * 50), 0);
}

List<Pt> _arcPoints(double cx, double cy, double r, double a0, double a1, [int n = 30]) => [
      for (var i = 0; i < n; i++)
        Pt(cx + r * math.cos(a0 + (a1 - a0) * i / (n - 1)), cy + r * math.sin(a0 + (a1 - a0) * i / (n - 1)))
    ];

DialPart _shift(DialPart p, double dx, double dy) =>
    DialPart([for (final q in p.pts) Pt(q.x + dx, q.y + dy)], p.sw, p.fa);

// ---------------------------------------------------------------------------
// UI states. t = seconds since the state was entered.
// ---------------------------------------------------------------------------

const double _w = 26;

final List<DialItem> dialStates = [
  DialItem('loading', 'Loading', true, true, true, 0.12, 0.6, (t) {
    final dots = <DialPart>[];
    final xs = [62.0, 98.0, 134.0];
    for (var i = 0; i < 3; i++) {
      final b = math.pow(math.max(0.0, math.sin(2 * math.pi * (t / 1.1 - i * 0.16))), 2).toDouble();
      final r = 15 * (1 + 0.12 * b);
      dots.add(_blob(xs[i], 100 - 14 * b, r, r));
    }
    return DialLayers(dots, const []);
  }),
  DialItem('success', 'Success', true, true, false, 0.26, 1.2, (t) {
    return DialLayers([
      _stroke([Pt(56, 102), Pt(86, 132), Pt(142, 72)], _w, _ease(_clamp01((t - 0.08) / 0.4)))
    ], const []);
  }),
  DialItem('error', 'Error', true, true, false, 0.1, 1.2, (t) {
    final dx = t < 1.2 ? 8 * math.sin(t * 40) * math.exp(-t * 4.5) : 0.0;
    return DialLayers([
      _shift(_stroke([Pt(64, 64), Pt(132, 132)], _w), dx, 0),
      _shift(_stroke([Pt(132, 64), Pt(64, 132)], _w), dx, 0),
    ], const []);
  }),
  DialItem('warning', 'Warning', true, true, false, 0.2, 1.2, (t) {
    final dy = t < 0.4 ? -12 * math.sin(math.pi * t / 0.4) : 0.0;
    return DialLayers([
      _shift(_stroke([Pt(98, 52), Pt(98, 106)], 28), 0, dy),
      _shift(_blob(98, 144, 16, 16), 0, dy),
    ], const []);
  }),
  DialItem('empty', 'Empty', true, true, true, 0.12, 0.4, (t) {
    final k = 1 + 0.04 * math.sin(t * 2.4);
    return DialLayers([
      _ring(98, 98, 42 * k, 42 * k, 22),
      _stroke([Pt(98 - 50 * k, 98 + 50 * k), Pt(98 + 50 * k, 98 - 50 * k)], 22),
    ], const []);
  }),
  DialItem('processing', 'Processing', true, true, true, 0.12, 0.5, (t) {
    final start = t * 5.2, span = 3.4 + 1.2 * math.sin(t * 2.6);
    return DialLayers([_stroke(_arcPoints(98, 98, 44, start, start + span, 40), _w)], const []);
  }),
];

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

class _Source {
  final int k;
  final int off;
  _Source(this.k, this.off);
}

/// One drawable feature path. Read pts, strokeWidth and fillOpacity when painting.
class DialSlot {
  List<Pt> pts;
  List<Pt> vel;
  List<Pt> tgt;
  double strokeWidth = 0, _swV = 0, _tsw = 0;
  double fillOpacity = 0;
  _Source? _src;
  DialSlot()
      : pts = List.generate(kPoints, (_) => Pt(kMid, kMid)),
        vel = List.generate(kPoints, (_) => Pt(0, 0)),
        tgt = List.generate(kPoints, (_) => Pt(kMid, kMid));
}

class DialFaceEngine {
  final List<DialItem> items;
  final bool reducedMotion;

  /// slots[0] = features (feature colour), slots[1] = cut-outs (tile colour), drawn in that order.
  final List<List<DialSlot>> slots;

  int _current = -1;
  double _enteredAt = 0, _clock = 0, _squash = 0, _squashV = 0;

  /// Whole-tile scale for this frame, anchored at the bottom centre of the tile.
  double scaleX = 1, scaleY = 1;

  DialFaceEngine(DialFaceData data, {String initial = 'happy', this.reducedMotion = false})
      : items = [...data.expressions, ...dialStates],
        slots = [
          List.generate(data.slots['fg'] ?? 5, (_) => DialSlot()),
          List.generate(data.slots['bg'] ?? 3, (_) => DialSlot()),
        ] {
    setState(initial, instant: true);
  }

  String get currentId => items[_current].id;

  void setState(String id, {bool instant = false}) {
    final i = items.indexWhere((it) => it.id == id);
    if (i < 0) throw ArgumentError('dial-face: unknown state "$id"');
    final item = items[i];
    if (i == _current && !item.live) {
      _kick(0.1);
      return;
    }
    _current = i;
    _enteredAt = _clock;
    final layers = item.parts(0);

    for (var layer = 0; layer < 2; layer++) {
      final parts = layers.of(layer), pool = slots[layer];
      final cents = [for (final p in parts) _centroid(p.pts)];
      final cost = [
        for (final c in cents)
          [
            for (final s in pool)
              () {
                final h = _centroid(s.pts);
                return (h.x - c.x) * (h.x - c.x) + (h.y - c.y) * (h.y - c.y) +
                    (s._src != null ? 0 : DialTuning.newSlotPenalty);
              }()
          ]
      ];
      final map = parts.isEmpty ? <int>[] : _bestAssignment(cost, parts.length, pool.length);
      for (final s in pool) {
        s._src = null;
      }
      for (var k = 0; k < parts.length; k++) {
        final s = pool[map[k]];
        s._src = _Source(k, _bestOffset(s.pts, parts[k].pts));
      }
      for (final s in pool) {
        if (s._src != null) continue;
        final here = _centroid(s.pts);
        var to = here;
        var bd = double.infinity;
        for (final c in cents) {
          final d = (c.x - here.x) * (c.x - here.x) + (c.y - here.y) * (c.y - here.y);
          if (d < bd) {
            bd = d;
            to = c;
          }
        }
        s.tgt = List.generate(kPoints, (_) => to.copy());
        s._tsw = 0;
        s.fillOpacity = 0;
      }
    }
    _setTargets(layers);

    if (instant) {
      for (final pool in slots) {
        for (final s in pool) {
          s.pts = [for (final p in s.tgt) p.copy()];
          s.vel = List.generate(kPoints, (_) => Pt(0, 0));
          s.strokeWidth = s._tsw;
          s._swV = 0;
        }
      }
    } else {
      _kick(item.kick);
    }
  }

  /// Advance the animation by dt seconds. Call once per frame.
  void tick(double dt) {
    dt = math.min(DialTuning.maxFrameSeconds, dt);
    _clock += dt;
    final item = items[_current];
    if (item.live) _setTargets(item.parts(reducedMotion ? item.restAt : _clock - _enteredAt));

    final k = reducedMotion ? DialTuning.stiffnessReduced : DialTuning.stiffness;
    final c = reducedMotion ? DialTuning.dampingReduced : DialTuning.damping;
    final h = dt / DialTuning.substeps;
    for (var n = 0; n < DialTuning.substeps; n++) {
      for (final pool in slots) {
        for (final s in pool) {
          for (var i = 0; i < kPoints; i++) {
            final p = s.pts[i], v = s.vel[i], g = s.tgt[i];
            v.x += ((g.x - p.x) * k - v.x * c) * h;
            v.y += ((g.y - p.y) * k - v.y * c) * h;
            p.x += v.x * h;
            p.y += v.y * h;
          }
          s._swV += ((s._tsw - s.strokeWidth) * k - s._swV * c) * h;
          s.strokeWidth += s._swV * h;
        }
      }
      _squashV += (-_squash * DialTuning.squashStiffness - _squashV * DialTuning.squashDamping) * h;
      _squash += _squashV * h;
    }

    final breathe = reducedMotion ? 0.0 : math.sin(_clock * DialTuning.breatheSpeed) * DialTuning.breatheAmount;
    scaleX = 1 + _squash + breathe;
    scaleY = 1 - _squash * 0.9 - breathe * 0.5;
  }

  void _kick(double amount) {
    if (!reducedMotion) _squashV += amount * DialTuning.squashKickScale;
  }

  void _setTargets(DialLayers layers) {
    for (var layer = 0; layer < 2; layer++) {
      for (final s in slots[layer]) {
        final src = s._src;
        if (src == null) continue;
        final p = layers.of(layer)[src.k];
        s.tgt = List.generate(kPoints, (j) => p.pts[(j + src.off) % kPoints]);
        s._tsw = p.sw;
        s.fillOpacity = p.fa;
      }
    }
  }
}

List<int> _bestAssignment(List<List<double>> cost, int nParts, int nSlots) {
  var best = <int>[];
  var bestCost = double.infinity;
  final used = List<bool>.filled(nSlots, false);
  final pick = List<int>.filled(nParts, 0);
  void go(int i, double acc) {
    if (acc >= bestCost) return;
    if (i == nParts) {
      bestCost = acc;
      best = List.of(pick);
      return;
    }
    for (var s = 0; s < nSlots; s++) {
      if (used[s]) continue;
      used[s] = true;
      pick[i] = s;
      go(i + 1, acc + cost[i][s]);
      used[s] = false;
    }
  }

  go(0, 0);
  return best;
}

int _bestOffset(List<Pt> current, List<Pt> target) {
  var best = 0;
  var bestCost = double.infinity;
  for (var k = 0; k < kPoints; k++) {
    var c = 0.0;
    for (var j = 0; j < kPoints; j += 2) {
      final t = target[(j + k) % kPoints], p = current[j];
      c += (t.x - p.x) * (t.x - p.x) + (t.y - p.y) * (t.y - p.y);
      if (c >= bestCost) break;
    }
    if (c < bestCost) {
      bestCost = c;
      best = k;
    }
  }
  return best;
}
