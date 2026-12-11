package com.strickland.framegrabber;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Everything the web UI asks the tablet to do. Each call takes a callback id; the answer comes
 * back through window.__nativeCb(id, ok, json) on the UI thread.
 */
public class Bridge {
    private final MainActivity act;
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private final ExecutorService scan = Executors.newSingleThreadExecutor();
    private final ExecutorService lister = Executors.newSingleThreadExecutor(); // folder listing never waits behind tag reading
    private final ExecutorService hasher = Executors.newSingleThreadExecutor(); // whole-file fingerprints, one at a time, out of everyone's way

    Bridge(MainActivity act) { this.act = act; }

    private ContentResolver cr() { return act.getContentResolver(); }
    private File files() { return act.getFilesDir(); }

    interface Job { Object run() throws Exception; }

    private void bg(ExecutorService ex, String cb, Job job) {
        ex.execute(() -> {
            try {
                Object r = job.run();
                act.reply(cb, true, r == null ? "null" : (r instanceof String ? JSONObject.quote((String) r) : r.toString()));
            } catch (Throwable t) {
                String msg = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                act.reply(cb, false, JSONObject.quote(msg));
            }
        });
    }

    @JavascriptInterface public String info() {
        try {
            JSONObject o = new JSONObject();
            o.put("port", act.server.port());
            o.put("token", act.server.token);
            o.put("version", BuildConfigHolder.versionName(act));
            o.put("device", Build.MODEL);
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    // ---------- state ----------
    /** The saved state; falls back to the copy before it when the newest is missing or cut short (a crash mid-write). */
    @JavascriptInterface public String loadState() {
        for (String name : new String[]{"state.json", "state.prev.json"}) {
            File f = new File(files(), name);
            if (!f.isFile() || f.length() < 2) continue;
            try (FileInputStream in = new FileInputStream(f)) {
                String j = new String(LocalServer.readAll(in), StandardCharsets.UTF_8);
                new JSONObject(j); // must be whole
                if (!name.equals("state.json")) logNative("state.json was unreadable; opened the copy before it");
                return j;
            } catch (Exception ignored) {}
        }
        return "";
    }

    // saves go through one thread, newest only: two saves can never land out of order, and a burst writes once
    private final ExecutorService saver = Executors.newSingleThreadExecutor();
    private final java.util.concurrent.atomic.AtomicReference<String> nextSave = new java.util.concurrent.atomic.AtomicReference<>();

    @JavascriptInterface public void saveState(String json) {
        if (json == null || json.length() < 2) return;
        if (nextSave.getAndSet(json) != null) return; // a write is already queued: it will take this newer one
        saver.execute(() -> {
            String j = nextSave.getAndSet(null);
            if (j == null) return;
            try {
                File tmp = new File(files(), "state.json.tmp"), dst = new File(files(), "state.json"), bak = new File(files(), "state.prev.json");
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(j.getBytes(StandardCharsets.UTF_8));
                    fos.getFD().sync(); // on the disk before it replaces anything
                }
                if (dst.isFile() && dst.length() > 1) { bak.delete(); dst.renameTo(bak); }
                if (!tmp.renameTo(dst)) logNative("could not put the saved state in place");
                dailyCopy(dst);
            } catch (Exception e) { logNative("save failed: " + e.getMessage()); }
        });
    }

    /** One copy of the state per day in states/, the newest 7 kept: a bad day can be undone from the day before. */
    private void dailyCopy(File dst) {
        try {
            File dir = new File(files(), "states");
            dir.mkdirs();
            String day = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
            File f = new File(dir, "state-" + day + ".json");
            if (f.isFile()) return;
            try (FileInputStream in = new FileInputStream(dst); FileOutputStream out = new FileOutputStream(f)) { copy(in, out); out.getFD().sync(); }
            File[] all = dir.listFiles((d, n) -> n.startsWith("state-") && n.endsWith(".json"));
            if (all != null && all.length > 7) {
                java.util.Arrays.sort(all, (x, y) -> x.getName().compareTo(y.getName()));
                for (int i = 0; i < all.length - 7; i++) all[i].delete();
            }
        } catch (Exception e) { logNative("daily copy of the state failed: " + e.getMessage()); }
    }

    /** Things the Java side wants in the troubleshooting log; the page collects them with takeNativeLog(). */
    private static final java.util.List<String> nativeLog = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
    static void logNative(String t) { if (nativeLog.size() < 50) nativeLog.add(t); }
    @JavascriptInterface public String takeNativeLog() {
        JSONArray a = new JSONArray();
        synchronized (nativeLog) { for (String t : nativeLog) a.put(t); nativeLog.clear(); }
        File crash = new File(files(), "crash.txt");
        if (crash.isFile()) {
            try (FileInputStream in = new FileInputStream(crash)) { a.put("the app closed with an error last time: " + new String(LocalServer.readAll(in), StandardCharsets.UTF_8)); } catch (Exception ignored) {}
            crash.delete();
        }
        String exit = MainActivity.lastExit(act);
        if (exit != null) a.put(exit);
        return a.toString();
    }

    // ---------- updates from GitHub Releases ----------
    static final String REPO = "danielrstrickland-cell/frame-grabber";

    /** The newest release: {have, latest, tag, url, size, notes}. */
    @JavascriptInterface public void checkUpdate(String cb) {
        bg(io, cb, () -> {
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL("https://api.github.com/repos/" + REPO + "/releases/latest").openConnection();
            c.setConnectTimeout(15000); c.setReadTimeout(20000);
            c.setRequestProperty("Accept", "application/vnd.github+json");
            int code = c.getResponseCode();
            if (code != 200) throw new Exception(code == 403 || code == 429 ? "GitHub says to try again later" : "GitHub answered " + code);
            JSONObject r;
            try (java.io.InputStream in = c.getInputStream()) { r = new JSONObject(new String(LocalServer.readAll(in), StandardCharsets.UTF_8)); }
            String tag = r.optString("tag_name");
            int latest = 0;
            try { latest = Integer.parseInt(tag.replaceAll("\\D", "")); } catch (Exception ignored) {}
            JSONObject o = new JSONObject().put("have", BuildConfigHolder.versionCode(act)).put("latest", latest).put("tag", tag)
                    .put("notes", r.optString("name")).put("at", r.optString("published_at"));
            JSONArray as = r.optJSONArray("assets");
            if (as != null) for (int i = 0; i < as.length(); i++) {
                JSONObject a = as.getJSONObject(i);
                if (a.optString("name").endsWith(".apk")) { o.put("url", a.optString("browser_download_url")); o.put("size", a.optLong("size")); }
            }
            return o;
        });
    }

    /** Downloads the newest build and opens Android's installer for it (Android asks to confirm; the app's data stays). */
    @JavascriptInterface public void getUpdate(String cb, String url) {
        bg(io, cb, () -> {
            if (url == null || !url.startsWith("https://github.com/" + REPO + "/releases/download/")) throw new Exception("not this app's download");
            if (android.os.Build.VERSION.SDK_INT >= 26 && !act.getPackageManager().canRequestPackageInstalls()) {
                act.runOnUiThread(() -> {
                    try { act.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.getPackageName()))); } catch (Exception ignored) {}
                });
                throw new Exception("Turn on \"Allow from this source\" for Frame Grabber, then tap Update again");
            }
            File dir = new File(files(), "update");
            dir.mkdirs();
            File part = new File(dir, "frame-grabber.part"), apk = new File(dir, "frame-grabber.apk");
            part.delete();
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(20000); c.setReadTimeout(60000);
            int code = c.getResponseCode();
            if (code != 200) throw new Exception("download answered " + code);
            long total = c.getContentLengthLong(), got = 0;
            int lastPct = -1;
            try (java.io.InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
                byte[] b = new byte[1 << 16];
                int n;
                while ((n = in.read(b)) > 0) {
                    out.write(b, 0, n);
                    got += n;
                    int pct = total > 0 ? (int) (got * 100 / total) : 0;
                    if (pct != lastPct) { lastPct = pct; act.event("update", "{\"pct\":" + pct + "}"); }
                }
                out.getFD().sync();
            }
            if (total > 0 && got != total) throw new Exception("the download stopped early");
            apk.delete();
            if (!part.renameTo(apk)) throw new Exception("could not keep the download");
            Uri u = FileShare.uriFor(act, apk);
            act.runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(u, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                try { act.startActivity(i); } catch (Exception e) { act.event("update", "{\"err\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}"); }
            });
            return new JSONObject().put("mb", got >> 20);
        });
    }

    @JavascriptInterface public void toast(String msg) {
        act.runOnUiThread(() -> Toast.makeText(act, msg, Toast.LENGTH_SHORT).show());
    }

    // ---------- folders ----------
    /** purpose: "source" (videos) or "output" (where photos and PDFs go). */
    @JavascriptInterface public void pickFolder(String cb, String purpose) {
        act.runOnUiThread(() -> act.pickTree(cb));
    }

    // ---------- cloud copies (12/11, Cloud.java + .github/workflows/copies.yml) ----------
    private final ExecutorService cloudEx = Executors.newSingleThreadExecutor(); // one download at a time

    /** One-time Google sign-in in the browser; answers when the key is on the clipboard. */
    @JavascriptInterface public void cloudConnect(String cb, String clientId, String secret) {
        act.runOnUiThread(() -> {
            try { Cloud.connect(act, cb, clientId, secret, act.server.port()); }
            catch (Exception e) { act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage()))); }
        });
    }

    /** Puts the key from this session's sign-in on the clipboard again (false = none: sign in again). */
    @JavascriptInterface public boolean cloudCopyAgain() {
        String k = Cloud.lastKey;
        if (k == null) return false;
        act.runOnUiThread(() -> Cloud.copy(act, k));
        return true;
    }

    @JavascriptInterface public void cloudList(String cb, String email, String root) {
        bg(io, cb, () -> Cloud.list(act, email, root));
    }

    @JavascriptInterface public void cloudFetch(String cb, String email, String id, String rel) {
        bg(cloudEx, cb, () -> Cloud.fetch(act, files(), email, id, rel));
    }

    /** Opens a web page in the browser. */
    @JavascriptInterface public void openUrl(String url) {
        if (url == null || !url.startsWith("https://")) return;
        act.runOnUiThread(() -> { try { act.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) {} });
    }

    /** The storage volumes (SD card first) to use whole as a video source; asks for "Photos and videos" access first. */
    @JavascriptInterface public void mediaVolumes(String cb) {
        String[] perms = android.os.Build.VERSION.SDK_INT >= 33 ? new String[]{android.Manifest.permission.READ_MEDIA_VIDEO}
                : new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE};
        act.runOnUiThread(() -> act.askPerm(perms, ok -> {
            if (ok) bg(io, cb, () -> MediaSrc.volumes(act));
            else act.reply(cb, false, JSONObject.quote("Frame Grabber needs Photos and videos access (choose Allow all) to read the SD card. You can change it in Android Settings > Apps > Frame Grabber > Permissions."));
        }));
    }

    @JavascriptInterface public void folderName(String cb, String tree) {
        if (MediaSrc.is(tree)) { bg(io, cb, () -> MediaSrc.name(act, tree) + " (whole card)"); return; }
        bg(io, cb, () -> {
            Uri t = Uri.parse(tree);
            Uri doc = Saf.rootDoc(t);
            try (android.database.Cursor c = cr().query(doc, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) return c.getString(0);
            }
            return t.getLastPathSegment();
        });
    }

    @JavascriptInterface public void listVideos(String cb, String tree) {
        if (MediaSrc.is(tree)) { bg(lister, cb, () -> MediaSrc.videos(cr(), tree)); return; }
        bg(lister, cb, () -> Saf.videos(cr(), Uri.parse(tree), 6));
    }

    @JavascriptInterface public void listDir(String cb, String tree, String docId) {
        if (MediaSrc.is(tree)) { bg(io, cb, () -> MediaSrc.listDir(cr(), tree, docId)); return; }
        bg(io, cb, () -> Saf.listDir(cr(), Uri.parse(tree), docId));
    }

    // ---------- video ----------
    @JavascriptInterface public void probe(String cb, String uri) {
        bg(scan, cb, () -> Media.probe(act, Uri.parse(uri)));
    }

    @JavascriptInterface public void grab(String cb, String uri, double timeMs, String shotId, String proxyRel) {
        bg(io, cb, () -> {
            File out = new File(files(), "frames/" + safe(shotId) + ".jpg");
            JSONObject o;
            try {
                o = Media.grab(act, Uri.parse(uri), (long) timeMs, out);
            } catch (Exception e) {
                // the tablet can't decode the original (iPhone HDR): the built-in decoder takes the exact frame at full size
                try {
                    Soft.frame(act, Uri.parse(uri), (long) timeMs, out, 0, true);
                    android.graphics.BitmapFactory.Options bo = new android.graphics.BitmapFactory.Options();
                    bo.inJustDecodeBounds = true;
                    android.graphics.BitmapFactory.decodeFile(out.getAbsolutePath(), bo);
                    o = new JSONObject().put("w", bo.outWidth).put("h", bo.outHeight);
                } catch (Throwable e2) {
                    // last resort: from the playback copy
                    File px = proxyRel == null || proxyRel.isEmpty() || proxyRel.contains("..") ? null : new File(files(), proxyRel);
                    if (px == null || !px.isFile()) throw new Exception(e.getMessage() + " · built-in decoder: " + e2);
                    o = Media.grab(act, Uri.fromFile(px), (long) timeMs, out);
                }
            }
            o.put("file", "frames/" + safe(shotId) + ".jpg");
            return o;
        });
    }

    @JavascriptInterface public void scanQr(String cb, String uri, double durationMs) {
        bg(scan, cb, () -> Media.scanQr(act, Uri.parse(uri), (long) durationMs));
    }

    // ---------- files ----------
    /** Saves a base64 JPEG/PNG into the app's files (rel path) and returns the path. */
    @JavascriptInterface public void saveImage(String cb, String rel, String base64) {
        bg(io, cb, () -> {
            File f = new File(files(), rel);
            if (!f.getCanonicalPath().startsWith(files().getCanonicalPath())) throw new Exception("bad path");
            f.getParentFile().mkdirs();
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            try (FileOutputStream fos = new FileOutputStream(f)) { fos.write(data); }
            return rel;
        });
    }

    @JavascriptInterface public void deleteFile(String rel) {
        io.execute(() -> {
            try {
                File f = new File(files(), rel);
                if (f.getCanonicalPath().startsWith(files().getCanonicalPath())) f.delete();
            } catch (Exception ignored) {}
        });
    }

    /** Copies an app file into the output folder at Stack N/Unit NNN/name. */
    @JavascriptInterface public void export(String cb, String outTree, String foldersJson, String name, String rel, String mime) {
        bg(io, cb, () -> {
            JSONArray fa = new JSONArray(foldersJson);
            String[] folders = new String[fa.length()];
            for (int i = 0; i < fa.length(); i++) folders[i] = fa.getString(i);
            File src = new File(files(), rel);
            byte[] data;
            try (FileInputStream in = new FileInputStream(src)) { data = LocalServer.readAll(in); }
            Uri u = Saf.write(cr(), Uri.parse(outTree), folders, name, mime, data);
            return u.toString();
        });
    }

    // ---------- PDFs ----------
    @JavascriptInterface public void unitPdf(String cb, String json) {
        bg(io, cb, () -> {
            File f = Pdfs.unitReport(files(), new JSONObject(json));
            return "pdf/" + f.getName();
        });
    }

    @JavascriptInterface public void qrSheet(String cb, String unitsJson, boolean print) {
        bg(io, cb, () -> {
            File f = Pdfs.qrSheet(files(), new JSONArray(unitsJson), "La Palma");
            if (print) act.runOnUiThread(() -> act.printPdf(f, "La Palma unit QR cards"));
            return "pdf/" + f.getName();
        });
    }

    @JavascriptInterface public void printFile(String rel, String title) {
        File f = new File(files(), rel);
        act.runOnUiThread(() -> act.printPdf(f, title));
    }

    @JavascriptInterface public void openFile(String rel, String mime) {
        act.runOnUiThread(() -> act.openFile(new File(files(), rel), mime));
    }

    // ---------- voice ----------
    @JavascriptInterface public void dictate(String cb) {
        act.runOnUiThread(() -> {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Say the note");
            i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            act.startForResult(i, cb, (code, data) -> {
                if (data == null) return null;
                java.util.ArrayList<String> r = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                return (r == null || r.isEmpty()) ? null : JSONObject.quote(r.get(0));
            });
        });
    }


    // ---------- Google Drive ----------
    /** Signs in (account picker and consent when needed) and returns {email}. Empty email = pick an account. */
    @JavascriptInterface public void driveSignIn(String cb, String email) {
        io.execute(() -> signIn(cb, email, true));
    }

    private void signIn(String cb, String email, boolean allowUi) {
        try {
            String token = Drive.token(act, email);
            JSONObject o = new JSONObject();
            o.put("email", Drive.email(token));
            act.reply(cb, true, o.toString());
        } catch (Drive.NeedsUser nu) {
            if (!allowUi) { act.reply(cb, false, JSONObject.quote("Google sign-in was not finished")); return; }
            act.runOnUiThread(() -> act.startSender(nu.intent, cb, (code, data) -> {
                if (code != android.app.Activity.RESULT_OK) throw new Exception("Sign-in cancelled");
                String picked = null;
                try {
                    com.google.android.gms.auth.api.identity.AuthorizationResult r =
                            com.google.android.gms.auth.api.identity.Identity.getAuthorizationClient(act).getAuthorizationResultFromIntent(data);
                    if (r.getAccessToken() != null) {
                        final String tok = r.getAccessToken();
                        io.execute(() -> {
                            try { JSONObject o = new JSONObject(); o.put("email", Drive.email(tok)); act.reply(cb, true, o.toString()); }
                            catch (Exception e) { act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage()))); }
                        });
                        return "__async__";
                    }
                } catch (Exception ignored) {}
                io.execute(() -> signIn(cb, email, false));
                return "__async__";
            }));
        } catch (Exception e) {
            act.reply(cb, false, JSONObject.quote(e.getMessage() == null ? e.toString() : e.getMessage()));
        }
    }

    @JavascriptInterface public void driveFolders(String cb, String email, String parent) {
        bg(io, cb, () -> {
            JSONArray f = Drive.folders(Drive.token(act, email), parent);
            return f == null ? new JSONArray() : f;
        });
    }

    @JavascriptInterface public void queueUpload(String cb, String json) {
        bg(io, cb, () -> {
            JSONObject it = new JSONObject(json);
            if (!it.has("id")) it.put("id", java.util.UUID.randomUUID().toString());
            if (it.has("rel") && !it.has("size")) it.put("size", new File(files(), it.getString("rel")).length());
            UploadQueue.add(act, it);
            return it.getString("id");
        });
    }

    @JavascriptInterface public String uploadStatus() { return UploadQueue.summary(act).toString(); }

    @JavascriptInterface public void retryUploads() { UploadQueue.retryFailed(act); }

    @JavascriptInterface public void setWifiOnly(boolean on) {
        act.getSharedPreferences("fg", 0).edit().putBoolean("wifiOnly", on).apply();
        UploadQueue.kick(act);
    }

    // ---------- originals zip ----------
    /**
     * {videos:[{uri,name}], zipName, outTree?, folders[], upload?:{root,account,folders[]}}
     * Writes the zip into the tablet folder (or the app's own space) and queues it for Drive when asked.
     */
    @JavascriptInterface public void zipOriginals(String cb, String json) {
        bg(scan, cb, () -> {
            JSONObject j = new JSONObject(json);
            JSONArray vids = j.getJSONArray("videos");
            String zipName = j.getString("zipName");
            JSONArray fa = j.optJSONArray("folders");
            String[] folders = new String[fa == null ? 0 : fa.length()];
            for (int i = 0; i < folders.length; i++) folders[i] = fa.getString(i);
            String outTree = j.optString("outTree", "");
            OutputStream os;
            File local = null;
            Uri target = null;
            if (!outTree.isEmpty()) {
                os = Saf.create(cr(), Uri.parse(outTree), folders, zipName, "application/zip");
            } else {
                local = new File(files(), "zips/" + safe(zipName));
                local.getParentFile().mkdirs();
                os = new FileOutputStream(local);
            }
            long total = 0;
            try (java.util.zip.ZipOutputStream z = new java.util.zip.ZipOutputStream(new java.io.BufferedOutputStream(os, 1 << 20))) {
                z.setLevel(java.util.zip.Deflater.NO_COMPRESSION);
                for (int i = 0; i < vids.length(); i++) {
                    JSONObject v = vids.getJSONObject(i);
                    z.putNextEntry(new java.util.zip.ZipEntry(v.getString("name")));
                    try (java.io.InputStream in = cr().openInputStream(Uri.parse(v.getString("uri")))) {
                        if (in == null) throw new Exception("Can't read " + v.getString("name"));
                        copy(in, z);
                    }
                    z.closeEntry();
                    act.event("zip", new JSONObject().put("done", i + 1).put("of", vids.length()).toString());
                }
            }
            JSONObject res = new JSONObject();
            if (local != null) { total = local.length(); res.put("rel", "zips/" + local.getName()); }
            else {
                target = findFile(Uri.parse(outTree), folders, zipName);
                if (target != null) {
                    res.put("uri", target.toString());
                    try (android.content.res.AssetFileDescriptor fd = cr().openAssetFileDescriptor(target, "r")) { if (fd != null) total = fd.getLength(); }
                }
            }
            res.put("size", total);
            JSONObject up = j.optJSONObject("upload");
            if (up != null) {
                JSONObject it = new JSONObject();
                it.put("id", java.util.UUID.randomUUID().toString());
                it.put("name", zipName);
                it.put("mime", "application/zip");
                it.put("size", total);
                it.put("root", up.getString("root"));
                it.put("account", up.optString("account"));
                it.put("folders", up.optJSONArray("folders") == null ? new JSONArray() : up.getJSONArray("folders"));
                if (res.has("rel")) it.put("rel", res.getString("rel")); else it.put("uri", res.optString("uri"));
                UploadQueue.add(act, it);
                res.put("queued", true);
            }
            return res;
        });
    }

    private Uri findFile(Uri tree, String[] folders, String name) throws Exception {
        Uri parent = Saf.rootDoc(tree);
        for (String f : folders) if (f != null && !f.isEmpty()) parent = Saf.dir(cr(), tree, parent, f);
        for (Saf.Entry e : Saf.children(cr(), tree, DocumentsContract.getDocumentId(parent)))
            if (name.equals(e.name)) return e.uri;
        return null;
    }

    // ---------- scale card and Claude (through the field app) ----------
    @JavascriptInterface public void scaleCards(String cb, boolean print) {
        bg(io, cb, () -> {
            File f = ScaleCard.sheet(files());
            if (print) act.runOnUiThread(() -> act.printPdf(f, "DR scale cards"));
            return "pdf/" + f.getName();
        });
    }

    @JavascriptInterface public void findScale(String cb, String rel) {
        bg(scan, cb, () -> {
            File f = new File(files(), rel);
            if (!f.getCanonicalPath().startsWith(files().getCanonicalPath()) || !f.isFile()) throw new Exception("no photo");
            return ScaleCard.find(f);
        });
    }

    /** Reads (and then trashes) every "{prefix}*" file in a folder path under the Drive root: [{name, text}]. */
    @JavascriptInterface public void driveTake(String cb, String email, String root, String foldersJson, String prefix) {
        bg(io, cb, () -> {
            String token = Drive.token(act, email);
            JSONArray names = new JSONArray(foldersJson);
            String dir = root;
            for (int i = 0; i < names.length() && dir != null; i++) dir = Drive.find(token, dir, names.getString(i), true);
            JSONArray out = new JSONArray();
            if (dir == null) return out;
            JSONArray files = Drive.list(token, dir, prefix);
            for (int i = 0; i < files.length(); i++) {
                JSONObject f = files.getJSONObject(i);
                try {
                    out.put(new JSONObject().put("name", f.optString("name")).put("text", Drive.download(token, f.getString("id"))));
                    Drive.trash(token, f.getString("id"));
                } catch (Exception ignored) {}
            }
            return out;
        });
    }

    /** Trashes "{prefix}*" files (e.g. a request once its answer is in). */
    @JavascriptInterface public void driveTrash(String cb, String email, String root, String foldersJson, String prefix) {
        bg(io, cb, () -> {
            String token = Drive.token(act, email);
            JSONArray names = new JSONArray(foldersJson);
            String dir = root;
            for (int i = 0; i < names.length() && dir != null; i++) dir = Drive.find(token, dir, names.getString(i), true);
            if (dir == null) return 0;
            JSONArray files = Drive.list(token, dir, prefix);
            for (int i = 0; i < files.length(); i++) { try { Drive.trash(token, files.getJSONObject(i).getString("id")); } catch (Exception ignored) {} }
            return files.length();
        });
    }

    // ---------- duplicates and the trash ----------
    /** A fingerprint of a video: size plus a hash of its first and last megabyte. Same file, same print. */
    @JavascriptInterface public void fingerprint(String cb, String uri) {
        bg(scan, cb, () -> {
            Uri u = Uri.parse(uri);
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-1");
            long size;
            try (android.os.ParcelFileDescriptor pfd = cr().openFileDescriptor(u, "r");
                 FileInputStream in = new FileInputStream(pfd.getFileDescriptor());
                 java.nio.channels.FileChannel ch = in.getChannel()) {
                size = pfd.getStatSize() > 0 ? pfd.getStatSize() : ch.size();
                java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(1024 * 1024);
                long[] at = {0, Math.max(0, size - buf.capacity())};
                for (long pos : at) {
                    buf.clear();
                    int n = ch.read(buf, pos);
                    if (n > 0) md.update(buf.array(), 0, n);
                }
            }
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format("%02x", b));
            return sb.substring(0, 20) + ":" + size;
        });
    }

    /** Deletes a video file for good (from the SD card or folder it's in). */
    @JavascriptInterface public void deleteDoc(String cb, String uri) {
        if (MediaSrc.isMediaUri(Uri.parse(uri))) { deleteDocs(cb, new JSONArray().put(uri).toString(), true); return; }
        bg(io, cb, () -> DocumentsContract.deleteDocument(cr(), Uri.parse(uri)));
    }

    /** Deletes several video files: {done:[uri], failed:[{uri, err}]}. Files read through the whole-card source go to Android in one
     *  request, which shows its own "Allow Frame Grabber to delete these N videos?" dialog once. */
    @JavascriptInterface public void deleteDocs(String cb, String urisJson) { deleteDocs(cb, urisJson, false); }

    private void deleteDocs(String cb, String urisJson, boolean single) {
        io.execute(() -> {
            try {
                JSONArray in = new JSONArray(urisJson), done = new JSONArray(), failed = new JSONArray();
                java.util.List<Uri> media = new java.util.ArrayList<>();
                for (int i = 0; i < in.length(); i++) {
                    String s = in.getString(i);
                    Uri u = Uri.parse(s);
                    if (MediaSrc.isMediaUri(u)) { media.add(u); continue; }
                    try {
                        if (DocumentsContract.deleteDocument(cr(), u)) done.put(s);
                        else failed.put(new JSONObject().put("uri", s).put("err", "not deleted"));
                    } catch (Exception e) { failed.put(new JSONObject().put("uri", s).put("err", String.valueOf(e.getMessage()))); }
                }
                MainActivity.ResultMapper finish = (code, data) -> {
                    for (Uri u : media) {
                        if (code == Activity.RESULT_OK) done.put(u.toString());
                        else failed.put(new JSONObject().put("uri", u.toString()).put("err", "you chose not to delete"));
                    }
                    if (single) {
                        if (failed.length() > 0) throw new Exception(failed.getJSONObject(0).getString("err"));
                        return "true";
                    }
                    return new JSONObject().put("done", done).put("failed", failed).toString();
                };
                if (media.isEmpty()) { act.reply(cb, true, finish.map(Activity.RESULT_OK, null)); return; }
                if (android.os.Build.VERSION.SDK_INT >= 30) {
                    android.app.PendingIntent pi = MediaStore.createDeleteRequest(cr(), media);
                    act.runOnUiThread(() -> act.startSender(pi, cb, finish));
                } else {
                    for (Uri u : media) cr().delete(u, null, null);
                    act.reply(cb, true, finish.map(Activity.RESULT_OK, null));
                }
            } catch (Exception e) { act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage()))); }
        });
    }

    // ---------- the phone's own video player (under the page) ----------
    /** What's inside a file in the app's folder (a playback copy): size, top-level boxes, tracks. For the troubleshooting log. */
    @JavascriptInterface public void inspect(String cb, String rel) {
        bg(io, cb, () -> {
            File f = new File(files(), rel);
            JSONObject o = new JSONObject().put("size", f.length());
            JSONArray boxes = new JSONArray();
            try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f, "r")) {
                long pos = 0;
                while (pos + 8 <= r.length() && boxes.length() < 12) {
                    r.seek(pos);
                    long len = r.readInt() & 0xFFFFFFFFL;
                    byte[] t = new byte[4]; r.readFully(t);
                    if (len == 1) len = r.readLong(); else if (len == 0) len = r.length() - pos;
                    boxes.put(new String(t, "ISO-8859-1") + ":" + len);
                    if (len < 8) break;
                    pos += len;
                }
            }
            o.put("boxes", boxes);
            JSONArray tracks = new JSONArray();
            android.media.MediaExtractor x = new android.media.MediaExtractor();
            try {
                x.setDataSource(f.getAbsolutePath());
                for (int i = 0; i < x.getTrackCount(); i++) tracks.put(x.getTrackFormat(i).toString());
            } catch (Exception e) { tracks.put("extractor: " + e); }
            finally { x.release(); }
            return o.put("tracks", tracks);
        });
    }

    @JavascriptInterface public void nvOpen(String id, String uri, String mode) { act.runOnUiThread(() -> act.nativeVideo.open(id, uri, mode)); }
    @JavascriptInterface public void nvPlay() { act.runOnUiThread(() -> act.nativeVideo.play()); }
    @JavascriptInterface public void nvPause() { act.runOnUiThread(() -> act.nativeVideo.pause()); }
    @JavascriptInterface public void nvSeek(double ms) { act.runOnUiThread(() -> act.nativeVideo.seek((long) ms)); }
    @JavascriptInterface public void nvRate(double r) { act.runOnUiThread(() -> act.nativeVideo.rate((float) r)); }
    @JavascriptInterface public void nvRect(double x, double y, double w, double h, boolean show) { act.runOnUiThread(() -> act.nativeVideo.rect((float) x, (float) y, (float) w, (float) h, show)); }
    @JavascriptInterface public void nvClose() { act.runOnUiThread(() -> act.nativeVideo.close()); }
    /** The page is see-through so the video can show; this paints the same colour behind it. */
    @JavascriptInterface public void setBackdrop(String color) {
        act.runOnUiThread(() -> { try { act.stack.setBackgroundColor(android.graphics.Color.parseColor(color)); } catch (Exception ignored) {} });
    }

    // ---------- repairs, as-builts, field app sync ----------
    /** A photo for a repair, from the camera or the gallery, copied into the app at {rel}. Returns {rel, w, h} or null if cancelled. */
    @JavascriptInterface public void pickImage(String cb, String rel, boolean camera) {
        act.runOnUiThread(() -> {
            try {
                final File out = new File(files(), rel);
                if (!out.getCanonicalPath().startsWith(files().getCanonicalPath())) throw new Exception("bad path");
                if (camera) {
                    android.content.ContentValues cv = new android.content.ContentValues();
                    cv.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "Repair_" + System.currentTimeMillis() + ".jpg");
                    cv.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/La Palma repairs");
                    final Uri target = cr().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                    if (target == null) throw new Exception("Could not make a place for the photo");
                    Intent i = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                    i.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, target);
                    i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    act.startForResult(i, cb, (code, data) -> {
                        if (code != android.app.Activity.RESULT_OK) { try { cr().delete(target, null, null); } catch (Exception ignored) {} return null; }
                        io.execute(() -> copyImage(cb, target, out, rel));
                        return "__async__";
                    });
                } else {
                    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                    i.setType("image/*");
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    act.startForResult(i, cb, (code, data) -> {
                        if (code != android.app.Activity.RESULT_OK || data == null || data.getData() == null) return null;
                        final Uri src = data.getData();
                        io.execute(() -> copyImage(cb, src, out, rel));
                        return "__async__";
                    });
                }
            } catch (Exception e) {
                act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage())));
            }
        });
    }

    private void copyImage(String cb, Uri src, File out, String rel) {
        try {
            out.getParentFile().mkdirs();
            android.graphics.BitmapFactory.Options o = new android.graphics.BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            try (java.io.InputStream in = cr().openInputStream(src)) { android.graphics.BitmapFactory.decodeStream(in, null, o); }
            int sample = 1;
            while (Math.max(o.outWidth, o.outHeight) / (sample * 2) >= 2400) sample *= 2;
            android.graphics.BitmapFactory.Options d = new android.graphics.BitmapFactory.Options();
            d.inSampleSize = sample;
            android.graphics.Bitmap b;
            try (java.io.InputStream in = cr().openInputStream(src)) { b = android.graphics.BitmapFactory.decodeStream(in, null, d); }
            if (b == null) throw new Exception("That isn't a photo the tablet can read");
            int rot = 0;
            try (java.io.InputStream in = cr().openInputStream(src)) {
                if (in != null) {
                    int ori = new android.media.ExifInterface(in).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1);
                    rot = ori == 6 ? 90 : ori == 3 ? 180 : ori == 8 ? 270 : 0;
                }
            } catch (Exception ignored) {}
            if (rot != 0) {
                android.graphics.Matrix m = new android.graphics.Matrix();
                m.postRotate(rot);
                android.graphics.Bitmap r = android.graphics.Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
                if (r != b) { b.recycle(); b = r; }
            }
            try (FileOutputStream fos = new FileOutputStream(out)) { b.compress(android.graphics.Bitmap.CompressFormat.JPEG, 92, fos); }
            JSONObject o2 = new JSONObject();
            o2.put("rel", rel).put("w", b.getWidth()).put("h", b.getHeight());
            b.recycle();
            act.reply(cb, true, o2.toString());
        } catch (Exception e) {
            act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage())));
        }
    }

    /** Saves text (CSV, JSON) into the app's files. */
    @JavascriptInterface public void writeText(String cb, String rel, String text) {
        bg(io, cb, () -> {
            File f = new File(files(), rel);
            if (!f.getCanonicalPath().startsWith(files().getCanonicalPath())) throw new Exception("bad path");
            f.getParentFile().mkdirs();
            try (FileOutputStream fos = new FileOutputStream(f)) { fos.write(text.getBytes(StandardCharsets.UTF_8)); }
            return rel;
        });
    }

    @JavascriptInterface public void asBuiltPdf(String cb, String json) {
        bg(io, cb, () -> "pdf/" + AsBuilt.report(files(), new JSONObject(json)).getName());
    }

    @JavascriptInterface public void elevationPdf(String cb, String json) {
        bg(io, cb, () -> "pdf/" + AsBuilt.elevations(files(), new JSONObject(json)).getName());
    }

    /** Newest file named {prefix}... in {folder} under the Drive root: {name, modified, text}, or null. */
    @JavascriptInterface public void driveReadNewest(String cb, String email, String root, String folder, String prefix) {
        bg(io, cb, () -> {
            String token = Drive.token(act, email);
            String dir = Drive.find(token, root, folder, true);
            if (dir == null) return null;
            JSONObject f = Drive.newest(token, dir, prefix);
            if (f == null) return null;
            JSONObject o = new JSONObject();
            o.put("name", f.optString("name")).put("modified", f.optString("modifiedTime")).put("text", Drive.download(token, f.getString("id")));
            return o;
        });
    }

    /** Newest "{prefix}*.json" in a tablet folder (and one level down): {name, modified, text}, or null. */
    @JavascriptInterface public void folderReadNewest(String cb, String tree, String prefix) {
        bg(io, cb, () -> {
            Uri t = Uri.parse(tree);
            Saf.Entry best = null;
            List<Saf.Entry> top = Saf.children(cr(), t, DocumentsContract.getTreeDocumentId(t));
            List<Saf.Entry> all = new java.util.ArrayList<>(top);
            for (Saf.Entry e : top) if (e.isDir()) all.addAll(Saf.children(cr(), t, e.docId));
            for (Saf.Entry e : all) {
                if (e.isDir() || e.name == null || !e.name.startsWith(prefix) || !e.name.toLowerCase().endsWith(".json")) continue;
                if (best == null || e.modified > best.modified) best = e;
            }
            if (best == null) return null;
            try (java.io.InputStream in = cr().openInputStream(best.uri)) {
                JSONObject o = new JSONObject();
                o.put("name", best.name).put("modified", best.modified).put("text", in == null ? "" : new String(LocalServer.readAll(in), StandardCharsets.UTF_8));
                return o;
            }
        });
    }

    // ---------- backup of the app's records ----------
    @JavascriptInterface public void backupState(String cb, String outTree, String json) {
        bg(io, cb, () -> {
            Saf.write(cr(), Uri.parse(outTree), new String[]{"Frame Grabber backup"}, "frame-grabber-state.json", "application/json", json.getBytes(StandardCharsets.UTF_8));
            return true;
        });
    }

    @JavascriptInterface public void readBackup(String cb, String outTree) {
        bg(io, cb, () -> {
            Uri f = findFile(Uri.parse(outTree), new String[]{"Frame Grabber backup"}, "frame-grabber-state.json");
            if (f == null) return null;
            try (java.io.InputStream in = cr().openInputStream(f)) {
                return in == null ? null : new String(LocalServer.readAll(in), StandardCharsets.UTF_8);
            }
        });
    }


    // ---------- batch 3: tags, speech, clips ----------
    @JavascriptInterface public void scanTag(String cb, String uri, double durationMs, String validJson) {
        bg(scan, cb, () -> {
            JSONArray v = new JSONArray(validJson);
            java.util.Set<String> set = new java.util.HashSet<>();
            for (int i = 0; i < v.length(); i++) set.add(v.getString(i));
            return Media.scanTag(act, Uri.parse(uri), (long) durationMs, set);
        });
    }

    @JavascriptInterface public boolean speechReady() { return Speech.ready(act); }

    @JavascriptInterface public void downloadSpeech(String cb) {
        bg(io, cb, () -> {
            Speech.download(act, pct -> act.event("speech", "{\"pct\":" + pct + "}"));
            return true;
        });
    }

    /** Words in the video's audio between startMs and endMs; also tries to read a spoken unit number. */
    @JavascriptInterface public void transcribe(String cb, String uri, double startMs, double endMs) {
        bg(scan, cb, () -> {
            JSONObject r = Speech.transcribe(act, Uri.parse(uri), (long) Math.max(0, startMs), (long) endMs);
            String u = Speech.unitFrom(r.optString("text"));
            if (u != null) r.put("unit", u);
            return r;
        });
    }

    /** Playback copy of a video; reuses one already made. Answers {rel}. */
    /** Callbacks waiting on a playback copy that's already being made, so reopening a video doesn't start a second one. */
    private static final java.util.Map<String, java.util.List<String>> proxyWaiting = new java.util.HashMap<>();

    @JavascriptInterface public void makeProxy(String cb, String uri, String id, String mode) {
        final String sid = safe(id) + "_" + safe(mode == null || mode.isEmpty() ? "1080" : mode);
        final File out = new File(files(), "proxy/" + sid + ".mp4"), work = new File(files(), "proxy/" + sid + ".part.mp4");
        final String okJson = "{\"rel\":\"proxy/" + sid + ".mp4\"}";
        act.runOnUiThread(() -> {
            if (out.isFile() && out.length() > 20000 && !proxyWaiting.containsKey(sid)) { act.reply(cb, true, okJson); return; } // smaller = an empty copy from a failed try
            // the "prepare all" queue is on this very video: hear from it instead of starting a second copy
            if (PrepService.join(sid, id, uri, mode == null || mode.isEmpty() ? "1080" : mode, (ok, payload) -> act.reply(cb, ok, payload))) return;
            java.util.List<String> w = proxyWaiting.get(sid);
            if (w != null) { w.add(cb); return; }
            w = new java.util.ArrayList<>();
            w.add(cb);
            proxyWaiting.put(sid, w);
            out.delete();
            work.delete();
            PrepService.hold(act); // keeps going with the screen off or the app in the background
            Clips.proxy(act.getApplicationContext(), Uri.parse(uri), work, mode, new Clips.Done() {
                @Override public void ok(File f) {
                    PrepService.release();
                    boolean moved = work.isFile() && work.length() > 20000 && work.renameTo(out);
                    String j = "{\"rel\":\"proxy/" + sid + ".mp4\",\"how\":" + JSONObject.quote(Soft.last) + "}";
                    for (String c : proxyWaiting.remove(sid)) act.reply(c, moved, moved ? j : "\"the copy came out empty\"");
                }
                @Override public void fail(String msg) { PrepService.release(); work.delete(); for (String c : proxyWaiting.remove(sid)) act.reply(c, false, JSONObject.quote(msg)); }
                @Override public void progress(int pct) { act.event("proxy", "{\"id\":" + JSONObject.quote(sid) + ",\"pct\":" + pct + "}"); }
            });
        });
    }

    /** True while a copy asked for from the editor is being made. */
    static boolean busy(String sid) { synchronized (proxyWaiting) { return proxyWaiting.containsKey(sid); } }

    // ---------- prepare all videos (runs in the background, screen off is fine) ----------
    @JavascriptInterface public void prepStart(String cb, String jobsJson) {
        act.runOnUiThread(() -> {
            try { PrepService.start(act, new JSONArray(jobsJson)); act.reply(cb, true, PrepService.status(act).toString()); }
            catch (Exception e) { act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage()))); }
        });
    }

    @JavascriptInterface public void prepStop(String cb) { bg(io, cb, () -> { PrepService.stop(); return PrepService.status(act); }); }

    @JavascriptInterface public void prepStatus(String cb) { bg(io, cb, () -> PrepService.status(act)); }

    /** The full tablet test (Settings), one part at a time: device, codecs, storage, drive, video. Measures only; changes no setting. */
    @JavascriptInterface public void tabletTest(String cb, String part, String argJson) {
        bg(io, cb, () -> {
            JSONObject a = new JSONObject(argJson == null || argJson.isEmpty() ? "{}" : argJson);
            if ("device".equals(part)) return Probe.device(act);
            if ("codecs".equals(part)) return Probe.codecs();
            if ("storage".equals(part)) return Probe.storage(act);
            if ("drive".equals(part)) return Probe.drive(act, a.optString("email"), a.optString("root"));
            if ("video".equals(part)) {
                PrepService.hold(act); // keeps going with the screen off
                try {
                    return Probe.video(act.getApplicationContext(), Uri.parse(a.getString("uri")), a.optLong("durMs"), a.optDouble("fps", 60),
                            t -> act.event("ttest", JSONObject.quote(t)));
                } finally { PrepService.release(); }
            }
            throw new Exception("unknown part " + part);
        });
    }

    /**
     * SHA-256 of a whole file: kind "uri" = a video in your folders, "rel" = a file the app made. {sha256, size, ms}.
     * Recorded when a video is first seen and when a frame is grabbed, so a report can show the files are unchanged.
     */
    @JavascriptInterface public void hashFile(String cb, String kind, String target) {
        bg(hasher, cb, () -> {
            long t0 = System.currentTimeMillis();
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            long size = 0;
            try (java.io.InputStream in = "rel".equals(kind) ? new FileInputStream(new File(files(), target)) : cr().openInputStream(Uri.parse(target))) {
                if (in == null) throw new Exception("can't open the file");
                byte[] b = new byte[1 << 20];
                int n;
                while ((n = in.read(b)) > 0) { md.update(b, 0, n); size += n; }
            }
            StringBuilder hex = new StringBuilder();
            for (byte x : md.digest()) hex.append(String.format(java.util.Locale.US, "%02x", x));
            return new JSONObject().put("sha256", hex.toString()).put("size", size).put("ms", System.currentTimeMillis() - t0);
        });
    }

    /** Forgets what the speed tests found, so the next copy of each kind of video tests again. */
    @JavascriptInterface public void tuneReset(String cb) { bg(io, cb, () -> { Soft.forget(act); return PrepService.status(act); }); }

    /** Opens this app's notification settings, so progress can show in the notification bar. */
    @JavascriptInterface public void notifSettings() {
        act.runOnUiThread(() -> {
            try { act.startActivity(new android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, act.getPackageName())); }
            catch (Exception ignored) {}
        });
    }

    /** Deletes every playback copy (the originals are never touched). Returns the bytes freed. */
    /** Deletes the playback copies of these videos (ids as a JSON array). Returns the bytes freed. A copy being written is left alone. */
    @JavascriptInterface public void delProxies(String cb, String idsJson) {
        bg(io, cb, () -> {
            long freed = 0;
            org.json.JSONArray ids = new org.json.JSONArray(idsJson);
            File[] fs = new File(files(), "proxy").listFiles();
            if (fs != null) for (int i = 0; i < ids.length(); i++) {
                String pre = safe(ids.getString(i)) + "_";
                for (File f : fs) {
                    if (!f.getName().startsWith(pre) || f.getName().contains(".part.")) continue;
                    long n = f.length(); if (f.delete()) freed += n;
                }
            }
            return freed;
        });
    }

    @JavascriptInterface public void clearProxies(String cb) {
        bg(io, cb, () -> {
            long freed = 0;
            File[] fs = new File(files(), "proxy").listFiles();
            if (fs != null) for (File f : fs) { long n = f.length(); if (f.delete()) freed += n; }
            return freed;
        });
    }

    /** Cuts a clip with its markups burned in; the file lands in the app's clips folder. */
    @JavascriptInterface public void exportClip(String cb, String json) {
        act.runOnUiThread(() -> {
            try {
                JSONObject job = new JSONObject(json);
                String id = safe(job.optString("id", "clip"));
                File out = new File(files(), "clips/" + id + ".mp4");
                Clips.export(act, job, out, new Clips.Done() {
                    @Override public void ok(File f) {
                        try { act.reply(cb, true, new JSONObject().put("rel", "clips/" + f.getName()).put("size", f.length()).toString()); }
                        catch (Exception e) { act.reply(cb, false, JSONObject.quote("done but unreadable")); }
                    }
                    @Override public void fail(String msg) {
                        // the original can't be decoded here (iPhone Dolby Vision): cut from the playback copy instead
                        String px = job.optString("proxy", "");
                        File pf = px.isEmpty() || px.contains("..") ? null : new File(files(), px);
                        if (pf != null && pf.isFile() && !job.optBoolean("fromCopy")) {
                            try {
                                job.put("uri", Uri.fromFile(pf).toString()).put("fromCopy", true);
                                Clips.export(act, job, out, this);
                                return;
                            } catch (Exception ignored) {}
                        }
                        act.reply(cb, false, JSONObject.quote(msg));
                    }
                    @Override public void progress(int pct) { act.event("clip", "{\"id\":" + JSONObject.quote(id) + ",\"pct\":" + pct + "}"); }
                });
            } catch (Exception e) {
                act.reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage())));
            }
        });
    }

    static String safe(String s) { return s == null ? "x" : s.replaceAll("[^A-Za-z0-9_.-]", "_"); }

    /** Version name without needing generated BuildConfig. */
    static final class BuildConfigHolder {
        static String versionName(MainActivity a) {
            try { return a.getPackageManager().getPackageInfo(a.getPackageName(), 0).versionName; }
            catch (Exception e) { return "?"; }
        }
        static long versionCode(MainActivity a) {
            try { return a.getPackageManager().getPackageInfo(a.getPackageName(), 0).getLongVersionCode(); }
            catch (Exception e) { return 0; }
        }
    }

    void shutdown() {
        saver.shutdown(); // lets a queued save finish
        io.shutdownNow();
        scan.shutdownNow();
        lister.shutdownNow();
        hasher.shutdownNow();
    }

    static void copy(java.io.InputStream in, OutputStream out) throws java.io.IOException {
        byte[] b = new byte[256 * 1024];
        int n;
        while ((n = in.read(b)) > 0) out.write(b, 0, n);
    }
}
