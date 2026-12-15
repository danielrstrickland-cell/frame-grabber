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
- Owner's tablet (measured by the fg-38 tablet test, Dec 2026): Lenovo TB361FU, MediaTek MT8755 (6x2.0 + 2x2.5 GHz), Mali-G57 MC2
  (WebGL2, max texture 8192, 4x MSAA; WebGPU adapter present), 8 GB, Android 16 (desktop mode, edge to edge), WebView 158, screen
  2560x1600 at dpr 2, 90 Hz. Decoders: HEVC Main (8-bit) and H.264 only, nothing over 2560 on a side (so NO 4K at all, even SDR), no
  Main10, no Dolby Vision: iPhone HDR files fail on every decoder; Android's software HEVC decoder is 8-bit only (takes frames, gives
  none). Only `Soft` (FFmpeg) reads them. Videos are iPhone 15: library is mostly Dolby Vision 4K60 (60 of 90) and 1080p60. The tablet's
  own HEVC and H.264 decoders play 8-bit 1080p copies. Storage: internal ~225 MB/s write, SD card ~44 MB/s.
- The troubleshooting log is also inside `Frame Grabber backup/frame-grabber-state.json` on Drive (`log` array): read it there.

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
  (AAC copied). Tries each decoder; one that fails or returns no frames hands over to the next. `stripDv()` removes
  Dolby Vision NAL units (62/63) from start-code samples.
- `Soft` — FFmpeg inside the app. SHIPPED: `com.moizhassan.ffmpeg:ffmpeg-kit-16kb:6.1.1` = FFmpeg 6.0, package `com.arthenica.ffmpegkit`
  (`ENGINE="ff6.0"`; see app/build.gradle). `com.antonkarpenko:ffmpeg-kit-full:2.3.0` (FFmpeg 8.1.3, package `com.antonkarpenko.ffmpegkit`, LGPL,
  arm64 only, lists zimg) was built once as fg-26 but is NOT proven on the tablet. The two can't be in one APK: same .so names). Speed test: `bench()` times a few decoder settings on 6 s of the first long video of each kind
  (`kind()`: engine, 4K/1080p, 60/30 fps, target) and keeps the fastest in SharedPreferences "tune"; whole-copy speeds are recorded too
  (`learned()`, shown in Settings, logged as kind `speed`). Baseline on FFmpeg 6.0: a 1080p60 video copied at 3.4x its length (every frame).
  `copy()` (software decode → h264_mediacodec, then libopenh264, then mpeg4), `frame()` (one JPEG, exact or key frame).
  fg-30: the decoder option is `-skip_frame noref` ("nonref" is rejected: "[Eval] Undefined constant", which made every "skip" copy fail);
  `exec()` watches each run (no real progress for 180 s = abandoned, next encoder; two stalls of h264_mediacodec = left out);
  `cancel()` must name the session (`curId`): a plain `FFmpegKit.cancel()` did not stop a running copy. Stop throws `STOPPED`.
  fg-32: `bench()` also times the stages on its sample (decoding alone, decoding + resize, whole copy) and stores `key|pred`; two long copies
  in a row slower than 1.6x that clear the result so the next long video is tested again. `hw|fail` counts the tablet decoders failing on
  HDR: after two, `Clips.proxy` skips `Transcode` and never falls to Media3 for HDR (same decoders; it could hang at 99%).
  fg-35: the stage timing showed the picture conversion (10-bit HDR to 8-bit bt709) is the bottleneck on this tablet (decoding 10 s, with
  conversion 102 s for a 6 s sample; "Full" copies ran at 11-25x). `chain()` builds the filter; tuning words `c8` (format=yuv420p before the
  scaler: same picture, 56 dB) and `cb` (bilinear instead of fast_bilinear) are timed by `bench()`, each test capped at 300 s.
  The fallback for playback copies (`Clips.proxy`), frame grabs (`Bridge.grab`), tag frames (`Media.frameAt`) and clip cuts (`Clips.export`).
- `PrepService` — foreground service (specialUse) + wake lock so copies keep going with the screen off. Runs the "Prepare all
  videos" queue (`prepStart/prepStop/prepStatus`; probes each video, copies only HDR / Dolby Vision ones, stops under 1.5 GB free)
  and is held open while the editor makes a single copy. A video opened while the queue runs jumps to the front (`join`).
  Copies are written as `proxy/<id>_<mode>.part.mp4` and renamed when complete; `status().files` lets the page find them again.
- `NativeVideo` — Media3 ExoPlayer into a TextureView under the transparent WebView, placed over the editor
  stage by JS (`nvRect`). DV profile keys stripped for non-DV decoders; mode hw/sw (software decoders first).
- `Speech` — Vosk offline transcription (model downloaded at runtime) and spoken-unit parsing.
- `Pdfs` — per-unit report (with optional 3D cover image) and the QR card sheet (PdfDocument).
- `AsBuilt` — as-built repair report and elevation drawings (11x17 at 1/8" or letter fit).
- `Drive`, `UploadQueue`, `UploadService` — Drive REST with resumable uploads, a persistent queue
  and a foreground upload service.
- `Saf` — Storage Access Framework helpers (folder trees, find-or-create, write).
- `FileShare` — read-only provider used to open PDFs in other apps.
- `ScaleCard` — smart scale card sheet (3.5x2 in, QR "FGSCALE:A/B:2.5" 0.8 in, centers 2.5 in apart) and `find()` (ZXing
  multi-QR; points [bottomLeft, topLeft, topRight] in photo pixels).

## Web UI (app/src/main/assets/web)
- `index.html`, `style.css` — tabs: Building, Videos, Markup, Settings.
- `js/state.js` — the state object S (videos, shots, settings, drop→stack map `SEED_STACKS`
  with MAP_VERSION), `save()` (debounced, plus a backup copy to the output folder), `regroup()`,
  unit helpers.
- `js/app.js` — views, modals, unit picker, Videos tab, the scan pipeline, settings cards, PDFs,
  zipping. `rescan()` lists folders, probes new videos, then runs `readQr()` (QR, then OCR, then voice).
  Results are cached per video (`probed`, `qr`), so only new files get read.
- `js/editor.js` — the video/photo editor: overlay drawing, timed markups, timeline, clips, grabs, notes.
  Copies: `copySharp` (mode s1080: 1080p 30 fps, default), `copy720` (quick), `copy` (1080p every frame); `settings.copyQuality`
  quick/sharp/full picks which comes first. On this tablet a 2:46 1080p60 iPhone video took 8 min as a 720p copy (fg-22).
  Zoom: `Z` (pinch, wheel, drag with the arrow tool; CSS transform on the video and overlay; off in phone-player mode).
  `openVideo` → `startVideo` (probe) → `tryPlayers()`: web, phone player hw/sw, copies 1080/720/Media3, in an
  order by file kind; first frame = success, remembered in `settings.playback`. In phone-player mode the <video>
  element's properties are overridden (`NV_PROPS`) and events re-fired, so the rest of the editor is unchanged.
- `js/render.js` — markup drawing, stamp, DR watermark, final photo render.
- `js/plan.js` — floor-plan geometry: outline, drop segments (`DROPS`), `dropWall()` (feet; +x north, +z east).
- `js/building.js` — three.js site and building: styles (realistic/clean/night), auto quality tiers, live sun
  (`sunDir`), ocean/beach/road/palms/pool/neighbors, unit tiles per drop, view modes (status/repairs/heat/pins),
  swing stage rigs, wind arrow, cutaway, replay, fly-to, `snapshot()` for report covers.
  Style `showcase` (fg-28): three's `Sky` shader (vendor/Sky.js) lights the scene through a PMREM environment (`setSky`), exposure .36,
  bumpy stucco and reflecting water from generated normal maps (`normalTex`, `wrapNoise`), framed glass (`paneTex`), picket railings,
  painted-in shading under balcony slabs and around the footprint (`shadeMat`, `foot`), feathered palms (`fronds2`), slow auto-turn, labels
  hidden, natural facade when the view is Status. A screen-space AO pass (GTAO) was tried and removed: no visible shading at this scale.
  `window.__bld.lookFrom(pos, target)` places the camera for stills.
  From the job photos (fg-29, showcase only): four-lite windows in dark bronze frames (`winDark`), white plantation shutters behind most (`winShut`),
  raised white surrounds, boxed bays with wider windows on the top floor (`winTop`), accordion storm shutters on about one unit in four
  (`hasShut`; real per-unit data not recorded yet; D R removes shutters where needed and installs none), clipped hedges. Surrounds, bays and
  shutter blades are two InstancedMeshes built in `rebuild()` (`inst`, `setDetail`). All styles: hipped pool house roof, louvered doors, navy umbrellas.
  Repairs on the facade (fg-31, every style, Status and Repairs views): `repairMark()` maps a close-up pin `{s, p}` (feet; x along the wall,
  y up from the balcony floor, z out) onto the unit's tile (`sgn` = which way +x runs seen from outside), true size, stage colour, numbered
  badge that grows with distance (`sizeBadges`). No pin = surface guessed from the text (`guessSurface`), dashed outline. Tap → `onRepair`.
  Shutters and weather walls come from the field app (`openingsFor`): shutters only where "In place", plywood (`plyMat`) while a weather
  wall is up; the one-in-four scatter is only used until a sync file carries `openings`.
- `js/unitview.js` — close-up of one unit's balcony to scale (floor, soffit overhead, edge, railing, side knee
  walls, slider wall); repairs pinned by surface + local point `{s, p:[x,y,z]}`. Rebuilt in fg-48 (see below).
- `js/repairs.js` — repair editor sheet (code, stages, size, before/during/after photos, notes) and measure-on-photo.
  Measure calls `findScale`; `scaleFrom()` solves a homography (both codes) or affine (one) from photo px to card inches.
- `js/claude.js` — Claude through the field app: `ask(kind, ref, data, images)` uploads "FG request <id>.json" (+ "img<n>.txt"
  base64 photos) to Drive `App sync/Claude requests`; `collect(apply)` takes "FG answer <id>.json" (driveTake) and trashes
  the request. Kinds: note (photo note + code), summary (unit PDF paragraph, `S.units[u].aiSummary`), tag (unit number).
- `js/outputs.js` — as-built PDF, quantities CSV, elevation data (mirrored to read as seen from outside).
- `js/sync.js` — field app sync: reads newest "La Palma sync*.json" from Drive `App sync` (or its backup file in a
  tablet folder); writes "Frame Grabber repairs.json" back (text/plain) when switched on.
  `normalize()` must pass `openings` through (fg-34: it was dropped, so shutters and weather walls never reached the model); for a backup
  file it builds them from `collections.units`.
- 12/15 Real balcony measurements (`sync.js` `applyMeasure(raw)` / `pullMeasure(loud)`, called from `syncNow` in app.js: start, resume, after sign-in, Sync now): reads the newest "La Palma measurements*.json" ({kind:'lapalma-measurements', v:1, at, building, drops}) from Drive `App sync` with `driveReadNewest`, read only. State: `S.measure` {at, building, drops}; per drop with a `balcony` object a type `M<drop>` "Drop N (measured)" (`measured: true`; width = lengthIn/12, depth = depthIn/12, rail inches, sliders; slab / sideThick / sides from type A) in `settings.balconyTypes`, assigned in `settings.dropBalcony` ONLY IF the drop has no assignment or its type has `guess: true` (rule: only fills guesses, never overwrites what the owner set; the one exception: a drop on the auto-added `WC` type while `WC` is still exactly as `loadState` seeded it (`wcUntouched`) is replaced, an edited `WC` = drop skipped; a type without `measured` is never touched; saving a type in Settings drops its `measured` flag). Idempotent. `stageIn` is a swing stage width, not a wall length: unused. Logs `measurements: N drops applied, M skipped` (kind `sync`). Help entry in `help.js` (en + es). The Windows version shares it (same page).
- fg-45 `photosSoon()` / `photosList()` (sync.js, called from `ui.changed` in app.js): writes "Frame Grabber photos.json" to Drive `App sync` when the saved, unit-tagged photos change: {photos:[{id, unit, stack, floor, drop (from the QR card via the video), name, folder 'Stack N/Unit NNN', seq, note, at, uploaded}]}. Metadata only. The field app reads it (`pullTabPhotos`) and shows it on the unit view; the Building View never receives the notes.
- `js/native.js` — bridge wrapper and the browser mock.
- Duplicates: `Bridge.fingerprint` (size + SHA-1 of first/last MB) during rescan; `findDuplicates()` in state.js also
  matches same recording time + length. Copies get `dupOf`, are hidden and skipped by tag reading; Videos tab has
  Duplicates and Trash views (`trashed`; Delete file = `DocumentsContract.deleteDocument`).
- Videos tab (fg-33): each row shows where the video stands for playback (`copyState`: Copy ready / Copying n% / Plays as it is / Copy failed /
  No copy yet) and a ⋮ menu (`videoSheet`: delete its copy, make it again, move to Trash). Filter chips All / Ready / Not ready (`vidShow`).
  `Bridge.delProxies(idsJson)` deletes copies per video; `PrepService.status().sizes` gives each copy's size. Settings: delete the copies of
  units marked Done (`doneCopies`). Emptying Trash also removes the copies.
- fg-36: Claude first pass (`firstPass(u)` in app.js: grabs up to 36 frames per video, drops look-alikes with `frameSig`, sends 4 per
  request as kind `pass`; answers `{picks:[{i, note, type}]}` land in `S.passes[u].picks`; `passSheet` = Keep / Edit / Skip; Keep makes a
  normal shot with the note). Before and after on a repair (`compare`, `pairOf`, `pickBefore` in repairs.js; `r.cmp` = chosen photos).
  What's left (`leftSheet`, button `b-left`: video / photos / report made / saved, per unit). Stage legend with counts that filters the
  model (`setStageFilter`) and a Play button on the replay; repairs follow the replay date (`stageAt` in building.js).
- fg-37: signatures (feature `sign`, off until switched on: `OFF_UNTIL_ON` in state.js; `signSheet` saves a JPEG with `N.saveImage`,
  `S.units[u].sigs` [{what, who, name, at, rel}], printed by `Pdfs.signatures` as a last page from `data.signatures`); search
  (`searchSheet`, button `top-search`: photos, repairs, units, videos); daily log (`dailyLines()` in state.js, `dailySoon()` in sync.js
  writes "Frame Grabber daily.json" to Drive `App sync` when the day's lines change).
- fg-38: full tablet test (Settings > Videos and markup, button `s-ttest`; `js/tabtest.js` `runTabletTest(say, bld)`, Java `Probe`,
  `Bridge.tabletTest(cb, part, argJson)` parts device / codecs / storage / drive / video, progress event `ttest`). Measures only, changes no
  setting: chip, GPU caps and WebGPU, every HEVC/AVC codec, storage write speed (app storage, SD card), folder listing, Drive speed, the
  model (`bench()` in building.js: ms a frame per style x quality, far and close, plus shadows off / shadow drawn once / pixel ratio 1, 1.5, 2),
  and for one 1080p and one 4K HDR video: each tablet decoder asked directly (`decodeTry`), FFmpeg decode alone / every other frame / threads,
  each way of converting the picture (now; no colour matrix; zscale and colorspace when the build has them), raw 10-bit pictures through a
  pipe to the app (sizes the route where the graphics chip converts), and H.264 and 8-bit HEVC test copies played back on the tablet's
  decoders. Result: `S.tabletTest` (so it is in the Drive backup) and Drive `App sync/Frame Grabber tablet test.json`; `summary(R)` = plain lines.
  Research behind the next builds: `reports/Frame Grabber quality and backend.md` in the dev workspace (not in the repo).
- fg-39 safety net: saves go through one thread, newest only, fsync, then `state.json` -> `state.prev.json`; `loadState` falls back to the
  previous copy; one copy a day in `states/` (7 kept). `MainActivity`: `onRenderProcessGone` recreates the screen, `CrashNote` writes
  `crash.txt`, `lastExit()` reads ApplicationExitInfo; the page logs these through `N.takeNativeLog()` (kind `app`) at start and resume.
  `UploadService.onTimeout` stops cleanly at Android 15's 6-hour dataSync limit (queue resumes next start). building.js waits out
  `webglcontextlost`. Drive sign-in lapse: the top pill reads "Sign in to Drive again" (uploads, sync or Claude requests) and signs in on tap.
  Updates: `Bridge.checkUpdate` (GitHub Releases API, at start every 6 h + Settings > About) and `getUpdate(url)` (download to
  files/update, open Android's installer via FileShare; needs "install unknown apps" for Frame Grabber; REQUEST_INSTALL_PACKAGES).
- fg-40 from the tablet test: (1) copies of BT.2020 sources use tuning word `cs` (8-bit, resize, then `colorspace=all=bt709:iall=bt2020:fast=1`
  on the small picture): matches the old colours within 42 dB, and the test showed the full-size colour change cost ~1/3 of a 4K copy;
  falls back to the old chain once per encoder if it fails. Decoding itself is now the floor (4K60 every other frame ~4.3x the length,
  1080p60 ~2.8x); more threads did not help. (2) `Media.probe` adds `hwPlays` (`canDecode`: a non-secure decoder takes that size) and
  `bt2020`; `needsCopy` = !hwPlays or not H.264; PrepService also copies what the tablet can't decode (4K SDR); the editor skips the
  phone player when `hwPlays === false`. (3) Folder listing has its own thread (`lister`): it waited behind tag reading (79 s in the
  test). (4) building.js `batchTiles()` merges the ~900 tile meshes into one per material + shadow setting (18 meshes); taps use
  `hitData()` (per-triangle owner -> userData). `census()` counts meshes per group for tests.
- fg-41 (released as fg-42: the fg-41 run failed to compile) pre-existing conditions markup (owner approved the mockups 12/07 and asked for scratches, debris, dust, droppings and material
  splatter, door/window types, railing/window/slider/screen/tile condition, plus a spoken script): `js/checklist.js` holds one vocabulary
  (`ELEMENTS` with spoken words, types and parts; `CONDS`; `STATUS` colours pre/dur/fix/ref; `SCRIPT` + `SCRIPT_RULES`), `momentsFrom(words)`
  (Vosk words -> {t, el, part, cond, mat, size, where, ok, na, type}), `captionOf`, `checkFor(u)` (your taps in `unitMeta(u).check` >
  photo findings > narration) and `checkedRows(u)` for the PDF (job markings `ref` are not damage; said-but-not-photographed items are listed).
  Editor: whole-video listen (`listen(v)`, auto once per video when the speech model is there; words in files `speech/<id>.json`, only
  `v.moments` in the state), chips on `#tl-moments` (lanes; tap = jump, next Grab carries the caption via `momentNear`), finding presets
  `#ed-presets` (photo mode: next drag/tap = circle in the status colour + linked numbered callout {el, cond, status, desc, of}),
  side panel `#ed-side` (checklist / findings list with status and caption), `scriptSheet`. Evidence: `Bridge.hashFile(kind, target)`
  (SHA-256, own `hasher` thread): `fingerprintVideos()` after rescan sets `v.sha256`; each grab sets `shot.rawSha`; `shot.log` records
  grab, findings, captions, saves. PDF (`Pdfs`): "What was checked" table, coloured findings + legend, findings under each photo,
  statement (`settings.statement` or default), "Original files" page with SHA-256. Clips drop audio unless `settings.clipSound`
  (Florida all-party consent; `setRemoveAudio`).
- fg-43/44 QR cards: one card per drop and unit (owner: "made for the drop and unit"), payload `LAPALMA:UNIT:408:D6` (old cards
  `LAPALMA:UNIT:408` still read); `Media.scanTag` returns {unit, drop} and the page sets `v.drop`. `Pdfs.qrSheet` lays out 10 a page
  (2 x 5, each exactly 3.5 x 2 in since 12/11, code ~1.6 in, shared cut lines), label "D6 / 4 / A" like the blue spray marks (letter = the stack's place in
  `S.stackMap[drop].stacks` when a drop has two). Building tab QR button (`cardsFor(drops)`, `printCards` in app.js): your drops
  first (today's `S.plan.drops` + drops with a stage up in `S.stageAt`), typed drops or units, or the whole building not printed yet;
  printed cards in `S.qrPrinted["drop|unit"]`. A drop with no stacks set (e.g. 28A) has no cards.
- fg-45: (1) Claude requests (`ask` in claude.js) take pictures as a file or {rel, crop, label}; whole frames go at 1280 px (pass 1024),
  close-ups are cut from the full-size frame (`imageB64(rel, max, crop)`, `around()`), labels ride in `data.pictures` (the helper's
  prompts include the request data). Notes: whole frame + a close-up per circled finding (`notePictures`), or the middle. Tag: the
  start frames + a close-up of the middle of frame 1. (Research: the artifact route shrinks images to ~1.2 MP.) (2) building.js
  "sharp when still": movement is judged from the camera's real position each frame (the OrbitControls 'change' event fired at rest,
  so idle never started); 0.7 s still = redraw at full device pixel ratio, then only every 12th frame; back to the tier's ratio on
  movement; autoQ ignores sharp frames. `stillInfo()` for tests.
- fg-48 realism (scope: ray-traced light baked on the CPU, reflection capture, photo mode; the tablet has no GPU headroom, see fg-38):
  - Close-up `js/unitview.js` `createUnitView(host, { unit, drop, balcony, unitWidth, wall, onPick, bench, noKeep })`: same API as before
    (SURFACES, `dims()`, refresh / setPreset / placing / snapshot / dispose) plus `whenBaked`, `info()`, `settingsChanged()`, `timeFast()`,
    `timePhoto()`. Test hook `window.__closeup.open(u, drop)` / `.view()` (app.js).
  - `js/rmodel.js`: `modelOpts(dims, { imp, shut, ply, film, deck, floor, floors })` -> options (`optsKey` = cache key), `buildModel(o)` ->
    `quads` (big flat surfaces, `bake` = light texels per foot, `dys` = floors they repeat on), `parts` (small parts as triangle soups per
    material), `picks` (tap rectangles per SURFACES key). `PROFILE` i / n / m = impact (Unit 406 photo: 4 in frame, 3.5 in stiles, dark
    mirror glass) / non-impact (Unit 210: 1.5-2 in, clear glass, insect screens on window lower sashes) / unknown (medium). `layout()` packs
    the quads' light textures into one 512-wide atlas; `partSets()` groups parts per material and overhead-or-not. No DOM: workers build it too.
  - `js/rbake.js` (bake core: `occluders`, `sampler`, `bakeShare`, `bakeTiles`, `QUALITY` quick/full), `js/rworker.js` (module Worker),
    `js/rbaker.js` (pool of `cores()` = hardwareConcurrency - 1, max 7; `bakeUnit`, `skyPicture`, `bakeFacade`, `stopBakes`; kept bakes
    `files/bake/<key>.bin` + `index.json`, newest 14, written with `N.saveImage` / `N.writeText`, read with `fileUrl`). Sample = RGB sky +
    one bounce, A = sun disc visible. Small parts are sampled pulled 35% toward their triangle's middle (pickets sit inside rails).
  - `js/rsky.js` (`makeSky({elev, azim})`, `skyRows`, `skyTexture`, `withSun`, `sunAngles`, `GOLDEN`; equirect u = atan(z,x)/2pi+.5,
    v = asin(y)/pi+.5, row 0 at the bottom, flipY false), `js/rtextures.js` (stucco, tile, `deck('coated'|'concrete')`), `js/rsun.js`
    (`sunDir`, `goldenDir`, `modelSun()`, `goldMode()`; building.js re-exports `sunDir`).
  - Fast view: `useBake(mat, perVertex)` patches MeshStandardMaterial in `onBeforeCompile` (the #include lines are UNEXPANDED there: it
    swaps in edited copies of `ShaderChunk.lights_fragment_begin` / `_maps`); atlas = half-float DataTexture on `lightMap` channel 1 (`uv1`),
    small parts use attribute `baked`. `capture()` = CubeCamera 256 -> PMREM for glass and frames. ~20 draw calls. Sun moves 3 degrees ->
    `reSun()` re-bakes in the background (60 s timer); night or sun under 4 degrees -> golden hour.
  - Photo mode `js/rphoto.js` `createPhoto(renderer, { kind, scale, bounces, textureSize })` wraps vendor `three-gpu-pathtracer.module.js`
    (0.0.23, + `three-mesh-bvh.module.js` 0.7.8, both MIT, bundled with esbuild, `three` -> `./three.module.js`; r160 needs
    `Scene.prototype.environmentRotation / backgroundRotation / environmentIntensity`, set there). Starts after 1 s still, shows from 6
    passes (`SHOW`), tiles a side adapt to the step time, DenoiseMaterial on draw, max 300 passes. `tracePrep()` swaps glass to transmission
    materials and the sun lamp for a sun disc in the sky (`withSun`). `pt.dispose()` of 0.0.23 throws: rphoto disposes the parts itself.
  - Repairs as they stand `js/rdecals.js`: `stageKey(r)`, `isLinear(r)` (crack / LF / length only), `decalCanvas({linear, stage, mk, w, h})`
    (mark = outline + hatch or a line; prep = chipped concrete or routed groove, mark-out still visible; insp = plastic lath + fasteners or
    sealant bead; rep = fresh grey patch or 7 in band; fin = faint), `tileOff(u)` (tile removal prepped -> bare slab), `filmOn(drop)` (blue
    protective film + tape from the first Prepped repair on the drop until all are Final OK; display only). New optional repair field `mk`
    ('spray' | 'crayon' | 'marker' | 'orange', missing = spray; picker `rp-mk` in the repair sheet, written only when picked).
  - Openings: `imp` ('impact' | 'non' | '') per unit portion from the field app (`unitLook()` in unitview.js; sync.js `normalize()` passes it
    through, also from a backup file's `collections.units`). Shutter stacks only where `shut.st === 'in'`; `rep` wall/new = plywood.
    Balcony type / custom gets optional `floor` ('tile' | 'coated' | 'concrete', select in `balconyFields`).
  - Building (`building.js`): facade light per kind of tile (`tref.key` = balcony/window + width + facing + top floor), baked once by
    `bakeFacade` and reused: `facadeVerts` / `facadeSample` / `facadeScene` / `facadeAsk` / `facadeFill`; attribute `fbake` on the merged
    tile meshes (stored as 1 - ratio so a mesh WITHOUT it reads 0,0,0,1 = unshaded; patch `facadeLit(mat)`); the painted shade planes
    (`shadeMat`, `sideShade`) hide while it is on. Still 18 tile meshes. Sun glints: one `THREE.Points` (`glintMat`, `buildGlints`), no bloom.
    Whole-building photo mode: `photoStep` / `tracePrep` (instanced meshes are expanded with `expand()`, shader-material meshes and the
    lamps left out, sky + sun disc as the only light; Showcase only; auto-turn stays off while it is switched on). `realismInfo()` for tests.
  - Settings (existing Building model card): `model.sunMode` 'real' | 'gold', `model.photoClose` (default true), `model.photoBld` (false);
    `settings.helpLang`. Help card = `sec('help')` in app.js from `js/help.js` (`HELP.en` / `HELP.es`: add an entry to both per feature).
  - Tablet test: `closeupBench()` in tabtest.js -> `R.closeup` { bake { quick, full }, fast, photo }; `bld.benchLimits()` -> `R.limits`
    { facadeBake, post [straight, off-screen, bloom full/half/quarter, ambient occlusion], trisSweep, callsSweep, photoBuilding }.
    Measures only. `summary(R)` prints them.
- fg-49 speed, from the fg-48 tablet test (the limit is pixels and per-pixel shading, not triangles or shadows: close-up 49.5 ms at
  2560x1402 with 20 draw calls; showcase high 54 ms, 36 ms at pixel ratio 1, no change with shadows off; bloom +27-32 ms at any size):
  - Moving against still resolution. Close-up (`unitview.js` loop): `mv` (starts .5, floor `MV_MIN` .4) x the full ratio while the camera
    moves or settles (220 ms), adapting toward 16 ms from the frame times (down fast, up after 3 good windows and a 4 s hold); full ratio
    at rest, before photo mode's 1 s; `setPR()`; `snapshot()` forces full. Building (`building.js` loop): the same `mv` (starts .7, floor .5)
    on top of the tier's `basePR()` in every look; the auto quality tier only drops once `mv` is at its floor and only rises once it is back at 1.
  - Showcase cheap surface shader: `facadeLit(mat)` is now the Showcase patch for every MeshStandardMaterial (`litAll()` after `rebuild()`;
    it returns early in other looks, cache key ''). Plain surfaces: sky fill from six colours `amb` (uniform `fgAmb[6]`, an ambient cube
    read back from the sky scene by `setAmb()` in `setSky`, with a plain fallback if the read-back fails: `amb.ok`), matte direct light
    (`RE_Direct_Matte`), no `RE_IndirectSpecular`. `reflective(m)` (glass, water, window frames: `userData.keepEnv` except plywood,
    `glassMat`, `litMat`) keep the full shader. `cheapOn` switches it for the test. Looks the same within a few 8-bit levels.
  - Photo mode in two stages (`rphoto.js`): quick picture at half size (`LOW_SHOW` 5 passes to show, `LOW_END` 14), held in a render
    target (`hold()`) while the full-size picture gathers `FULL_SHOW` 4 passes, then full size refines. `photo.shown / label / done /
    phase / compiling`; `preload()`; `timePhoto()` for the test. The close-up fetches it, builds the traced scene and lets the shaders
    compile (three's compileAsync) once the sky is in and the view has rested 300 ms (`photoCan()`), so the first picture is quick.
  - Whole-building photo mode gating (Daniel: "can't ray trace the showcase view" on fg-48, nothing in the log): `photoAsked()` /
    `photoBlock()` give the reason; `photoNote()` shows it and logs each new reason (`plog`, kind `model`, "building photo mode: ...":
    switched on, ready, scene built, first picture, failures). Not in Showcase = the note "Photo mode needs the Showcase look · tap to
    switch" (tap switches the look). Still = the camera's own pose unchanged for 1 s (`lastCam`, `pointerHeld`), no longer `lastPoke`
    (which redraws poke); a changed model re-builds the traced scene; the idle frame skips don't apply while it is switched on; watchdog
    logs at 20 s, stops at 90 s. The toggle resets a stopped state (`settingsChanged`).
  - Traced pictures don't start over for background work (Daniel: "it resets at like 170 passes"): the tracer restarts on ANY change of
    drawing-buffer size, and saves/syncs (`refresh()` -> `rebuild()` + `poke()`) briefly lowered the moving resolution. While `bPhoto === 'on'`
    the loop leaves the pixel ratio alone (`tracing`); `rebuild()` only marks the scene stale (soft: rebuilt when you next move); `hard(why)`
    (unit picked, view, cutaway, replay, stage filter, settings, the sun's key changing) starts it again and logs "started again at N passes:
    why"; the 60 s live sun skips while tracing; the facade light is raster-only and never marks it stale. Entering sets the full device
    pixel ratio first and ends the OrbitControls glide (damping off for one update: its slow crawl crossed the 'moved' line ~30 s in);
    while tracing, only a move over ~1 in (or a hair of a turn) counts. Finished = "Photo mode · finished, 300 passes" + log. Close-up the same (`staleHard`: textures and sky only; sun timer skips).
  - Tablet test: `R.closeup.fastHalf`, `R.closeup.moving` (`timeFast(n, ratio)`, `timeMoving()`), `R.limits.showcase` (full / cheap shader
    at tier and moving sharpness), photo `firstMs` / `againMs` / `fullMs` (close-up and building).
- 12/11 "failed copies": 128 of 134 were `._IMG_xxxx.MOV`, the info files a Mac leaves on an SD card (not videos). `Saf.isVideo`, the
  desktop `VIDEO` regex and `rescan()` skip names starting `._`; `loadState` drops saved `._` videos no shot points to. The rest failed
  because the SD card went away mid-run ("No root for 4A21-0000"): `copyState` says "Card or file was missing · try again"; a new run retries.
- 12/11 Whole SD card source (Android's folder picker refuses the top of a card, "for privacy, create a folder"; no room on the card to
  move videos into one): `MediaSrc.java` reads a volume through MediaStore with READ_MEDIA_VIDEO (`Bridge.mediaVolumes` asks first via
  `MainActivity.askPerm`). Source tree = "media:<volume>"; `listVideos` / `listDir` / `folderName` branch on `MediaSrc.is(tree)`; videos are
  content://media links (every reader already uses the ContentResolver). Button `src-card` (hidden when `nativeHas('mediaVolumes')` is false,
  e.g. the PC). Existing videos match by name + size in `rescan()`, so their units/photos carry over. `Bridge.deleteDocs(urisJson)` -> {done,
  failed}: SAF files one by one, media files in ONE `MediaStore.createDeleteRequest` dialog; `deleteDoc` routes media links there too.
- 12/11 Delete exact copies (Duplicates view, `deleteExactCopies` in app.js): hashes each duplicate and its original in full (`hashFile`, SHA-256
  + size) and deletes only identical ones; skips copies with work on them, Drive copies (`apps.docs`), same name as the original (could be one
  file reached two ways), unreadable ones; shows both lists before deleting.
- 12/11 Compare (Duplicates row chip `data-cmp`, `compareSheet(v)` in app.js): copy vs original side by side (details with matching cells in
  green, why matched, `Check byte for byte` = SHA-256 of both), frames at 10/50/90% from each (`N.grab` ids `cmp_<id>_<i>`, `frameSig` /
  `sigDiff` < 6 = look the same), Open in the editor, Not a duplicate, Move the copy to trash. Styles `.cmpgrid` / `.cmprow`.
- 12/11 Cloud copies (Daniel has no PC; the tablet's CPU decode is the floor): `.github/workflows/copies.yml` (every 15 min + manual,
  concurrency group) runs `cloud/copies.mjs`: `plan` reads the newest "Frame Grabber cloud jobs.json" (written by the tablet into App sync),
  lists "App sync/Frame Grabber copies", finds each original in Drive by exact name + size, writes "Frame Grabber cloud status.json"
  {at, done, queued, notInDrive, failed} and a matrix of up to 24 base64 jobs (logs never name videos); `convert` downloads, runs
  `ffArgs` (= the tablet's s1080 `cs` picture: fps 30, short side 1080, colorspace after resize, libx264 veryfast crf 20, AAC) and
  uploads "<name>__<size>.mp4" (failure = "<name>__<size>.failed.txt", retried after a day). Key = secret FG_DRIVE = base64
  {c, s, r} (Desktop OAuth client id, secret, refresh token); no secret = the run says so and stops. Tested against a mock Drive.
  Tablet: `Cloud.java` (connect = browser sign-in, PKCE, loopback redirect to LocalServer `/oauth`, key to the clipboard marked sensitive,
  never saved; `list` / `fetch` = Drive listAll + downloadTo into proxy/<id>_s1080.mp4 via .part), Bridge `cloudConnect / cloudCopyAgain /
  cloudList / cloudFetch / openUrl`. Page `js/cloud.js`: `needsCloud` (no full copy, needsCopy !== false), `cloudJobsSoon` (from
  ui.changed), `cloudCheck` (start, every 5 min, after rescan, Check now), `cloudState` coming/failed/notInDrive, `S.cloudStatus`,
  `S.settings.cloud` {on, sent, checked, err}; Settings card `cloud-card` (`cloudHtml`); copyState "Cloud copy coming" / "Downloading copy";
  prepTodo skips videos coming from the cloud. Rescan's probe now keeps vcodec/hdr/needsCopy/hwPlays/bt2020.
- 12/11 Quick look: `Soft.quick` (`-skip_frame nokey`, 720p, `-fps_mode vfr`, AAC; tested ~9x faster than a full copy on a 4K HLG sample),
  `Clips.proxy` mode 'quick', editor player `copyQuick` first for HDR / hwPlays=false videos with no full copy (`fullCopy()` in cloud.js
  ignores it); never remembered as the winner nor set as `v.proxy`.
- 12/15 West wall (Daniel's photos): Drops 1 (stack 6) and 2 (stack 7) are the only balconies there, each at a building corner, then the
  unit's window column, then the stair tower between them. `plan.js` `DROP_ENDS` / `dropSides(drop)` / `dropLayout(drop, len, sgn)`.
  Close-up: `modelOpts(..., { sides })` -> `o.nb` ('bb' default; 'c' corner = slab ends, side wall runs back; 'w' = window column + stair
  tower; `optsKey` adds `_nb` only when not 'bb' so old bakes stay valid). Building: balcony part shifted to the corner (`bA`, `bW`;
  repairs and facade light follow; `tref.lone` = no neighbour balconies in the facade bake).
  Drop 2 photos (12/15): the window column and stair tower come out level with the balcony front, so the balcony's inner end is a
  full-height wall with a door (rmodel knee-wall loop `full`); balcony type 'WC' "West corner" (243 in outside to outside of the knee
  walls, 4-panel slider, depth 6 guessed) added once by `loadState` (`settings.westCorner`) and given to Drops 1 and 2 if they had none.
- 12/15 "not responding" in the close-up (fg-58): the WebView draws on the app's own drawing thread, so long tracing bursts held up the
  whole app. `rphoto.js` times each step from the frame it was drawn on (`stepAt`): over 150 ms = rest about that long before the next;
  over 400 ms = more tiles at once (low phase too, `lowTiles`, up to 12); two steps over 2.5 s = `gaveUp[kind]` (photo mode off for that
  view until the app restarts; close-up says so, building `photoOff`). Logs: "close-up photo: traced scene built in N ms", "first picture,
  slowest step N ms", "stopped: ...". Quick way out for the person: Settings > Building model, photo mode in the close-up off.
- Troubleshooting log: `logEvent()` (state.js) keeps the last 400 events (player attempts, sync, JS errors) and
  copies them to Drive `App sync/Frame Grabber log.txt`. Read that file to diagnose problems on the tablet.

## Windows version (desktop/, fg-47 on)
- Electron app that loads the SAME page (`app/src/main/assets/web`, copied in as `resources/web` by electron-builder). Nothing in the
  page is PC-only: `window.Native` is provided by `desktop/preload.js` with the same method names and argument order as Bridge.java.
  CI job `windows` (windows-latest) builds `Frame-Grabber-Setup.exe` (NSIS one-click, per user) and adds it to the same `fg-N` release.
  Version = 1.0.<run number>; `checkUpdate` picks the `.exe` asset, `getUpdate` runs it with `/S --force-run` and quits.
- `main.js`: window, local server, IPC (`nsync` sync calls, `nfire` fire-and-forget, `ncall` async → `{ok, v|err}`), hidden speech window.
  `FG_DATA_DIR` env overrides the data folder (tests). Data lives in `%APPDATA%/Frame Grabber/files` (= Android filesDir).
- `preload.js`: the Native shim; codec check (`caps()` → `webCaps`, decides `needsCopy`); clip overlays drawn on a canvas here
  (port of Clips.draw/stampAndMark, one PNG per span where the visible set or the stamp minute changes); `pickImage` (file dialog, upright,
  ≤2400 px like the tablet); `dictate` (mic → 16 kHz → `sttPcm`); toasts.
- `lib/server.js` = LocalServer (/app, /media?u=<full path>, /file?p=rel, plus /speech and /vosk static).
- `lib/bridge.js` = Bridge.java: trees are folder paths, video uris are full file paths, listDir docId = full path. State save safety net
  is the same (tmp + fsync + state.prev.json + states/ daily, 7 kept); the app waits for the last save before quitting.
- `lib/ff.js` = Media + Soft + Transcode + Clips: ffmpeg-static/ffprobe-static. Copies/clips try h264_nvenc, h264_qsv, h264_amf, libx264
  (each with `-hwaccel auto`, then without); a failing GPU encoder is left out for the session. BT.2020/HDR → same `colorspace` way as
  the tablet's `cs`. probe gives `hwPlays:false` (no phone player; `nvOpen` answers "no phone player on the PC"), `needsCopy = !webPlays`.
- `lib/prep.js` = PrepService (queue, editor joins, speeds in `speeds.json` shown as "learned").
- `lib/drive.js`: Drive = Google Drive for desktop. The "account" is the Drive folder (e.g. `G:\My Drive`, found by `candidates()` or
  picked), Drive folder ids are full paths, uploads are atomic copies into it (uploads.json queue like UploadQueue). driveTake/driveTrash
  delete the local file (Drive puts it in its trash).
- `lib/speech.js`: same Vosk small model URL; unzipped, then re-packed as `vosk-model.tar.gz` with a top folder (vosk-browser strips
  the first path part). `speech/speech.html` runs vosk-browser (every chunk answers once + one final).
- Tag reading: jsQR on raw RGBA frames; numbers with tesseract.js (English data from `@tesseract.js-data/eng`, put in `files/ocr` so it
  never downloads; in Electron tesseract treats langPath as a URL, the cache file avoids that).
- PDFs: `lib/pdfs.js`, `lib/asbuilt.js`, `lib/scalecard.js` (+ `pdfutil.js`) are ports of Pdfs/AsBuilt/ScaleCard on pdfkit 0.17
  (pin: newer pdfkit pulls an ESM-only fontkit that Electron 33's Node can't require). Print/open = the PC's PDF viewer.
- Test: `xvfb-run` + Playwright `_electron.launch` with `FG_DATA_DIR`; call `N.*` from `import('/app/js/native.js')`.
- Not yet: tablet + PC working the same units (merge through Drive) — next batch.

## Field app (claude.ai artifact Y8aZqr7b2TXtjPRnFEmXU2)
- Its repairs: `{drop (field drop id), num, sub, stack, floor, item (bid item id), qty, where, notes, prev, st:{stageKey:{date}}}`;
  stages `mark/prep/insp/rep/fin` (Marked, Prepped, Eng. OK, Repaired, Final OK), configurable.
- Its Job Info has "Tablet app sync": writes the sync file through the Google Drive connector, trashes the previous
  one, and folds in `tab_*` repairs from the tablet. Tablet keeps pins, sizes, photos; field app keeps what it typed.
- Reads Drive files with `download_file_content` (byte exact). `read_file_content` lags on new files and escapes markdown
  (`\[`), so it's only the fallback (unescaped).
- v81: each unit portion (collection `units`, id `p-<unit>-<area>`) also has `shut` {st none/no/in/removed, date, removed, by, notified, notes},
  `rep` {st none/wall/new/done, up, in, down, notes} and `scr.st` can be `back` (reinstalled, `scr.back`). Rule: shutters taken off are never
  put back by D R; screens are; a weather wall stands in while a slider or window is replaced. The sync file carries them as `openings`
  [{unit, area, drop (field id), door, shut, scr, rep}]; the tablet shows them on the unit card, the model and the unit PDF (`openingLines`).
- v82: the helper also answers kind `pass` (first pass: numbered frames in, `{picks:[{i, note, type}]}` out; it waits until every
  picture of a request has uploaded so the numbering matches).
- v83: `pullDaily` reads "Frame Grabber daily.json" during sync; the Daily Log shows a "From the tablet" card for that date
  (`tabDailyCard`); Add appends the lines to the rough notes (`l.rough`), nothing is added without a tap.
- "Claude helper for the tablet" (same card): every 90 s while open with sync on, answers FG requests with `sample.json`.
- v79: `SITE_LOOK` (what the building, shutters, spray marks, shoring and rigging look like, learned from the job photos) goes into photo
  sorting (`aiContext`) and the helper's note/summary prompts; the tag prompt knows blue marks "D6 / 4 / A" = drop, floor, balcony letter
  (Drop 6: A = stack 8, B = stack 9). Daniel's taught facts (`config/memory`) still win. Job photos: Drive folder "Photos and documents".

## Data
- Unit number = floor digit + 2-digit stack (406 = floor 4, stack 6). Stacks run 1–17 with no 13.
  There are 39 drops (1–38 plus 28A).
- Drive layout: `Pre-existing conditions (videos and photos)/Stack N/Unit NNN/`, plus `As-builts/` and `App sync/`.
- Settings: features (`on(key)`; off hides, data stays), model, windLimit, sync, balconyTypes, dropBalcony, stages, codes.
