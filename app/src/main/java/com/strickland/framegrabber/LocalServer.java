package com.strickland.framegrabber;

import android.content.ContentResolver;
import android.content.Context;
import android.os.ParcelFileDescriptor;
import android.net.Uri;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A tiny HTTP server on 127.0.0.1 so the web UI, the videos (with seeking) and the app's
 * own files all come from one origin: no mixed content, no tainted canvases.
 *   /app/...            the UI from assets/web
 *   /media?k=..&u=..    a content:// video, with Range support
 *   /file?k=..&p=..     a file inside the app's private files folder
 */
public class LocalServer extends Thread {
    private static final String TAG = "FG.Server";
    private final Context ctx;
    private final ServerSocket server;
    // one thread per connection: the video player keeps some open while it buffers, and a fixed pool ran dry
    private final ExecutorService pool = Executors.newCachedThreadPool();
    public final String token;

    public LocalServer(Context ctx, String token) throws IOException {
        this.ctx = ctx.getApplicationContext();
        this.token = token;
        this.server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        setDaemon(true);
    }

    public int port() { return server.getLocalPort(); }

    @Override public void run() {
        while (!server.isClosed()) {
            try {
                final Socket s = server.accept();
                pool.execute(() -> handle(s));
            } catch (IOException e) {
                if (!server.isClosed()) Log.w(TAG, "accept", e);
            }
        }
    }

    public void shutdown() {
        try { server.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(30000);
            InputStream in = sock.getInputStream();
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.ISO_8859_1));
            String line = r.readLine();
            if (line == null) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String target = parts[1];
            Map<String, String> headers = new HashMap<>();
            String h;
            while ((h = r.readLine()) != null && !h.isEmpty()) {
                int c = h.indexOf(':');
                if (c > 0) headers.put(h.substring(0, c).trim().toLowerCase(), h.substring(c + 1).trim());
            }
            String path = target;
            Map<String, String> q = new HashMap<>();
            int qi = target.indexOf('?');
            if (qi >= 0) {
                path = target.substring(0, qi);
                for (String kv : target.substring(qi + 1).split("&")) {
                    int e = kv.indexOf('=');
                    if (e > 0) q.put(URLDecoder.decode(kv.substring(0, e), "UTF-8"), URLDecoder.decode(kv.substring(e + 1), "UTF-8"));
                }
            }
            OutputStream out = sock.getOutputStream();
            boolean head = "HEAD".equals(method);
            if (path.startsWith("/app/")) {
                serveAsset(out, path.substring(5), head);
            } else if (path.equals("/media") && token.equals(q.get("k"))) {
                serveMedia(out, q.get("u"), headers.get("range"), head);
            } else if (path.equals("/file") && token.equals(q.get("k"))) {
                serveFile(out, q.get("p"), headers.get("range"), head);
            } else if (path.equals("/oauth")) {
                // the browser coming back from the one-time Google sign-in for cloud copies (checked by its state value in Cloud)
                byte[] body = Cloud.onRedirect(q).getBytes(StandardCharsets.UTF_8);
                out.write(("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
                out.write(body);
                out.flush();
            } else {
                status(out, 404, "Not Found");
            }
        } catch (Exception e) {
            // client went away while streaming: normal when scrubbing
        }
    }

    private static String mimeFor(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html")) return "text/html; charset=utf-8";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (n.endsWith(".css")) return "text/css; charset=utf-8";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".mp4") || n.endsWith(".m4v")) return "video/mp4";
        if (n.endsWith(".mov")) return "video/quicktime";
        return "application/octet-stream";
    }

    private void serveAsset(OutputStream out, String rel, boolean head) throws IOException {
        if (rel.isEmpty() || rel.contains("..")) { status(out, 404, "Not Found"); return; }
        try (InputStream is = ctx.getAssets().open("web/" + rel)) {
            byte[] data = readAll(is);
            String hdr = "HTTP/1.1 200 OK\r\nContent-Type: " + mimeFor(rel) + "\r\nContent-Length: " + data.length
                    + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            if (!head) out.write(data);
            out.flush();
        } catch (IOException e) {
            status(out, 404, "Not Found");
        }
    }

    private void serveMedia(OutputStream out, String uriStr, String range, boolean head) throws IOException {
        if (uriStr == null) { status(out, 400, "Bad Request"); return; }
        Uri uri = Uri.parse(uriStr);
        ContentResolver cr = ctx.getContentResolver();
        ParcelFileDescriptor pfd;
        try { pfd = cr.openFileDescriptor(uri, "r"); } catch (Exception e) { pfd = null; }
        if (pfd == null) { status(out, 404, "Not Found"); return; }
        // A plain channel on the raw descriptor with positional reads: the stream from an
        // AssetFileDescriptor keeps its own position on newer Android and ignored seeks, so every
        // range came back from the start of the file and the player stalled on a grey frame.
        try (ParcelFileDescriptor fd = pfd; FileInputStream fis = new FileInputStream(fd.getFileDescriptor()); FileChannel ch = fis.getChannel()) {
            long len = fd.getStatSize();
            if (len <= 0) len = ch.size();
            String type = cr.getType(uri);
            if (type == null) type = mimeFor(uri.getLastPathSegment() == null ? "" : uri.getLastPathSegment());
            // the web player is happier with .mov from phones when it's called mp4 (same container family)
            if ("video/quicktime".equals(type)) type = "video/mp4";
            streamRange(out, ch, len, type, range, head);
        }
    }

    private void serveFile(OutputStream out, String rel, String range, boolean head) throws IOException {
        if (rel == null || rel.contains("..")) { status(out, 400, "Bad Request"); return; }
        File base = ctx.getFilesDir();
        File f = new File(base, rel);
        if (!f.getCanonicalPath().startsWith(base.getCanonicalPath()) || !f.isFile()) { status(out, 404, "Not Found"); return; }
        try (FileInputStream fis = new FileInputStream(f); FileChannel ch = fis.getChannel()) {
            streamRange(out, ch, f.length(), mimeFor(f.getName()), range, head);
        }
    }

    private void streamRange(OutputStream out, FileChannel ch, long len, String type, String range, boolean head) throws IOException {
        long start = 0, end = len - 1;
        boolean partial = false;
        if (range != null && range.startsWith("bytes=")) {
            String spec = range.substring(6).split(",")[0].trim();
            int dash = spec.indexOf('-');
            try {
                if (dash == 0) { start = Math.max(0, len - Long.parseLong(spec.substring(1))); }
                else {
                    start = Long.parseLong(spec.substring(0, dash));
                    String e = spec.substring(dash + 1);
                    if (!e.isEmpty()) end = Math.min(len - 1, Long.parseLong(e));
                }
                partial = true;
            } catch (NumberFormatException ignored) {}
            if (start >= len) {
                String hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + len + "\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                return;
            }
        }
        // answer open-ended ranges in 4 MB pieces; the player asks for the next piece itself
        if (partial && end - start + 1 > 4L * 1024 * 1024 && range.trim().endsWith("-")) end = start + 4L * 1024 * 1024 - 1;
        long count = end - start + 1;
        StringBuilder sb = new StringBuilder();
        sb.append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Accept-Ranges: bytes\r\n");
        sb.append("Content-Length: ").append(count).append("\r\n");
        if (partial) sb.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(len).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (head) { out.flush(); return; }
        ByteBuffer buf = ByteBuffer.allocate(256 * 1024);
        long pos = start, left = count;
        while (left > 0) {
            buf.clear();
            if (left < buf.capacity()) buf.limit((int) left);
            int n = ch.read(buf, pos);
            if (n <= 0) break;
            out.write(buf.array(), 0, n);
            pos += n;
            left -= n;
        }
        out.flush();
    }

    private static void status(OutputStream out, int code, String msg) throws IOException {
        String hdr = "HTTP/1.1 " + code + " " + msg + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
    }

    static byte[] readAll(InputStream is) throws IOException {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] b = new byte[64 * 1024];
        int n;
        while ((n = is.read(b)) > 0) bos.write(b, 0, n);
        return bos.toByteArray();
    }
}
