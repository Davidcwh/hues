# Hues

A small web app that gives phone photos a film look. Everything runs in the browser on your device; photos are never uploaded.

**Open it:** https://davidcwh.github.io/hues/ (on iPhone: Share → Add to Home Screen, so it opens like an app and works offline).

## What it does

- **Film presets:** Original (photos open unedited, so you see the photo as it came first), then Portra 400, Portra 800, Gold 200, Ultramax 400, Superia 400, Pro 400H, Velvia 50, Ektachrome E100, CineStill 800T, CineStill 50D, HP5, Tri-X 400, Delta 3200. They imitate each stock and are tuned against real scans (see below); they are not official and not affiliated with Kodak, Fujifilm, Ilford or CineStill.
- **Several photos at once:** pick up to 20; a review screen lets you take out wrong picks or add more before they open (the Photos button brings it back any time). Switch photos from the strip. Each photo keeps its own look, settings, frame and date stamp; new photos start with the edits of the photo you were on. **Apply to all** copies this photo's edits to the rest, **Reset photo** puts it back to the original, and **×** closes all the photos and goes back to the start; each can be undone for a few seconds.
- **Zoom:** pinch, drag and double-tap. When you stop moving, Hues redraws what you see from the full-size photo, so grain and detail show as they will be saved.
- **Styles:** Disposable, Low Light, Film Grade, Faded 80s.
- **Three tabs, like Lightroom:** **Looks** (Film, Styles and your Presets, plus the look's strength), **Edit** and **Frame**.
- **Edit:** stacked sliders in four groups. Light: exposure, contrast, highlights, shadows, whites, blacks. Color: temperature, tint, vibrance, saturation. Effects: clarity, fade, vignette, grain, grain size, halation (the red glow round highlights). Detail: sharpen. Double-tap a slider's name to reset it; Reset edits puts them all back (the look stays).
- **Presets:** save the current look and edits as your own preset (frame and date stamp aren't included). They're kept on this phone; hold one to rename it, update it with the current edits, or delete it.
- **Frames:** Instant (instant-camera border) and Print (thin white border).
- **Date stamp:** orange LCD-style date in the corner, taken from the photo's date when it has one.
- **Save:** full resolution JPEG, through the share sheet ("Save Image") or long-press on the result. With several photos, "Save all" develops each one with its own edits and hands them to the share sheet together.

## How it works

Plain HTML, CSS and JavaScript, no build step and no dependencies.

- `engine.js`: the WebGL2 pipeline. One pass finds highlights (for halation) and brightness, two blur passes spread them, and a final pass grades colour with the look (exposure, white balance, tone curve, split toning, saturation, fade), applies your edits on top (highlights and shadows judged by the blurred local brightness, clarity from the difference to it, sharpening from neighbouring pixels), then adds vignette and grain.
- `looks.js`: the film presets and styles, as plain numbers.
- `frame.js`: frames and the date stamp, drawn on a 2D canvas.
- `app.js`: the interface, choosing and reviewing photos, presets (in the browser's local storage), reading the photo date, zoomed rendering, saving.
- `zoom.js`: the touch gestures (pinch, drag, double-tap, hold to compare).
- `sw.js`: keeps the app working offline.

Grain and halation are sized relative to the photo, so the preview and the full-size export match.

## How the film presets were tuned

For each stock, 8 to 12 openly licensed photos shot on that film were taken from Wikimedia Commons (CineStill 50D had only 3). From each scan we measured black level, contrast, colour strength and the colour cast in shadows, midtones and highlights. Each preset was then run on 30 ordinary digital photos and its numbers adjusted until the same measurements landed near the real film's. The real scans showed deep blacks, normal contrast and warm midtones with clean highlights, so the presets lost most of their faded-black look and gained a midtone colour control (`midTint`). The scenes differ and every scan depends on its lab, so this matches the overall character, not exact colours. Grain and halation were not measured. The film photos are not part of this repo.

## Limits

- Saved copies lose the original date and location (the browser strips them), so they show as new photos in the Photos app.
- iOS Safari caps a canvas at about 16.7 million pixels, so 48 MP photos are saved at about 16 MP.
