package com.strickland.framegrabber;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Files waiting to go to Drive, kept on disk so nothing is lost offline or on restart.
 * Item: {id, name, mime, rel (app file) | uri (content), size, folders[], root, account, big, status, error, tries}
 */
public final class UploadQueue {
    private UploadQueue() {}

    private static final Object LOCK = new Object();
    static volatile String lastStatus = "{}";
    static volatile boolean needsSignIn = false;

    static File file(Context c) { return new File(c.getFilesDir(), "uploads.json"); }

    static JSONArray load(Context c) {
        synchronized (LOCK) {
            File f = file(c);
            if (!f.isFile()) return new JSONArray();
            try (FileInputStream in = new FileInputStream(f)) {
                return new JSONArray(new String(LocalServer.readAll(in), StandardCharsets.UTF_8));
            } catch (Exception e) { return new JSONArray(); }
        }
    }

    static void store(Context c, JSONArray a) {
        synchronized (LOCK) {
            try {
                File tmp = new File(c.getFilesDir(), "uploads.json.tmp");
                try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(a.toString().getBytes(StandardCharsets.UTF_8)); }
                tmp.renameTo(file(c));
            } catch (Exception ignored) {}
        }
    }

    static void add(Context c, JSONObject item) throws Exception {
        synchronized (LOCK) {
            JSONArray a = load(c);
            // one entry per destination file: a newer version replaces a waiting one
            JSONArray out = new JSONArray();
            String key = item.optString("root") + "|" + item.optJSONArray("folders") + "|" + item.optString("name");
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                String k = o.optString("root") + "|" + o.optJSONArray("folders") + "|" + o.optString("name");
                if (!(k.equals(key) && !"done".equals(o.optString("status")))) out.put(o);
            }
            item.put("status", "waiting");
            item.put("tries", 0);
            item.put("added", System.currentTimeMillis());
            out.put(item);
            store(c, out);
        }
        kick(c);
    }

    static void kick(Context c) {
        Intent i = new Intent(c, UploadService.class);
        try { c.startForegroundService(i); } catch (Exception ignored) {}
    }

    static boolean online(Context c, boolean needWifi) {
        ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
        if (nc == null || !nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false;
        if (!needWifi) return true;
        return nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || nc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                || nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }

    static InputStream openItem(Context c, JSONObject it) throws java.io.IOException {
        if (it.has("rel")) return new FileInputStream(new File(c.getFilesDir(), it.optString("rel")));
        InputStream in = c.getContentResolver().openInputStream(Uri.parse(it.optString("uri")));
        if (in == null) throw new java.io.IOException("Can't open " + it.optString("name"));
        return in;
    }

    static JSONObject summary(Context c) {
        JSONObject s = new JSONObject();
        try {
            JSONArray a = load(c);
            int waiting = 0, failed = 0, done = 0, wifi = 0;
            for (int i = 0; i < a.length(); i++) {
                String st = a.getJSONObject(i).optString("status");
                if ("done".equals(st)) done++;
                else if ("failed".equals(st)) failed++;
                else if ("wifi".equals(st)) wifi++;
                else waiting++;
            }
            s.put("waiting", waiting);
            s.put("failed", failed);
            s.put("wifi", wifi);
            s.put("done", done);
            s.put("needsSignIn", needsSignIn);
            s.put("now", lastStatus);
        } catch (Exception ignored) {}
        return s;
    }

    static void retryFailed(Context c) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            try {
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.getJSONObject(i);
                    if (!"done".equals(o.optString("status"))) { o.put("status", "waiting"); o.put("tries", 0); }
                }
            } catch (Exception ignored) {}
            store(c, a);
        }
        needsSignIn = false;
        kick(c);
    }

    static void clearDone(Context c) {
        synchronized (LOCK) {
            JSONArray a = load(c), out = new JSONArray();
            try {
                long cutoff = System.currentTimeMillis() - 7L * 24 * 3600 * 1000;
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.getJSONObject(i);
                    if (!"done".equals(o.optString("status")) || o.optLong("doneAt") > cutoff) out.put(o);
                }
            } catch (Exception ignored) {}
            store(c, out);
        }
    }

    /** Runs one pass over the queue. Returns true if anything is still waiting. */
    static boolean pass(Context c, UploadService.Notifier n) {
        JSONArray a = load(c);
        boolean wifiOnly = c.getSharedPreferences("fg", 0).getBoolean("wifiOnly", true);
        boolean left = false;
        for (int i = 0; i < a.length(); i++) {
            JSONObject it;
            try { it = a.getJSONObject(i); } catch (Exception e) { continue; }
            String st = it.optString("status");
            if ("done".equals(st) || "failed".equals(st)) continue;
            boolean big = it.optLong("size") > 25L * 1024 * 1024;
            if (!online(c, wifiOnly && big)) {
                try { it.put("status", big && online(c, false) ? "wifi" : "waiting"); } catch (Exception ignored) {}
                merge(c, it);
                left = true;
                continue;
            }
            try {
                String token = Drive.token(c, it.optString("account"));
                JSONArray fa = it.optJSONArray("folders");
                String[] folders = new String[fa == null ? 0 : fa.length()];
                for (int k = 0; k < folders.length; k++) folders[k] = fa.getString(k);
                String parent = Drive.folderPath(token, it.optString("root"), folders);
                final String name = it.optString("name");
                lastStatus = "Uploading " + name;
                n.show("Uploading " + name, 0);
                final JSONObject item = it;
                Drive.upload(token, parent, name, it.optString("mime"), it.optLong("size"),
                        () -> openItem(c, item), (sent, total) -> n.show("Uploading " + name, (int) (sent * 100 / Math.max(1, total))));
                it.put("status", "done");
                it.put("doneAt", System.currentTimeMillis());
                it.remove("error");
            } catch (Drive.NeedsUser nu) {
                needsSignIn = true;
                left = true;
                break;
            } catch (Exception e) {
                try {
                    int tries = it.optInt("tries") + 1;
                    it.put("tries", tries);
                    it.put("error", String.valueOf(e.getMessage()));
                    boolean perm = e instanceof Drive.HttpError && (((Drive.HttpError) e).code == 404 || ((Drive.HttpError) e).code == 403 || ((Drive.HttpError) e).code == 400);
                    it.put("status", tries >= 5 || perm ? "failed" : "waiting");
                    if (!perm && tries < 5) left = true;
                } catch (Exception ignored) {}
            }
            // keep progress on disk after every file, merging with anything added meanwhile
            merge(c, it);
        }
        lastStatus = "";
        return left;
    }

    private static void merge(Context c, JSONObject it) {
        synchronized (LOCK) {
            JSONArray a = load(c);
            try {
                for (int i = 0; i < a.length(); i++) {
                    if (a.getJSONObject(i).optString("id").equals(it.optString("id"))) { a.put(i, it); store(c, a); return; }
                }
            } catch (Exception ignored) {}
        }
    }
}
