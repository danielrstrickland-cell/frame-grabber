package com.strickland.framegrabber;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.os.StatFs;
import android.system.Os;
import android.system.OsConstants;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.WindowManager;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FileReader;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * The full tablet test (Settings): measures what this tablet can do, once, so the app's video, model and storage
 * settings can be chosen from numbers instead of guesses. Every part returns JSON; nothing here changes a setting.
 * Blocking: call off the main thread.
 */
final class Probe {
    private Probe() {}

    interface Step { void at(String text); }

    private static void put(JSONObject o, String k, Object v) { try { o.put(k, v); } catch (Exception ignored) {} }
    private static double r1(double v) { return Math.round(v * 10) / 10.0; }
    private static String why(Throwable e) {
        String m = e.getMessage();
        m = e.getClass().getSimpleName() + (m == null ? "" : ": " + m);
        return m.length() > 300 ? m.substring(m.length() - 300) : m;
    }

    // ---------- the tablet itself ----------
    static JSONObject device(Context ctx) {
        JSONObject o = new JSONObject();
        put(o, "maker", Build.MANUFACTURER);
        put(o, "model", Build.MODEL);
        put(o, "device", Build.DEVICE);
        put(o, "hardware", Build.HARDWARE);
        put(o, "board", Build.BOARD);
        if (Build.VERSION.SDK_INT >= 31) { put(o, "socMaker", Build.SOC_MANUFACTURER); put(o, "soc", Build.SOC_MODEL); }
        put(o, "android", Build.VERSION.RELEASE);
        put(o, "sdk", Build.VERSION.SDK_INT);
        put(o, "patch", Build.VERSION.SECURITY_PATCH);
        put(o, "abis", new JSONArray(Arrays.asList(Build.SUPPORTED_ABIS)));
        try { put(o, "pageSize", Os.sysconf(OsConstants._SC_PAGESIZE)); } catch (Throwable ignored) {}
        try {
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            put(o, "ramGb", r1(mi.totalMem / 1e9));
            put(o, "ramFreeGb", r1(mi.availMem / 1e9));
            put(o, "heapMb", am.getMemoryClass());
            put(o, "heapLargeMb", am.getLargeMemoryClass());
        } catch (Throwable ignored) {}
        int cores = Runtime.getRuntime().availableProcessors();
        put(o, "cores", cores);
        JSONArray mhz = new JSONArray();
        for (int i = 0; i < cores; i++) {
            try (BufferedReader br = new BufferedReader(new FileReader("/sys/devices/system/cpu/cpu" + i + "/cpufreq/cpuinfo_max_freq"))) {
                mhz.put(Long.parseLong(br.readLine().trim()) / 1000);
            } catch (Throwable e) { mhz.put(0); }
        }
        put(o, "coreMhz", mhz);
        try {
            PackageInfo wv = WebView.getCurrentWebViewPackage();
            if (wv != null) put(o, "webview", wv.packageName + " " + wv.versionName);
        } catch (Throwable ignored) {}
        for (String pkg : new String[]{"com.google.android.gms", "com.google.android.aicore"}) {
            try { put(o, pkg, ctx.getPackageManager().getPackageInfo(pkg, 0).versionName); } catch (Throwable e) { put(o, pkg, "not found"); }
        }
        try {
            Intent b = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (b != null) {
                int lvl = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), sc = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                put(o, "battery", sc > 0 ? lvl * 100 / sc : lvl);
                put(o, "charging", b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
                put(o, "batteryC", b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10.0);
            }
        } catch (Throwable ignored) {}
        put(o, "thermal", thermal(ctx));
        try {
            WindowManager wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
            Display d = wm.getDefaultDisplay();
            DisplayMetrics dm = new DisplayMetrics();
            d.getRealMetrics(dm);
            put(o, "screen", dm.widthPixels + "x" + dm.heightPixels);
            put(o, "density", dm.density);
            put(o, "hz", Math.round(d.getRefreshRate()));
            TreeSet<Integer> rates = new TreeSet<>();
            for (Display.Mode m : d.getSupportedModes()) rates.add(Math.round(m.getRefreshRate()));
            put(o, "hzModes", new JSONArray(rates));
        } catch (Throwable ignored) {}
        return o;
    }

    /** 0 none .. 6 shutdown: how hot the tablet says it is. Copies slow down once it throttles. */
    static int thermal(Context ctx) {
        try { return ((PowerManager) ctx.getSystemService(Context.POWER_SERVICE)).getCurrentThermalStatus(); } catch (Throwable e) { return -1; }
    }

    // ---------- the video decoders and encoders the tablet has ----------
    private static boolean fits(MediaCodecInfo.VideoCapabilities vc, int w, int h, int fps) {
        try { return vc.areSizeAndRateSupported(w, h, fps) || vc.areSizeAndRateSupported(h, w, fps); } catch (Throwable e) { return false; }
    }

    static JSONArray codecs() {
        JSONArray out = new JSONArray();
        MediaCodecList list = new MediaCodecList(MediaCodecList.ALL_CODECS);
        for (MediaCodecInfo ci : list.getCodecInfos()) {
            for (String type : ci.getSupportedTypes()) {
                String t = type.toLowerCase(Locale.US);
                if (!(t.equals("video/hevc") || t.equals("video/avc") || t.equals("video/dolby-vision") || t.equals("video/av01"))) continue;
                JSONObject o = new JSONObject();
                put(o, "name", ci.getName());
                put(o, "type", t);
                put(o, "enc", ci.isEncoder());
                if (Build.VERSION.SDK_INT >= 29) { put(o, "hw", ci.isHardwareAccelerated()); put(o, "vendor", ci.isVendor()); }
                try {
                    MediaCodecInfo.CodecCapabilities cc = ci.getCapabilitiesForType(type);
                    TreeSet<Integer> profs = new TreeSet<>();
                    for (MediaCodecInfo.CodecProfileLevel pl : cc.profileLevels) profs.add(pl.profile);
                    put(o, "profiles", new JSONArray(profs));
                    if (t.equals("video/hevc")) put(o, "main10", profs.contains(MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10));
                    boolean p010 = false;
                    for (int c : cc.colorFormats) if (c == 54) p010 = true; // COLOR_FormatYUVP010
                    put(o, "p010", p010);
                    MediaCodecInfo.VideoCapabilities vc = cc.getVideoCapabilities();
                    if (vc != null) {
                        put(o, "max", vc.getSupportedWidths().getUpper() + "x" + vc.getSupportedHeights().getUpper());
                        put(o, "hd60", fits(vc, 1920, 1080, 60));
                        put(o, "uhd30", fits(vc, 3840, 2160, 30));
                        put(o, "uhd60", fits(vc, 3840, 2160, 60));
                        put(o, "maxMbps", vc.getBitrateRange().getUpper() / 1000000);
                    }
                } catch (Throwable e) { put(o, "err", why(e)); }
                out.put(o);
            }
        }
        return out;
    }

    /**
     * Feeds the start of a video to one decoder (codecName null = the one Android picks) and counts the pictures that
     * come back. This is the plain question "can this decoder read this file", with no player around it.
     */
    static JSONObject decodeTry(Context ctx, Uri uri, String path, String codecName) {
        JSONObject o = new JSONObject();
        put(o, "asked", codecName == null ? "default" : codecName);
        MediaExtractor x = new MediaExtractor();
        MediaCodec dec = null;
        final long t0 = System.currentTimeMillis();
        int in = 0, outN = 0;
        try {
            if (path != null) x.setDataSource(path); else x.setDataSource(ctx, uri, null);
            int track = -1;
            MediaFormat fmt = null;
            for (int i = 0; i < x.getTrackCount(); i++) {
                MediaFormat f = x.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("video/")) { track = i; fmt = f; break; }
            }
            if (track < 0) throw new Exception("no video track");
            x.selectTrack(track);
            String mime = fmt.getString(MediaFormat.KEY_MIME);
            put(o, "mime", mime);
            if (fmt.containsKey(MediaFormat.KEY_PROFILE)) put(o, "profile", fmt.getInteger(MediaFormat.KEY_PROFILE));
            if (fmt.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) put(o, "transfer", fmt.getInteger(MediaFormat.KEY_COLOR_TRANSFER));
            if (codecName != null && "video/dolby-vision".equals(mime) && !codecName.toLowerCase(Locale.US).contains("dolby") && !codecName.toLowerCase(Locale.US).contains(".dv")) {
                // a Dolby Vision track handed to a plain HEVC decoder: it is HEVC underneath
                fmt.setString(MediaFormat.KEY_MIME, "video/hevc");
                if (Build.VERSION.SDK_INT >= 29) { fmt.removeKey(MediaFormat.KEY_PROFILE); fmt.removeKey(MediaFormat.KEY_LEVEL); }
            }
            dec = codecName == null ? MediaCodec.createDecoderByType(mime) : MediaCodec.createByCodecName(codecName);
            put(o, "decoder", dec.getName());
            dec.configure(fmt, null, null, 0);
            dec.start();
            MediaCodec.BufferInfo bi = new MediaCodec.BufferInfo();
            boolean eos = false;
            final long deadline = t0 + 12000;
            while (outN < 90 && System.currentTimeMillis() < deadline) {
                if (!eos) {
                    int ix = dec.dequeueInputBuffer(10000);
                    if (ix >= 0) {
                        ByteBuffer b = dec.getInputBuffer(ix);
                        int n = b == null ? -1 : x.readSampleData(b, 0);
                        if (n < 0 || in >= 150) { dec.queueInputBuffer(ix, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); eos = true; }
                        else { dec.queueInputBuffer(ix, 0, n, x.getSampleTime(), 0); x.advance(); in++; }
                    }
                }
                int ox = dec.dequeueOutputBuffer(bi, 10000);
                if (ox >= 0) {
                    if (bi.size > 0) outN++;
                    dec.releaseOutputBuffer(ox, false);
                    if ((bi.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                } else if (ox == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = dec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_COLOR_FORMAT)) put(o, "outColor", of.getInteger(MediaFormat.KEY_COLOR_FORMAT));
                }
            }
        } catch (Throwable e) {
            put(o, "err", why(e));
        } finally {
            try { if (dec != null) { dec.stop(); } } catch (Throwable ignored) {}
            try { if (dec != null) { dec.release(); } } catch (Throwable ignored) {}
            try { x.release(); } catch (Throwable ignored) {}
        }
        put(o, "in", in);
        put(o, "out", outN);
        put(o, "ms", System.currentTimeMillis() - t0);
        put(o, "ok", outN >= 30);
        return o;
    }

    /** The same, but a decoder that locks up cannot hold the whole test: after 25 s it is left behind. */
    static JSONObject decodeSafe(Context ctx, Uri uri, String path, String codecName) {
        final JSONObject[] res = new JSONObject[1];
        Thread t = new Thread(() -> res[0] = decodeTry(ctx, uri, path, codecName));
        t.setDaemon(true);
        t.start();
        try { t.join(25000); } catch (InterruptedException ignored) {}
        if (res[0] != null) return res[0];
        JSONObject o = new JSONObject();
        put(o, "asked", codecName == null ? "default" : codecName);
        put(o, "err", "did not answer in 25 s");
        put(o, "ok", false);
        return o;
    }

    // ---------- storage: how fast each place the app can write is ----------
    static JSONArray storage(Context ctx) {
        JSONArray out = new JSONArray();
        List<File> dirs = new ArrayList<>();
        dirs.add(ctx.getFilesDir());
        File[] ext = ctx.getExternalFilesDirs(null);
        if (ext != null) for (File f : ext) if (f != null) dirs.add(f);
        final byte[] buf = new byte[1 << 20];
        new Random(7).nextBytes(buf);
        final int MB = 96;
        for (File d : dirs) {
            JSONObject o = new JSONObject();
            try {
                boolean own = d.equals(ctx.getFilesDir());
                put(o, "kind", own ? "app storage" : Environment.isExternalStorageRemovable(d) ? "SD card" : "shared storage");
                put(o, "path", d.getAbsolutePath());
                StatFs s = new StatFs(d.getAbsolutePath());
                put(o, "freeGb", r1(s.getAvailableBytes() / 1e9));
                put(o, "totalGb", r1(s.getTotalBytes() / 1e9));
                if (s.getAvailableBytes() < 400L << 20) { put(o, "err", "too full to test"); out.put(o); continue; }
                d.mkdirs();
                File t = new File(d, "speedtest.bin");
                long t0 = System.nanoTime();
                try (FileOutputStream os = new FileOutputStream(t)) {
                    for (int i = 0; i < MB; i++) os.write(buf);
                    os.getFD().sync();
                }
                put(o, "writeMbs", r1(MB / ((System.nanoTime() - t0) / 1e9)));
                t0 = System.nanoTime();
                try (FileInputStream is = new FileInputStream(t)) { while (is.read(buf) > 0) { /* count the time only */ } }
                put(o, "readMbs", r1(MB / ((System.nanoTime() - t0) / 1e9))); // just written, so partly from memory: an upper bound
                t.delete();
            } catch (Throwable e) { put(o, "err", why(e)); }
            out.put(o);
        }
        return out;
    }

    // ---------- Google Drive: sign-in, listing, sending and fetching ----------
    static JSONObject drive(Context ctx, String email, String root) {
        JSONObject o = new JSONObject();
        try {
            long t0 = System.currentTimeMillis();
            String token = Drive.token(ctx, email);
            put(o, "tokenMs", System.currentTimeMillis() - t0);
            t0 = System.currentTimeMillis();
            JSONArray f = Drive.folders(token, root);
            put(o, "listMs", System.currentTimeMillis() - t0);
            put(o, "folders", f.length());
            String dir = Drive.find(token, root, "App sync", true);
            if (dir == null) { put(o, "err", "no App sync folder in the Drive folder"); return o; }
            final byte[] data = new byte[4 << 20];
            Arrays.fill(data, (byte) 'a');
            t0 = System.currentTimeMillis();
            String id = Drive.upload(token, dir, "Frame Grabber speed test.txt", "text/plain", data.length, () -> new ByteArrayInputStream(data), null);
            put(o, "upMbps", r1(data.length * 8 / 1e6 / ((System.currentTimeMillis() - t0) / 1000.0)));
            t0 = System.currentTimeMillis();
            String back = Drive.download(token, id);
            put(o, "downMbps", r1(back.length() * 8 / 1e6 / ((System.currentTimeMillis() - t0) / 1000.0)));
            Drive.trash(token, id);
        } catch (Throwable e) { put(o, "err", why(e)); }
        return o;
    }

    // ---------- video: where the time goes when an iPhone HDR video is read and copied ----------
    private static final String SIZE = "w='if(gt(iw,ih),trunc(iw*min(ih,1080)/ih/2)*2,min(iw,1080))':h='if(gt(iw,ih),min(ih,1080),trunc(ih*min(iw,1080)/iw/2)*2)'";

    private static List<String> args(Context ctx, Uri uri, long ss, long len, String pre, String... tail) {
        List<String> a = new ArrayList<>(Arrays.asList("-y", "-hide_banner"));
        if (!pre.isEmpty()) a.addAll(Arrays.asList(pre.split(" ")));
        a.addAll(Arrays.asList("-ss", String.format(Locale.US, "%.3f", ss / 1000.0), "-t", String.format(Locale.US, "%.3f", len / 1000.0),
                "-i", Soft.in(ctx, uri), "-map", "0:v:0", "-an"));
        a.addAll(Arrays.asList(tail));
        return a;
    }

    private static JSONObject run(JSONArray runs, Step step, String name, List<String> a, long limit) {
        JSONObject o = new JSONObject();
        put(o, "name", name);
        if (step != null) step.at(name);
        try {
            put(o, "s", r1(Soft.time(a, limit)));
            put(o, "frames", Soft.framesSeen());
        } catch (Throwable e) { put(o, "err", why(e)); }
        runs.put(o);
        return o;
    }

    private static String lines(String text, String... has) {
        StringBuilder sb = new StringBuilder();
        for (String l : text.split("\n")) for (String h : has) if (l.contains(h)) { sb.append(l.trim().replaceAll("\\s+", " ")).append("\n"); break; }
        return sb.length() > 1500 ? sb.substring(0, 1500) : sb.toString();
    }

    static JSONObject video(Context ctx, Uri uri, long durMs, double srcFps, Step step) {
        JSONObject o = new JSONObject();
        JSONArray runs = new JSONArray();
        put(o, "runs", runs);
        Soft.resume();
        final long ss = Math.min(5000, durMs / 4), len = 4000;
        put(o, "sampleS", len / 1000.0);
        put(o, "thermalBefore", thermal(ctx));

        // what the FFmpeg inside the app was built with
        if (step != null) step.at("reading what the built-in decoder has");
        String filters = Soft.ask("-hide_banner", "-filters");
        JSONObject has = new JSONObject();
        for (String f : new String[]{"zscale", "colorspace", "tonemap", "libplacebo", "scale_vulkan", "tonemap_opencl", "lut3d"})
            put(has, f, Pattern.compile("\\s" + f + "\\s").matcher(filters).find());
        put(o, "filters", has);
        put(o, "ffmpeg", lines(Soft.ask("-hide_banner", "-version"), "ffmpeg version", "configuration", "libsw", "libavcodec"));
        String encs = Soft.ask("-hide_banner", "-encoders");
        put(o, "encoders", lines(encs, "mediacodec", "264", "265", "hevc"));
        put(o, "decoders", lines(Soft.ask("-hide_banner", "-decoders"), "hevc", "mediacodec"));

        // the tablet's own decoders, asked directly
        JSONArray own = new JSONArray();
        put(o, "ownDecoders", own);
        try {
            JSONArray all = codecs();
            for (int i = 0; i < all.length(); i++) {
                JSONObject c = all.getJSONObject(i);
                if (c.optBoolean("enc") || !(c.optString("type").equals("video/hevc") || c.optString("type").equals("video/dolby-vision"))) continue;
                if (step != null) step.at("the tablet's decoder " + c.optString("name"));
                own.put(decodeSafe(ctx, uri, null, c.optString("name")));
            }
        } catch (Throwable e) { put(o, "ownErr", why(e)); }

        // reading the picture, nothing else
        JSONObject dec = run(runs, step, "decode", args(ctx, uri, ss, len, "", "-fps_mode", "passthrough", "-f", "null", "-"), 240);
        JSONObject skip = run(runs, step, "decode, every other frame", args(ctx, uri, ss, len, "-skip_frame noref", "-fps_mode", "passthrough", "-f", "null", "-"), 240);
        double all = len / 1000.0 * srcFps;
        boolean skipOk = srcFps >= 50 && !skip.has("err") && skip.optInt("frames") >= all * 0.4 && skip.optInt("frames") <= all * 0.62;
        put(o, "skipWorks", skipOk);
        run(runs, step, "decode, 4 threads", args(ctx, uri, ss, len, "-threads 4", "-fps_mode", "passthrough", "-f", "null", "-"), 240);
        run(runs, step, "decode, 8 threads", args(ctx, uri, ss, len, "-threads 8", "-fps_mode", "passthrough", "-f", "null", "-"), 240);
        final String pre = skipOk ? "-skip_frame noref" : "";
        long cap = dec.has("err") ? 240 : (long) Math.max(60, Math.min(240, dec.optDouble("s", 20) * 14));

        // reading + turning the 10-bit HDR picture into an 8-bit one at 1080p, 30 a second: each way of doing it
        String[][] ways = {
                {"convert: as the app does now", "fps=30,format=yuv420p,scale=" + SIZE + ":out_color_matrix=bt709:flags=fast_bilinear,format=nv12"},
                {"convert: 8-bit only, no resize", "fps=30,format=yuv420p"},
                {"convert: resize, colours left as they are", "fps=30,scale=" + SIZE + ":flags=fast_bilinear,format=nv12"},
                {"convert: 8-bit first, resize, colours left as they are", "fps=30,format=yuv420p,scale=" + SIZE + ":flags=fast_bilinear,format=nv12"},
                {"convert: zscale", "fps=30,zscale=" + SIZE + ":matrix=709:dither=none,format=nv12"},
                {"convert: colorspace filter", "fps=30,colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p,scale=" + SIZE + ":flags=fast_bilinear,format=nv12"}};
        for (String[] w : ways) {
            if (w[0].contains("zscale") && !has.optBoolean("zscale")) continue;
            if (w[0].contains("colorspace filter") && !has.optBoolean("colorspace")) continue;
            run(runs, step, w[0], args(ctx, uri, ss, len, pre, "-vf", w[1], "-f", "null", "-"), cap);
        }

        // reading only, with the raw 10-bit pictures handed to the app (the route where the graphics chip does the conversion)
        JSONObject pj = new JSONObject();
        put(pj, "name", "decode, raw pictures handed to the app");
        if (step != null) step.at("raw pictures handed to the app");
        final String pipe = Soft.pipeNew(ctx);
        final long[] got = {0};
        if (pipe != null) {
            Thread rd = new Thread(() -> {
                try (FileInputStream is = new FileInputStream(pipe)) { byte[] b = new byte[1 << 20]; int n; while ((n = is.read(b)) > 0) got[0] += n; } catch (Throwable ignored) {}
            });
            rd.setDaemon(true);
            rd.start();
            try {
                put(pj, "s", r1(Soft.time(args(ctx, uri, ss, Math.min(len, 3000), pre, "-f", "rawvideo", "-pix_fmt", "yuv420p10le", pipe), cap)));
                put(pj, "frames", Soft.framesSeen());
            } catch (Throwable e) { put(pj, "err", why(e)); }
            if (rd.isAlive()) {
                // FFmpeg never opened the pipe: open and shut the writing end so the reader lets go
                Thread un = new Thread(() -> { try { new FileOutputStream(pipe).close(); } catch (Throwable ignored) {} });
                un.setDaemon(true);
                un.start();
            }
            try { rd.join(4000); } catch (InterruptedException ignored) {}
            put(pj, "mb", got[0] >> 20);
            Soft.pipeClose(pipe);
        } else put(pj, "err", "no pipe");
        runs.put(pj);

        // whole copies of the sample: the tablet's H.264 encoder, and its HEVC encoder (half the file size if its copies play)
        File dir = new File(ctx.getCacheDir(), "tabtest");
        dir.mkdirs();
        File h264 = new File(dir, "h264.mp4"), hevc = new File(dir, "hevc.mp4");
        String vf = "fps=30,format=yuv420p,scale=" + SIZE + ":out_color_matrix=bt709:flags=fast_bilinear,format=nv12";
        JSONObject c1 = run(runs, step, "whole copy, H.264", args(ctx, uri, ss, len, pre, "-vf", vf, "-c:v", "h264_mediacodec", "-b:v", "8M", "-g", "30", h264.getAbsolutePath()), cap + 60);
        put(c1, "kb", h264.length() >> 10);
        if (encs.contains("hevc_mediacodec")) {
            JSONObject c2 = run(runs, step, "whole copy, HEVC 8-bit", args(ctx, uri, ss, len, pre, "-vf", vf, "-c:v", "hevc_mediacodec", "-b:v", "5M", "-g", "30", hevc.getAbsolutePath()), cap + 60);
            put(c2, "kb", hevc.length() >> 10);
        }
        // do the tablet's decoders read those copies? (tells an HDR problem from a decoder that is broken for everything)
        JSONArray back = new JSONArray();
        put(o, "copiesPlay", back);
        if (h264.length() > 20000) { JSONObject t = decodeSafe(ctx, null, h264.getAbsolutePath(), null); put(t, "file", "H.264 copy"); back.put(t); }
        if (hevc.length() > 20000) { JSONObject t = decodeSafe(ctx, null, hevc.getAbsolutePath(), null); put(t, "file", "HEVC 8-bit copy"); back.put(t); }
        h264.delete();
        hevc.delete();
        put(o, "thermalAfter", thermal(ctx));
        return o;
    }
}
