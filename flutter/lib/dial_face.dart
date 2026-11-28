// <DialFace> widget for Flutter.
//
//   final data = DialFaceData.fromJson(
//       await rootBundle.loadString('assets/dial-face-data.json'));
//
//   DialFace(data: data, state: 'loading', inverted: false, size: 120)
//
// Changing `state` morphs. The widget owns one engine and a Ticker; it paints
// with a CustomPainter, so nothing rebuilds per frame.

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

import 'dial_face_engine.dart';

class DialFace extends StatefulWidget {
  const DialFace({
    super.key,
    required this.data,
    this.state = 'happy',
    this.inverted = false,
    this.size = 120,
    this.semanticLabel,
  });

  /// Parsed dial-face-data.json. Load it once and share it.
  final DialFaceData data;

  /// Expression or UI state id, e.g. 'happy', 'loading', 'success'.
  final String state;

  /// Blue tile with orange features.
  final bool inverted;

  /// Width and height in logical pixels. The tile leaves room around itself for its bounce.
  final double size;

  /// Accessible name. Set it to real text such as "Upload failed".
  final String? semanticLabel;

  @override
  State<DialFace> createState() => _DialFaceState();
}

class _DialFaceState extends State<DialFace> with SingleTickerProviderStateMixin {
  DialFaceEngine? _engine;
  late final Ticker _ticker;
  final _repaint = _Repaint();
  Duration _last = Duration.zero;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((elapsed) {
      _engine?.tick((elapsed - _last).inMicroseconds / 1e6);
      _last = elapsed;
      _repaint.ping();
    })
      ..start();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Created here rather than in initState because it reads MediaQuery.
    // With the OS "reduce motion" setting on, states show at rest with no bounce.
    _engine ??= DialFaceEngine(
      widget.data,
      initial: widget.state,
      reducedMotion: MediaQuery.maybeDisableAnimationsOf(context) ?? false,
    );
  }

  @override
  void didUpdateWidget(DialFace old) {
    super.didUpdateWidget(old);
    if (old.state != widget.state) _engine?.setState(widget.state);
    if (old.inverted != widget.inverted) _repaint.ping();
  }

  @override
  void dispose() {
    _ticker.dispose();
    _repaint.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final orange = Color(widget.data.orange), blue = Color(widget.data.blue);
    return Semantics(
      label: widget.semanticLabel ?? widget.state,
      image: true,
      child: SizedBox.square(
        dimension: widget.size,
        child: CustomPaint(
          painter: _DialPainter(
            engine: _engine!,
            tile: widget.inverted ? blue : orange,
            feature: widget.inverted ? orange : blue,
            repaint: _repaint,
          ),
        ),
      ),
    );
  }
}

class _Repaint extends ChangeNotifier {
  void ping() => notifyListeners();
}

class _DialPainter extends CustomPainter {
  _DialPainter({required this.engine, required this.tile, required this.feature, required Listenable repaint})
      : super(repaint: repaint);

  final DialFaceEngine engine;
  final Color tile;
  final Color feature;

  // The tile is a 196 rounded square inside a 256 box (30 of room on each side for the bounce).
  static const double _box = 256, _pad = 30, _radius = 43.982;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide / _box;
    canvas.save();
    canvas.scale(s);
    canvas.translate(_pad, _pad);

    // Squash and stretch around the bottom centre of the tile.
    canvas.translate(kMid, kSide);
    canvas.scale(engine.scaleX, engine.scaleY);
    canvas.translate(-kMid, -kSide);

    final square = RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, kSide, kSide), const Radius.circular(_radius));
    canvas.drawRRect(square, Paint()..color = tile);
    canvas.clipRRect(square);

    for (var layer = 0; layer < 2; layer++) {
      final colour = layer == 0 ? feature : tile;
      for (final slot in engine.slots[layer]) {
        final path = Path()..moveTo(slot.pts[0].x, slot.pts[0].y);
        for (var i = 1; i < slot.pts.length; i++) {
          path.lineTo(slot.pts[i].x, slot.pts[i].y);
        }
        path.close();
        if (slot.fillOpacity > 0) {
          canvas.drawPath(path, Paint()..color = colour.withOpacity(slot.fillOpacity.clamp(0, 1)));
        }
        if (slot.strokeWidth > 0.05) {
          canvas.drawPath(
            path,
            Paint()
              ..color = colour
              ..style = PaintingStyle.stroke
              ..strokeWidth = slot.strokeWidth
              ..strokeJoin = StrokeJoin.round
              ..strokeCap = StrokeCap.round,
          );
        }
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_DialPainter old) => old.tile != tile || old.feature != feature;
}
