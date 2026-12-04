package com.strickland.framegrabber;

import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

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
    @JavascriptInterface public String loadState() {
        File f = new File(files(), "state.json");
        if (!f.isFile()) return "";
        try (FileInputStream in = new FileInputStream(f)) {
            return new String(LocalServer.readAll(in), StandardCharsets.UTF_8);
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface public void saveState(String json) {
        io.execute(() -> {
            synchronized (this) {
                try {
                    File tmp = new File(files(), "state.json.tmp");
                    try (FileOutputStream fos = new FileOutputStream(tmp)) { fos.write(json.getBytes(StandardCharsets.UTF_8)); }
                    File dst = new File(files(), "state.json");
                    File bak = new File(files(), "state.prev.json");
                    if (dst.isFile()) { bak.delete(); dst.renameTo(bak); }
                    tmp.renameTo(dst);
                } catch (Exception ignored) {}
            }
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

    @JavascriptInterface public void folderName(String cb, String tree) {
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
        bg(scan, cb, () -> Saf.videos(cr(), Uri.parse(tree), 6));
    }

    @JavascriptInterface public void listDir(String cb, String tree, String docId) {
        bg(io, cb, () -> Saf.listDir(cr(), Uri.parse(tree), docId));
    }

    // ---------- video ----------
    @JavascriptInterface public void probe(String cb, String uri) {
        bg(scan, cb, () -> Media.probe(act, Uri.parse(uri)));
    }

    @JavascriptInterface public void grab(String cb, String uri, double timeMs, String shotId) {
        bg(io, cb, () -> {
            File out = new File(files(), "frames/" + safe(shotId) + ".jpg");
            JSONObject o = Media.grab(act, Uri.parse(uri), (long) timeMs, out);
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

    static String safe(String s) { return s == null ? "x" : s.replaceAll("[^A-Za-z0-9_.-]", "_"); }

    /** Version name without needing generated BuildConfig. */
    static final class BuildConfigHolder {
        static String versionName(MainActivity a) {
            try { return a.getPackageManager().getPackageInfo(a.getPackageName(), 0).versionName; }
            catch (Exception e) { return "?"; }
        }
    }

    void shutdown() {
        io.shutdownNow();
        scan.shutdownNow();
    }

    static void copy(java.io.InputStream in, OutputStream out) throws java.io.IOException {
        byte[] b = new byte[256 * 1024];
        int n;
        while ((n = in.read(b)) > 0) out.write(b, 0, n);
    }
}
