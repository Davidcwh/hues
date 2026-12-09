# Hues

A small web app that gives phone photos and videos a film look. Everything runs in the browser on your device; nothing is uploaded.

**Open it:** https://davidcwh.github.io/hues/ (on iPhone: Share → Add to Home Screen, so it opens like an app and works offline).

## What it does

- **Film presets:** Original (photos open unedited, so you see the photo as it came first), then Portra 400, Portra 800, Gold 200, Ultramax 400, Superia 400, Pro 400H, Velvia 50, Ektachrome E100, CineStill 800T, CineStill 50D, HP5, Tri-X 400, Delta 3200. They imitate each stock and are tuned against real scans (see below); they are not official and not affiliated with Kodak, Fujifilm, Ilford or CineStill.
- **Several photos at once:** pick up to 20 and they open straight away; the Photos button opens a screen to take out wrong picks or add more. Switch photos from the strip, or swipe the photo left or right: the next one slides in with its look already on, (the look tiles show a spinner until it has opened), and a short drag springs back (swiping works at normal size, not in Crop, Remove or the tone curve). Each photo keeps its own look, settings, frame and date stamp; new photos start with the edits of the photo you were on. **Apply to all** copies this photo's edits to the rest, **Reset photo** puts it back to the original, and **×** closes all the photos and goes back to the start; each can be undone for a few seconds.
- **Zoom:** pinch, drag and double-tap. When you stop moving, Hues redraws what you see from the full-size photo, so grain and detail show as they will be saved.
- **Styles:** Disposable, Low Light, Film Grade, Faded 80s.
- **Four tabs, like Lightroom:** **Looks** (Film, Styles and your Presets, plus the look's strength), **Edit**, **Crop** and **Frame**.
- **Match colours:** the Match tile (in Styles) takes on another photo's colours: pick any photo and Hues measures it (lightness range, overall cast in shadows, midtones and highlights, and how colourful it is) and moves yours towards it. Strength sets how far; save it as a preset to reuse. Each photo is measured too, so the same reference suits every photo in a batch.
- **IG carousel:** **Make a carousel** on the start screen picks photos for one long strip across 2–10 slides (4:5, 1:1 or 3:4), like SCRL. Drag photos anywhere, across the lines between slides too (hold a photo near the side of the screen and the strip scrolls along with it); resize by a corner or with two fingers; they snap to the slide lines, the strip's edges and middle, and the other photos' edges. Tap the grey slide at the end to add a slide (it glows for a moment, with Undo), or × on a slide's number to delete it (its photos go too; Undo brings them back). The bottom bar shows Add photos (they land on the slide in view), Layers and Style; tapping a photo swaps in Done, Edit, Remove (takes it out of the carousel, with Undo) and Layers. **Style** holds the set-once settings: slide shape, background, border and Auto layout (lays every photo out again, with Undo). **Layers** lists the photos front to back; drag ≡ to change which is on top. Edit opens a photo in the editor for its look, edits, crop and frame, and ‹ Carousel comes back. Preview swipes through the slides like Instagram; Save gives one 1080 px wide JPEG per slide, in order. The layout stays until you close the carousel.
- **Video:** **Edit a video** on the start screen opens one video in the editor, with a play bar under it (play, scrub). Every tool works on it except Remove: looks and Match, every Edit slider, the tone curve and mixer, effects, Crop and Frame with the date stamp (the video's recording date). Grain and dust change every frame like film's, and grain is never finer than a pixel at 1080p, so video compression keeps it. Save re-develops every frame and makes an MP4 (H.264) at most 1080p on its short side, with the original sound copied across; a Cancel button stops a long save. Match measures the first frame once, so colours don't flicker. iPhone HDR video is saved as normal (SDR) colour.
- **Landscape and desktop:** on a wide screen (a phone turned sideways, a tablet or a computer) the photo fills the left and the controls sit in a column on the right; looks, shapes and frames wrap instead of scrolling sideways. In the carousel, Style and Layers open as that column beside the strip.
- **Edit:** stacked sliders in four groups. Light: a **tone curve** (RGB or one colour at a time: drag the line on the photo, tap to add a point, drag a point off the top or bottom to remove it), then exposure, contrast, highlights, shadows, whites, blacks. Color: a **colour mixer** (hue, saturation and luminance for eight colours), then temperature, tint, vibrance, saturation. Effects: clarity, fade, vignette, grain, grain size, halation (the red glow round highlights), light leak (with Shuffle for a different one) and dust (specks and faint scratches). Leaks and dust are drawn from each photo's own random seed, so no two photos get the same; Disposable and Faded 80s start with a little of each. Detail: sharpen. Double-tap a slider's name to reset it; Reset edits puts them all back (the look stays).
- **Remove:** in Edit → Remove, paint over something (a person, a sign, a stray object) and it's filled in from its surroundings by an AI model, on the phone, offline after the first use. The first stroke downloads the model (37 MB) and takes about 10 s to get ready; each removal then takes about 8 s on an iPhone. Undo last and Clear all take removals back; Reset photo clears them too.
- **Crop:** shapes (Original, Free, 1:1, 4:5, 5:4, 3:2, 2:3, 16:9, 9:16), Rotate a quarter turn, Straighten, and Vertical and Horizontal perspective. Drag the box's corners to resize it, or inside it to move it; it always stays on the photo, so turning never leaves blank corners. Each photo keeps its own crop; Reset photo clears it too.
- **Presets:** save the current look and edits as your own preset (frame and date stamp aren't included). They're kept on this phone; hold one to rename it, update it with the current edits, or delete it.
- **Frames:** Instant (instant-camera border), Print (thin white border), 35 mm (film strip with sprocket holes and edge printing), Medium format (black film edge with a rough inside) and Slide (pale plastic mount). The film edges print "HUES", the look's film speed and a frame number. 35 mm and Slide crop the photo to 3:2; the Crop tab can adjust it.
- **Date stamp:** orange LCD-style date in the corner, taken from the photo's date when it has one.
- **Save:** full resolution JPEG, through the share sheet ("Save Image") or long-press on the result. With several photos, "Save all" develops each one with its own edits and hands them to the share sheet together. Once the share sheet is done, Hues goes back to the editor and says "Photo saved" (or "3 photos saved", "Video saved"); cancelling the share sheet leaves the save screen open.

## How it works

Plain HTML, CSS and JavaScript, no build step. The only third-party code is ONNX Runtime Web, which runs Remove's model.

- `engine.js`: the WebGL2 pipeline. One pass finds highlights (for halation) and brightness, two blur passes spread them, and a final pass grades colour with the look (exposure, white balance, tone curve, split toning, saturation, fade), applies your edits on top (highlights and shadows judged by the blurred local brightness, clarity from the difference to it, sharpening from neighbouring pixels), applies the colour mixer and curve (a 256-step lookup texture), then adds vignette and grain.
- `looks.js`: the film presets and styles, as plain numbers.
- `frame.js`: frames and the date stamp, drawn on a 2D canvas.
- `app.js`: the interface, choosing and reviewing photos, presets (in the browser's local storage), reading the photo date, zoomed rendering, saving.
- `crop.js`: crop maths. A crop is a few numbers (quarter turns, straighten angle, perspective, a box); the engine reads the photo through them, so nothing is cut until saving, and only the part under the box is copied at full size.
- `tone.js`: tone curve and mixer data: a smooth curve through the points (monotone, so it never overshoots) and the lookup table the engine reads.
- `match.js`: colour matching. Ten numbers per photo, measured in OKLab; the engine maps lightness through five points and moves colours from the photo's casts to the reference's.
- `carousel.js`: the carousel strip: layout, touch (drag, corner and pinch resizing, scroll, snapping), adding and deleting slides, and cutting the strip into slides. Each photo is developed at the size it takes on the slides when saving.
- `video.js`: video. Plays the clip (each frame drawn into the preview and graded) and saves it: [Mediabunny](https://mediabunny.dev) reads the file, the browser's WebCodecs decode and encode, and each frame goes through the same `develop()` as a saved photo.
- `zoom.js`: the touch gestures (pinch, drag, double-tap, hold to compare, and painting for Remove).
- `remove.js`: Remove. It crops a square round the painted area, scales it to 512 × 512, has LaMa fill the painted part, and blends the result back with a soft edge. Removals are kept as patches, so they show in the preview and at full size.
- `models/`: the LaMa model (see its README). `vendor/ort-1.31.1/`: ONNX Runtime Web, CPU build. `vendor/mediabunny-1.66.5/`: Mediabunny, loaded when a video opens.
- `sw.js`: keeps the app working offline, keeps Remove's files after their first download, and turns on cross-origin isolation (GitHub Pages can't send those headers) so Remove can use several CPU cores. When Hues is updated, the open app shows a bar with Reload (it checks each time the app comes back to the screen).

Grain and halation are sized relative to the photo, so the preview and the full-size export match.

## How the film presets were tuned

For each stock, 8 to 12 openly licensed photos shot on that film were taken from Wikimedia Commons (CineStill 50D had only 3). From each scan we measured black level, contrast, colour strength and the colour cast in shadows, midtones and highlights. Each preset was then run on 30 ordinary digital photos and its numbers adjusted until the same measurements landed near the real film's. The real scans showed deep blacks, normal contrast and warm midtones with clean highlights, so the presets lost most of their faded-black look and gained a midtone colour control (`midTint`). The scenes differ and every scan depends on its lab, so this matches the overall character, not exact colours. Grain and halation were not measured. The film photos are not part of this repo.

## Limits

- Remove runs on the CPU: on iPhone the GPU route crashed Safari. It works on a 512 × 512 crop round what you paint, so very large areas come out soft.
- Saved copies lose the original date and location (the browser strips them), so they show as new photos in the Photos app.
- iOS Safari caps a canvas at about 16.7 million pixels, so 48 MP photos are saved at about 16 MP.
- Video: one at a time, no trimming yet (trim in Photos first), and no Remove. iOS's picker may convert an HEVC video to H.264 before Hues gets it (Options in the picker can keep the original).

## Credits

- Remove uses [LaMa](https://github.com/advimman/lama) (Apache-2.0), in a quantized ONNX version from [othytenk/lama-int4-int8](https://huggingface.co/othytenk/lama-int4-int8).
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1 (MIT, Microsoft) runs it.
- [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.5 (MPL-2.0, Vanilagy and contributors) reads and writes video files; it's included unmodified with its licence.
