# Frame Grabber — code map

Android app (Java, no Kotlin) for La Palma pre-existing condition inspections: import iPhone/tablet
videos, tag each to a unit, grab and mark up photos, cut clips, make per-unit PDFs, upload to Drive.
Read this first and open only the files the task touches.

## Rules
- Repo is PUBLIC. Never commit the signing key. It lives only in the `FG_KEYSTORE_B64` Actions secret.
- Every push to `main` builds and releases `fg-N` with `frame-grabber.apk` (.github/workflows/build.yml).
  There's no Android SDK in the dev container: CI is the compiler. Check Java syntax locally with
  `python3 -c "import javalang; javalang.parse.parse(open(F).read())"` and JS with `node --check`.
- Browser test: copy `app/src/main/assets/web` to a folder, serve it, drive it with Playwright. The
  mock bridge in `js/native.js` stands in for the tablet.
- Owner works from a tablet in desktop mode; Android 15 (edge to edge), MediaTek chip, no Dolby Vision decoder.

## How it fits together
- `MainActivity` hosts one WebView inside a FrameLayout padded by window insets. The WebView
  loads `http://127.0.0.1:PORT/app/index.html` from `LocalServer`.
- `LocalServer`: `/app/*` serves the assets. `/media?k=TOKEN&u=content-uri` streams videos with
  Range support (positional FileChannel reads). `/file?k=&p=rel` serves files from the app's filesDir.
- JS ↔ Java: `window.Native.*` (Bridge.java, @JavascriptInterface). Callbacks come back through
  `window.__nativeCb(id, ok, json)` and events through `window.__nativeEvent(name, data)`. The
  arg count must match exactly.

## Java (app/src/main/java/com/strickland/framegrabber)
- `Bridge` — every JS-callable method. Background executors: `io`, `scan`.
- `Media` — probe (duration, size, fps, date, GPS, vcodec/hdr/needsCopy), exact frame grab, QR/OCR tag scan.
- `Clips` — Media3 Transformer clip export with timed markups and a stamp overlay (`MarkOverlay`).
  `run()` retries across HDR modes; `decoders()` maps Dolby Vision to HEVC.
  `proxy()` makes the playback copy: `Transcode` first, Media3 as the fallback.
- `Transcode` — own MediaExtractor → MediaCodec decoder → OpenGL → H.264 encoder → MediaMuxer
  (AAC copied). Used for iPhone HDR/Dolby Vision files the WebView can't play.
- `Speech` — Vosk offline transcription (model downloaded at runtime) and spoken-unit parsing.
- `Pdfs` — per-unit report and the QR card sheet (PdfDocument).
- `Drive`, `UploadQueue`, `UploadService` — Drive REST with resumable uploads, a persistent queue
  and a foreground upload service.
- `Saf` — Storage Access Framework helpers (folder trees, find-or-create, write).
- `FileShare` — read-only provider used to open PDFs in other apps.

## Web UI (app/src/main/assets/web)
- `index.html`, `style.css` — tabs: Building, Videos, Markup, Settings.
- `js/state.js` — the state object S (videos, shots, settings, drop→stack map `SEED_STACKS`
  with MAP_VERSION), `save()` (debounced, plus a backup copy to the output folder), `regroup()`,
  unit helpers.
- `js/app.js` — views, modals, unit picker, Videos tab, the scan pipeline, settings cards, PDFs,
  zipping. `rescan()` lists folders, probes new videos, then runs `readQr()` (QR, then OCR, then voice).
  Results are cached per video (`probed`, `qr`), so only new files get read.
- `js/editor.js` — the video/photo editor: overlay drawing, timed markups, timeline, clips, grabs, notes.
  `openVideo` → `startVideo` (probe; HDR/HEVC goes straight to `fallback()` = make the playback copy).
- `js/render.js` — markup drawing, stamp, DR watermark, final photo render.
- `js/building.js` — three.js model of the building: floor-plan outline, drop segments, unit tiles, labels.
- `js/native.js` — bridge wrapper and the browser mock.

## Data
- Unit number = floor digit + 2-digit stack (406 = floor 4, stack 6). Stacks run 1–17 with no 13.
  There are 39 drops (1–38 plus 28A).
- Drive layout: `Pre-existing conditions (videos and photos)/Stack N/Unit NNN/`.
