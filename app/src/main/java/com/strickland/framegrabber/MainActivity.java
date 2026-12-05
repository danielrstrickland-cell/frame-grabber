package com.strickland.framegrabber;

import android.app.Activity;
import android.content.ActivityNotFoundException;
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
    LocalServer server;
    WebView web;
    Bridge bridge;
    NativeVideo nativeVideo;
    android.widget.FrameLayout stack;

    interface ResultMapper { String map(int resultCode, Intent data) throws Exception; }

    private int nextReq = 1000;
    private final Map<Integer, String> pendingCb = new HashMap<>();
    private final Map<Integer, ResultMapper> pendingMap = new HashMap<>();

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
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
