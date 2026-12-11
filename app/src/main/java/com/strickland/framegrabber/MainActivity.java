package com.strickland.framegrabber;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

public class MainActivity extends Activity {
    /** Writes an uncaught error to crash.txt, then hands it on. */
    static final class CrashNote implements Thread.UncaughtExceptionHandler {
        final File dir; final Thread.UncaughtExceptionHandler next;
        CrashNote(File dir, Thread.UncaughtExceptionHandler next) { this.dir = dir; this.next = next; }
        @Override public void uncaughtException(Thread t, Throwable e) {
            try (FileOutputStream o = new FileOutputStream(new File(dir, "crash.txt"))) {
                java.io.StringWriter sw = new java.io.StringWriter();
                e.printStackTrace(new java.io.PrintWriter(sw));
                String txt = new java.util.Date() + " on " + t.getName() + ": " + sw;
                o.write(txt.substring(0, Math.min(3000, txt.length())).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            } catch (Throwable ignored) {}
            if (next != null) next.uncaughtException(t, e);
        }
    }

    LocalServer server;
    WebView web;
    Bridge bridge;
    NativeVideo nativeVideo;
    android.widget.FrameLayout stack;

    interface ResultMapper { String map(int resultCode, Intent data) throws Exception; }

    private int nextReq = 1000;
    private final Map<Integer, String> pendingCb = new HashMap<>();
    private final Map<Integer, ResultMapper> pendingMap = new HashMap<>();

    /** Why the app last stopped, when Android killed it (memory, a crash, not answering); null when it was closed normally or this was said before. */
    static String lastExit(Context ctx) {
        if (android.os.Build.VERSION.SDK_INT < 30) return null;
        try {
            android.app.ActivityManager am = (android.app.ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            java.util.List<android.app.ApplicationExitInfo> l = am.getHistoricalProcessExitReasons(null, 0, 1);
            if (l == null || l.isEmpty()) return null;
            android.app.ApplicationExitInfo e = l.get(0);
            android.content.SharedPreferences sp = ctx.getSharedPreferences("exits", 0);
            if (sp.getLong("seen", 0) >= e.getTimestamp()) return null;
            sp.edit().putLong("seen", e.getTimestamp()).apply();
            int r = e.getReason();
            if (r == android.app.ApplicationExitInfo.REASON_USER_REQUESTED || r == android.app.ApplicationExitInfo.REASON_EXIT_SELF
                    || r == android.app.ApplicationExitInfo.REASON_PACKAGE_UPDATED || r == android.app.ApplicationExitInfo.REASON_USER_STOPPED) return null;
            String why = r == android.app.ApplicationExitInfo.REASON_LOW_MEMORY ? "Android closed it to free memory"
                    : r == android.app.ApplicationExitInfo.REASON_CRASH ? "it crashed"
                    : r == android.app.ApplicationExitInfo.REASON_CRASH_NATIVE ? "it crashed in native code (video or speech engine)"
                    : r == android.app.ApplicationExitInfo.REASON_ANR ? "it stopped responding"
                    : r == android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE ? "it used too much battery or processor"
                    : r == android.app.ApplicationExitInfo.REASON_SIGNALED ? "Android stopped it (signal " + e.getStatus() + ")"
                    : "reason " + r;
            return "last time the app stopped because " + why + " (" + new java.util.Date(e.getTimestamp()) + ", memory " + (e.getPss() >> 10) + " MB)"
                    + (e.getDescription() != null ? ": " + e.getDescription() : "");
        } catch (Throwable t) { return null; }
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // an error nothing caught: write it down so the page can log it next time, then let Android close the app as usual
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        if (!(prev instanceof CrashNote)) Thread.setDefaultUncaughtExceptionHandler(new CrashNote(getFilesDir(), prev));
        PrepService.ui = this;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        try {
            server = new LocalServer(this, UUID.randomUUID().toString().replace("-", ""));
            server.start();
        } catch (Exception e) {
            Toast.makeText(this, "Could not start: " + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(0xFF141312);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            // the page's process died (usually Android taking memory back): start the screen again instead of the whole app closing
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                Bridge.logNative("the page's process " + (d.didCrash() ? "crashed" : "was closed by Android to free memory") + "; the screen was reloaded");
                if (web == v) { stack.removeView(v); web = null; }
                v.destroy();
                recreate();
                return true;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, android.webkit.WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("127.0.0.1".equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                android.util.Log.d("FG.Web", m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });
        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "Native");
        // Keep the page clear of the status bar, taskbar and window caption (desktop mode, edge-to-edge on
        // Android 15+), and follow the window when it's resized.
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(0xFF141312);
        // the phone's own video player draws under the page; the page is transparent where the video shows
        stack = new android.widget.FrameLayout(this);
        stack.setBackgroundColor(0xFF141312);
        android.widget.FrameLayout videoHost = new android.widget.FrameLayout(this);
        stack.addView(videoHost, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        web.setBackgroundColor(0x00000000);
        stack.addView(web, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        nativeVideo = new NativeVideo(this, videoHost);
        root.addView(stack, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int l, t, r, b;
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                        | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
                l = i.left; t = i.top; r = i.right; b = i.bottom;
            } else {
                l = insets.getSystemWindowInsetLeft(); t = insets.getSystemWindowInsetTop();
                r = insets.getSystemWindowInsetRight(); b = insets.getSystemWindowInsetBottom();
            }
            v.setPadding(l, t, r, b);
            return insets;
        });
        setContentView(root);
        root.requestApplyInsets();
        web.loadUrl("http://127.0.0.1:" + server.port() + "/app/index.html");
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 5);
        }
        UploadQueue.kick(this);
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("window.__nativeEvent&&window.__nativeEvent('resume',null)", null);
    }

    @Override protected void onPause() {
        if (web != null) web.evaluateJavascript("window.__nativeEvent&&window.__nativeEvent('pause',null)", null);
        super.onPause();
    }

    @Override public void onBackPressed() {
        if (web != null) web.evaluateJavascript("window.__back?window.__back():false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        if (PrepService.ui == this) PrepService.ui = null;
        if (nativeVideo != null) nativeVideo.close();
        if (bridge != null) bridge.shutdown();
        if (server != null) server.shutdown();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** Sends a result back to the page. payload is raw JSON. */
    void reply(String cb, boolean ok, String payload) {
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript("window.__nativeCb(" + JSONObject.quote(cb) + "," + ok + "," + payload + ")", null);
        });
    }

    void startForResult(Intent i, String cb, ResultMapper mapper) {
        int req = nextReq++;
        pendingCb.put(req, cb);
        pendingMap.put(req, mapper);
        try {
            startActivityForResult(i, req);
        } catch (ActivityNotFoundException e) {
            pendingCb.remove(req);
            pendingMap.remove(req);
            reply(cb, false, JSONObject.quote("Not available on this tablet"));
        }
    }

    /** Shows a Google screen (account picker or consent) and maps its result. A mapper may answer later itself by returning "__async__". */
    void startSender(android.app.PendingIntent pi, String cb, ResultMapper mapper) {
        int req = nextReq++;
        pendingCb.put(req, cb);
        pendingMap.put(req, mapper);
        try {
            startIntentSenderForResult(pi.getIntentSender(), req, null, 0, 0, 0);
        } catch (Exception e) {
            pendingCb.remove(req);
            pendingMap.remove(req);
            reply(cb, false, JSONObject.quote("Could not open Google sign-in"));
        }
    }

    interface PermDone { void done(boolean granted); }
    private final Map<Integer, PermDone> permWait = new HashMap<>();

    /** Asks Android for permissions (the system's own dialog) and says whether all were given. */
    void askPerm(String[] perms, PermDone d) {
        boolean all = true;
        for (String p : perms) all &= checkSelfPermission(p) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (all) { d.done(true); return; }
        int req = nextReq++;
        permWait.put(req, d);
        requestPermissions(perms, req);
    }

    @Override public void onRequestPermissionsResult(int req, String[] perms, int[] got) {
        super.onRequestPermissionsResult(req, perms, got);
        PermDone d = permWait.remove(req);
        if (d == null) return;
        boolean ok = got.length > 0;
        for (int g : got) ok &= g == android.content.pm.PackageManager.PERMISSION_GRANTED;
        d.done(ok);
    }

    void event(String name, String json) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.__nativeEvent&&window.__nativeEvent(" + JSONObject.quote(name) + "," + json + ")", null); });
    }

    void pickTree(String cb) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startForResult(i, cb, (code, data) -> {
            if (code != RESULT_OK || data == null || data.getData() == null) return null;
            Uri tree = data.getData();
            int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            try { getContentResolver().takePersistableUriPermission(tree, flags); }
            catch (SecurityException e) { getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION); }
            return JSONObject.quote(tree.toString());
        });
    }

    @Override protected void onActivityResult(int req, int code, Intent data) {
        super.onActivityResult(req, code, data);
        String cb = pendingCb.remove(req);
        ResultMapper m = pendingMap.remove(req);
        if (cb == null || m == null) return;
        try {
            String r = m.map(code, data);
            if ("__async__".equals(r)) return;
            reply(cb, true, r == null ? "null" : r);
        } catch (Exception e) {
            reply(cb, false, JSONObject.quote(String.valueOf(e.getMessage())));
        }
    }

    void printPdf(File f, String title) {
        PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
        if (pm == null || !f.isFile()) return;
        pm.print(title, new PrintDocumentAdapter() {
            @Override public void onLayout(PrintAttributes o, PrintAttributes n, CancellationSignal cs, LayoutResultCallback cb, Bundle extras) {
                if (cs.isCanceled()) { cb.onLayoutCancelled(); return; }
                cb.onLayoutFinished(new PrintDocumentInfo.Builder(f.getName())
                        .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(), true);
            }
            @Override public void onWrite(PageRange[] pages, ParcelFileDescriptor dest, CancellationSignal cs, WriteResultCallback cb) {
                try (FileInputStream in = new FileInputStream(f);
                     FileOutputStream out = new FileOutputStream(dest.getFileDescriptor())) {
                    Bridge.copy(in, out);
                    cb.onWriteFinished(new PageRange[]{PageRange.ALL_PAGES});
                } catch (Exception e) {
                    cb.onWriteFailed(e.getMessage());
                }
            }
        }, null);
    }

    void openFile(File f, String mime) {
        // Hand the file to another app (PDF viewer) through a one-off content share.
        try {
            Uri u = FileShare.uriFor(this, f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(u, mime);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "Open with"));
        } catch (Exception e) {
            Toast.makeText(this, "No app to open it", Toast.LENGTH_SHORT).show();
        }
    }
}
