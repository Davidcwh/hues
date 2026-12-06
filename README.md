# Hues

A small web app that gives phone photos a film look. Everything runs in the browser on your device; photos are never uploaded.

**Open it:** https://davidcwh.github.io/hues/ (on iPhone: Share → Add to Home Screen, so it opens like an app and works offline).

## What it does

- **Film presets:** Portra 400, Portra 800, Gold 200, Ultramax 400, Superia 400, Pro 400H, Velvia 50, Ektachrome E100, CineStill 800T, CineStill 50D, HP5, Tri-X 400, Delta 3200. They imitate each stock and are tuned against real scans (see below); they are not official and not affiliated with Kodak, Fujifilm, Ilford or CineStill.
- **Several photos at once:** pick up to 20; a review screen lets you take out wrong picks or add more before they open (the Photos button brings it back any time). Switch photos from the strip. Each photo keeps its own look, settings, frame and date stamp; new photos start with the edits of the photo you were on. **Apply to all** copies this photo's edits to the rest, **Reset photo** puts it back to the original, and both can be undone for a few seconds.
- **Zoom:** pinch, drag and double-tap. When you stop moving, Hues redraws what you see from the full-size photo, so grain and detail show as they will be saved.
- **Styles:** Original, Disposable, Low Light, Film Grade, Faded 80s.
- **Flash and Night flash:** like an on-camera flash, lights up the people and what is near the camera, fading with distance (a depth model guesses how far away everything is), turns white things white, and dims the room into a cool dusk while its lamps and fairy lights keep glowing. Night flash makes the room darker. There's a strength slider. The two models and their runtimes (about 45 MB) download the first time you use Flash and then work offline.
- **Adjust:** strength, exposure, warmth, grain, grain size, halation (the red glow round highlights), vignette.
- **Frames:** Instant (instant-camera border) and Print (thin white border).
- **Date stamp:** orange LCD-style date in the corner, taken from the photo's date when it has one.
- **Save:** full resolution JPEG, through the share sheet ("Save Image") or long-press on the result. With several photos, "Save all" develops each one with its own edits and hands them to the share sheet together.

## How it works

Plain HTML, CSS and JavaScript, no build step and no dependencies.

- `engine.js`: the WebGL2 pipeline. One pass finds highlights for halation, two blur passes spread them, and a final pass grades colour (exposure, white balance, tone curve, split toning, saturation, fade), then adds vignette and grain.
- `looks.js`: the film presets and styles, as plain numbers.
- `frame.js`: frames and the date stamp, drawn on a 2D canvas.
- `app.js`: the interface, choosing and reviewing photos, reading the photo date, zoomed rendering, saving.
- `zoom.js`: the touch gestures (pinch, drag, double-tap, hold to compare).
- `flash.js`: works out how much flash light falls on each point. Google's MediaPipe image segmenter (multiclass selfie model) finds the people, who set the exposure; Depth Anything V2 Small (8-bit, on ONNX Runtime Web) guesses relative depth, and light falls off with the square of nearness, so the table in front gets more than the people and the room behind gets none. Edges are snapped to the photo with a guided filter. If the depth model can't load, it falls back to lighting the people plus the frame below their chests. It also measures the colour of the brightest lit surfaces so the flash can turn them white. The engine brightens and flattens the light on that area, and darkens, desaturates and cools the rest, except for small bright lights, which it tells apart from plain bright walls by comparing each pixel with its surroundings.
- `vendor/`: loaded only when Flash is used. `mediapipe/`: MediaPipe's web runtime (`@mediapipe/tasks-vision` 1.3.0) and the `selfie_multiclass_256x256` model, Apache 2.0. `onnxruntime/`: ONNX Runtime Web 1.31.1, MIT. `depth-anything/`: Depth Anything V2 Small, 8-bit, Apache 2.0. Each folder has its licence.
- `sw.js`: keeps the app working offline. The Flash files get their own cache, kept across app updates.

Grain and halation are sized relative to the photo, so the preview and the full-size export match.

## How the film presets were tuned

For each stock, 8 to 12 openly licensed photos shot on that film were taken from Wikimedia Commons (CineStill 50D had only 3). From each scan we measured black level, contrast, colour strength and the colour cast in shadows, midtones and highlights. Each preset was then run on 30 ordinary digital photos and its numbers adjusted until the same measurements landed near the real film's. The real scans showed deep blacks, normal contrast and warm midtones with clean highlights, so the presets lost most of their faded-black look and gained a midtone colour control (`midTint`). The scenes differ and every scan depends on its lab, so this matches the overall character, not exact colours. Grain and halation were not measured. The film photos are not part of this repo.

## Limits

- Saved copies lose the original date and location (the browser strips them), so they show as new photos in the Photos app.
- iOS Safari caps a canvas at about 16.7 million pixels, so 48 MP photos are saved at about 16 MP.
- Flash only re-lights the photo; it can't redraw faces the way AI edits do. Depth is a guess: glass and mirrors confuse it, and edges of fluffy things (hair, flowers) can be slightly off. It takes a few seconds per photo the first time.
