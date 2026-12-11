package com.strickland.framegrabber;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PersistableBundle;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * Cloud copies (12/11). GitHub makes the playback copies of the videos that are in Drive (.github/workflows/copies.yml) and puts them
 * in "App sync/Frame Grabber copies"; the tablet downloads them instead of converting. This class has the two tablet ends:
 * - connect: a one-time Google sign-in in the browser (Desktop OAuth client, loopback redirect to this app's own LocalServer, PKCE)
 *   that produces the key GitHub needs; the key goes to the clipboard to be pasted as the FG_DRIVE secret, and is never saved.
 * - list / fetch: the finished copies in Drive and a straight download of one into proxy/.
 */
final class Cloud {
    static final class Pending {
        final MainActivity act; final String cb, clientId, secret, verifier, state, redirect;
        Pending(MainActivity act, String cb, String clientId, String secret, String verifier, String state, String redirect) {
            this.act = act; this.cb = cb; this.clientId = clientId; this.secret = secret; this.verifier = verifier; this.state = state; this.redirect = redirect;
        }
    }
    static volatile Pending pending;
    static volatile String lastKey; // only for "Copy the key again" in this session

    private static String rand(int bytes) {
        byte[] b = new byte[bytes];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    /** Opens Google's sign-in page in the browser; the answer comes back to /oauth on the local server. */
    static void connect(MainActivity act, String cb, String clientId, String secret, int port) throws Exception {
        String verifier = rand(48), state = rand(16), redirect = "http://127.0.0.1:" + port + "/oauth";
        String challenge = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)),
                Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
        pending = new Pending(act, cb, clientId.trim(), secret.trim(), verifier, state, redirect);
        String url = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&access_type=offline&prompt=consent"
                + "&client_id=" + enc(clientId.trim()) + "&redirect_uri=" + enc(redirect) + "&scope=" + enc(Drive.SCOPE)
                + "&code_challenge=" + challenge + "&code_challenge_method=S256&state=" + state;
        act.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private static String enc(String s) throws Exception { return URLEncoder.encode(s, "UTF-8"); }

    /** The browser came back to http://127.0.0.1:PORT/oauth: trade the code for the key. Returns the page shown in the browser. */
    static String onRedirect(java.util.Map<String, String> q) {
        final Pending p = pending;
        if (p == null || !p.state.equals(q.get("state"))) return page("This sign-in link is old. Go back to Frame Grabber and tap Connect again.");
        pending = null;
        if (q.get("error") != null) { p.act.reply(p.cb, false, JSONObject.quote("Google said: " + q.get("error"))); return page("Not connected (" + q.get("error") + "). Go back to Frame Grabber."); }
        try {
            String body = "grant_type=authorization_code&code=" + enc(q.get("code")) + "&client_id=" + enc(p.clientId) + "&client_secret=" + enc(p.secret)
                    + "&redirect_uri=" + enc(p.redirect) + "&code_verifier=" + enc(p.verifier);
            HttpURLConnection c = (HttpURLConnection) new URL("https://oauth2.googleapis.com/token").openConnection();
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setConnectTimeout(20000); c.setReadTimeout(30000);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            int code = c.getResponseCode();
            String txt = read(code >= 400 ? c.getErrorStream() : c.getInputStream());
            JSONObject r = new JSONObject(txt);
            String refresh = r.optString("refresh_token", "");
            if (code >= 400 || refresh.isEmpty()) throw new Exception(r.optString("error_description", r.optString("error", "no key came back (code " + code + ")")));
            String key = Base64.encodeToString(new JSONObject().put("c", p.clientId).put("s", p.secret).put("r", refresh).toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            lastKey = key;
            p.act.runOnUiThread(() -> { copy(p.act, key); p.act.reply(p.cb, true, "true"); });
            return page("Connected. The key is copied: go back to Frame Grabber for the last step.");
        } catch (Exception e) {
            p.act.reply(p.cb, false, JSONObject.quote(String.valueOf(e.getMessage())));
            return page("Not connected: " + e.getMessage() + ". Go back to Frame Grabber.");
        }
    }

    /** Puts the key on the clipboard, marked sensitive so Android doesn't show it in the copy preview. */
    static void copy(Context ctx, String key) {
        ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = ClipData.newPlainText("FG_DRIVE", key);
        PersistableBundle extras = new PersistableBundle();
        extras.putBoolean(android.os.Build.VERSION.SDK_INT >= 33 ? ClipDescription.EXTRA_IS_SENSITIVE : "android.content.extra.IS_SENSITIVE", true);
        clip.getDescription().setExtras(extras);
        cm.setPrimaryClip(clip);
    }

    private static String page(String msg) {
        return "<!doctype html><meta name=viewport content='width=device-width'><title>Frame Grabber</title>"
                + "<body style='font:18px sans-serif;padding:24px'><h2>Frame Grabber</h2><p>" + msg.replace("<", "&lt;") + "</p></body>";
    }

    private static String read(InputStream in) throws Exception {
        if (in == null) return "{}";
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        in.close();
        return b.toString("UTF-8");
    }

    static final String COPIES = "Frame Grabber copies";

    /** {files:[{id, name, size}], status: text of "Frame Grabber cloud status.json" or missing}. */
    static JSONObject list(Context ctx, String email, String root) throws Exception {
        String token = Drive.token(ctx, email);
        JSONObject o = new JSONObject().put("files", new JSONArray());
        String sync = Drive.find(token, root, "App sync", true);
        if (sync == null) return o;
        String dir = Drive.find(token, sync, COPIES, true);
        if (dir != null) o.put("files", Drive.listAll(token, dir));
        JSONObject st = Drive.newest(token, sync, "Frame Grabber cloud status");
        if (st != null) o.put("status", Drive.download(token, st.getString("id")));
        return o;
    }

    /** Downloads one cloud copy to files/{rel} (through a .part file, so a half download is never taken for a copy). */
    static String fetch(MainActivity act, File files, String email, String id, String rel) throws Exception {
        if (rel.contains("..")) throw new Exception("bad path");
        String token = Drive.token(act, email);
        File out = new File(files, rel), part = new File(files, rel + ".part");
        out.getParentFile().mkdirs();
        final long[] last = {0};
        Drive.downloadTo(token, id, part, (got, total) -> {
            long now = System.currentTimeMillis();
            if (now - last[0] < 700) return;
            last[0] = now;
            act.event("cloud", "{\"rel\":" + JSONObject.quote(rel) + ",\"pct\":" + (total > 0 ? got * 100 / total : 0) + "}");
        });
        if (out.exists()) out.delete();
        if (!part.renameTo(out)) throw new Exception("could not save the copy");
        return rel;
    }
}
