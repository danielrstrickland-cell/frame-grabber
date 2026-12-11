package com.strickland.framegrabber;

import android.accounts.Account;
import android.app.PendingIntent;
import android.content.Context;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.TimeUnit;

/** Google Drive over plain REST, with tokens from Google Play services (no client secret in the app). */
public final class Drive {
    private Drive() {}

    static final String SCOPE = "https://www.googleapis.com/auth/drive";
    static final String FOLDER = "application/vnd.google-apps.folder";

    /** Thrown when Google needs the person to pick an account or say yes; carries the screen to show. */
    static final class NeedsUser extends Exception {
        final PendingIntent intent;
        NeedsUser(PendingIntent i) { super("Google sign-in needed"); intent = i; }
    }

    static AuthorizationRequest request(String email) {
        AuthorizationRequest.Builder b = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(SCOPE)));
        if (email != null && !email.isEmpty()) b.setAccount(new Account(email, "com.google"));
        return b.build();
    }

    /** Blocking: an access token for this account, or NeedsUser if a screen must be shown first. Call off the UI thread. */
    static String token(Context ctx, String email) throws Exception {
        AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(ctx).authorize(request(email)), 60, TimeUnit.SECONDS);
        if (r.hasResolution()) throw new NeedsUser(r.getPendingIntent());
        String t = r.getAccessToken();
        if (t == null) throw new Exception("Google did not give a token");
        return t;
    }

    // ---------- REST ----------
    static final class HttpError extends IOException {
        final int code;
        HttpError(int code, String body) { super(plain(code, body)); this.code = code; }
        /** Google answers with a page of JSON; say what it means in a line. */
        static String plain(int code, String body) {
            String msg = "", reason = "";
            try {
                org.json.JSONObject e = new org.json.JSONObject(body).getJSONObject("error");
                msg = e.optString("message");
                org.json.JSONArray errs = e.optJSONArray("errors");
                if (errs != null && errs.length() > 0) reason = errs.getJSONObject(0).optString("reason");
            } catch (Exception ignored) { msg = body == null ? "" : body.length() > 200 ? body.substring(0, 200) : body; }
            if ("accessNotConfigured".equals(reason) || msg.contains("has not been used in project"))
                return "Google Drive isn't switched on for this app's Google Cloud project yet. Open the Drive API page for the project, tap Enable, wait a few minutes and try again.";
            if (code == 401) return "Google sign-in ran out. Sign in to Google again in Settings.";
            if ("storageQuotaExceeded".equals(reason)) return "This Google Drive is full.";
            if (code == 404) return "Drive could not find that file or folder (it may have been moved or deleted).";
            if (code == 403 && ("userRateLimitExceeded".equals(reason) || "rateLimitExceeded".equals(reason))) return "Drive is asking the app to slow down. It will try again shortly.";
            if (msg.length() > 220) msg = msg.substring(0, 220) + "…";
            return "Drive error " + code + (msg.isEmpty() ? "" : ": " + msg);
        }
    }

    private static HttpURLConnection open(String method, String url, String token) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        if ("PATCH".equals(method)) {
            c.setRequestMethod("POST");
            c.setRequestProperty("X-HTTP-Method-Override", "PATCH");
        } else c.setRequestMethod(method);
        c.setRequestProperty("Authorization", "Bearer " + token);
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        return c;
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        in.close();
        return b.toString("UTF-8");
    }

    private static JSONObject json(HttpURLConnection c) throws IOException {
        int code = c.getResponseCode();
        if (code >= 400) throw new HttpError(code, read(c.getErrorStream()));
        try { String s = read(c.getInputStream()); return s.isEmpty() ? new JSONObject() : new JSONObject(s); }
        catch (org.json.JSONException e) { throw new IOException(e.getMessage()); }
    }

    private static JSONObject send(String method, String url, String token, JSONObject body) throws IOException {
        HttpURLConnection c = open(method, url, token);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            try (OutputStream os = c.getOutputStream()) { os.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
        }
        return json(c);
    }

    static String q(String s) { return s.replace("\\", "\\\\").replace("'", "\\'"); }

    static String email(String token) throws Exception {
        JSONObject o = send("GET", "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)", token, null);
        return o.getJSONObject("user").optString("emailAddress");
    }

    static JSONArray folders(String token, String parent) throws Exception {
        if (parent == null || parent.isEmpty()) parent = "root";
        String query = "'" + q(parent) + "' in parents and mimeType='" + FOLDER + "' and trashed=false";
        String url = "https://www.googleapis.com/drive/v3/files?pageSize=200&orderBy=name&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)&q="
                + URLEncoder.encode(query, "UTF-8");
        return send("GET", url, token, null).optJSONArray("files");
    }

    static String find(String token, String parent, String name, boolean folder) throws Exception {
        String query = "'" + q(parent) + "' in parents and name='" + q(name) + "' and trashed=false"
                + (folder ? " and mimeType='" + FOLDER + "'" : " and mimeType!='" + FOLDER + "'");
        String url = "https://www.googleapis.com/drive/v3/files?pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)&q="
                + URLEncoder.encode(query, "UTF-8");
        JSONArray f = send("GET", url, token, null).optJSONArray("files");
        return f != null && f.length() > 0 ? f.getJSONObject(0).getString("id") : null;
    }

    /** Folder path under root (made where missing); returns the last folder's id. */
    static String folderPath(String token, String root, String[] names) throws Exception {
        String id = root;
        for (String n : names) {
            if (n == null || n.isEmpty()) continue;
            String f = find(token, id, n, true);
            if (f == null) {
                JSONObject meta = new JSONObject();
                meta.put("name", n);
                meta.put("mimeType", FOLDER);
                meta.put("parents", new JSONArray().put(id));
                f = send("POST", "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id", token, meta).getString("id");
            }
            id = f;
        }
        return id;
    }

    /** Newest file in {parent} whose name starts with {prefix}: {id, name, modifiedTime}, or null. */
    static JSONObject newest(String token, String parent, String prefix) throws Exception {
        String query = "'" + q(parent) + "' in parents and name contains '" + q(prefix) + "' and trashed=false and mimeType!='" + FOLDER + "'";
        String url = "https://www.googleapis.com/drive/v3/files?pageSize=20&orderBy=modifiedTime%20desc&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,modifiedTime)&q="
                + URLEncoder.encode(query, "UTF-8");
        JSONArray f = send("GET", url, token, null).optJSONArray("files");
        if (f == null) return null;
        for (int i = 0; i < f.length(); i++) if (f.getJSONObject(i).optString("name").startsWith(prefix)) return f.getJSONObject(i);
        return null;
    }

    /** Files in {parent} whose name starts with {prefix}, oldest first: [{id, name, modifiedTime}]. */
    static JSONArray list(String token, String parent, String prefix) throws Exception {
        String query = "'" + q(parent) + "' in parents and name contains '" + q(prefix) + "' and trashed=false and mimeType!='" + FOLDER + "'";
        String url = "https://www.googleapis.com/drive/v3/files?pageSize=100&orderBy=modifiedTime&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,modifiedTime)&q="
                + URLEncoder.encode(query, "UTF-8");
        JSONArray f = send("GET", url, token, null).optJSONArray("files");
        JSONArray out = new JSONArray();
        for (int i = 0; f != null && i < f.length(); i++) if (f.getJSONObject(i).optString("name").startsWith(prefix)) out.put(f.getJSONObject(i));
        return out;
    }

    static void trash(String token, String id) throws Exception {
        JSONObject body = new JSONObject().put("trashed", true);
        send("PATCH", "https://www.googleapis.com/drive/v3/files/" + id + "?supportsAllDrives=true", token, body);
    }

    /** A file's content as text. */
    static String download(String token, String id) throws Exception {
        HttpURLConnection c = open("GET", "https://www.googleapis.com/drive/v3/files/" + id + "?alt=media&supportsAllDrives=true", token);
        int code = c.getResponseCode();
        if (code >= 400) throw new HttpError(code, read(c.getErrorStream()));
        return read(c.getInputStream());
    }

    /** Every file in {parent} (not folders), with sizes: [{id, name, size}]. */
    static JSONArray listAll(String token, String parent) throws Exception {
        JSONArray out = new JSONArray();
        String page = null;
        do {
            String query = "'" + q(parent) + "' in parents and trashed=false and mimeType!='" + FOLDER + "'";
            String url = "https://www.googleapis.com/drive/v3/files?pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=nextPageToken,files(id,name,size)&q="
                    + URLEncoder.encode(query, "UTF-8") + (page != null ? "&pageToken=" + URLEncoder.encode(page, "UTF-8") : "");
            JSONObject r = send("GET", url, token, null);
            JSONArray f = r.optJSONArray("files");
            for (int i = 0; f != null && i < f.length(); i++) out.put(f.getJSONObject(i));
            page = r.optString("nextPageToken", null);
        } while (page != null && !page.isEmpty());
        return out;
    }

    /** A file's content straight to disk. */
    static void downloadTo(String token, String id, java.io.File out, Progress p) throws Exception {
        HttpURLConnection c = open("GET", "https://www.googleapis.com/drive/v3/files/" + id + "?alt=media&supportsAllDrives=true", token);
        c.setReadTimeout(120000);
        int code = c.getResponseCode();
        if (code >= 400) throw new HttpError(code, read(c.getErrorStream()));
        long total = c.getContentLengthLong(), got = 0;
        try (InputStream in = c.getInputStream(); java.io.OutputStream o = new java.io.FileOutputStream(out)) {
            byte[] buf = new byte[1 << 20]; int n;
            while ((n = in.read(buf)) > 0) { o.write(buf, 0, n); got += n; if (p != null) p.on(got, total); }
        }
        if (total > 0 && got != total) throw new Exception("download stopped at " + got + " of " + total + " bytes");
    }

    interface Progress { void on(long sent, long total); }
    interface Source { InputStream open() throws IOException; }

    /** Resumable upload; replaces a file of the same name in that folder. Returns the file id. */
    static String upload(String token, String parent, String name, String mime, long length, Source src, Progress p) throws Exception {
        String existing = find(token, parent, name, false);
        JSONObject meta = new JSONObject();
        meta.put("name", name);
        String url;
        String method;
        if (existing == null) {
            meta.put("parents", new JSONArray().put(parent));
            url = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id";
            method = "POST";
        } else {
            url = "https://www.googleapis.com/upload/drive/v3/files/" + existing + "?uploadType=resumable&supportsAllDrives=true&fields=id";
            method = "PATCH";
        }
        HttpURLConnection c = open(method, url, token);
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
        c.setRequestProperty("X-Upload-Content-Type", mime);
        c.setRequestProperty("X-Upload-Content-Length", String.valueOf(length));
        try (OutputStream os = c.getOutputStream()) { os.write(meta.toString().getBytes(StandardCharsets.UTF_8)); }
        int code = c.getResponseCode();
        if (code >= 400) throw new HttpError(code, read(c.getErrorStream()));
        String session = c.getHeaderField("Location");
        if (session == null) throw new IOException("No upload session");

        final int CHUNK = 8 * 1024 * 1024;
        byte[] buf = new byte[CHUNK];
        long sent = 0;
        try (InputStream in = src.open()) {
            while (sent < length) {
                int filled = 0;
                while (filled < CHUNK && sent + filled < length) {
                    int n = in.read(buf, filled, (int) Math.min(CHUNK - filled, length - sent - filled));
                    if (n < 0) break;
                    filled += n;
                }
                if (filled == 0) throw new IOException("File ended early");
                HttpURLConnection pc = (HttpURLConnection) new URL(session).openConnection();
                pc.setRequestMethod("PUT");
                pc.setDoOutput(true);
                pc.setConnectTimeout(20000);
                pc.setReadTimeout(120000);
                pc.setFixedLengthStreamingMode(filled);
                pc.setRequestProperty("Content-Range", "bytes " + sent + "-" + (sent + filled - 1) + "/" + length);
                try (OutputStream os = pc.getOutputStream()) { os.write(buf, 0, filled); }
                int rc = pc.getResponseCode();
                if (rc == 308) {
                    String range = pc.getHeaderField("Range");
                    long got = sent + filled;
                    if (range != null && range.contains("-")) got = Long.parseLong(range.substring(range.indexOf('-') + 1)) + 1;
                    if (got < sent + filled) throw new IOException("Upload fell behind; will retry");
                    sent = got;
                } else if (rc == 200 || rc == 201) {
                    sent = length;
                    if (p != null) p.on(sent, length);
                    return json(pc).optString("id");
                } else {
                    throw new HttpError(rc, read(pc.getErrorStream()));
                }
                if (p != null) p.on(sent, length);
            }
        }
        throw new IOException("Upload did not finish");
    }
}
