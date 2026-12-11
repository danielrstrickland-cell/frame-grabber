package com.strickland.framegrabber;

import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegKitConfig;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;

import java.io.File;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * The built-in software decoder (FFmpeg, inside the app). This tablet has no decoder that can read
 * iPhone HDR video (10-bit HEVC / Dolby Vision): the chip's decoder fails and Android's software one
 * is 8-bit only. FFmpeg decodes it on the processor and the tablet's H.264 encoder writes the copy.
 * Slower than hardware, but it works on any file. Blocking: call off the main thread.
 */
final class Soft {
    private Soft() {}

    private static final Object ONE = new Object(); // one job at a time: each uses every core
    /** How the last copy was made, for the troubleshooting log. */
    static volatile String last = "";

    /** Stops the job that is running (its copy is thrown away). */
    private static volatile long curId;        // the FFmpeg session that is running
    private static volatile boolean cancelled; // Stop was pressed: no more tries for this copy
    private static volatile int hwStalls;      // times the tablet's own encoder stopped responding
    private static final long STALL_MS = 180_000;
    private static final String STOPPED = "stopped with the Stop button";

    /** Stop the job that is running. The session has to be named: a plain cancel() does not reach one started on another thread. */
    static void cancel() {
        cancelled = true;
        long id = curId;
        try { if (id > 0) FFmpegKit.cancel(id); } catch (Throwable ignored) {}
        try { FFmpegKit.cancel(); } catch (Throwable ignored) {}
    }
    static void resume() { cancelled = false; }

    /** Runs FFmpeg and returns everything it printed (for -filters, -version and the like). */
    static String ask(String... args) {
        synchronized (ONE) {
            try { String o = FFmpegKit.executeWithArguments(args).getOutput(); return o == null ? "" : o; }
            catch (Throwable t) { return "failed: " + t.getMessage(); }
        }
    }

    /** Times one FFmpeg run for the tablet test: seconds taken. Throws with FFmpeg's last lines when it fails or passes the limit. */
    static double time(List<String> args, long limitSec) throws Exception {
        lastFrames = 0;
        long t0 = System.currentTimeMillis();
        exec(args, 0, null, limitSec);
        return (System.currentTimeMillis() - t0) / 1000.0;
    }
    static int framesSeen() { return lastFrames; }
    static String in(Context ctx, Uri uri) { return input(ctx, uri); }
    static String pipeNew(Context ctx) { return FFmpegKitConfig.registerNewFFmpegPipe(ctx); }
    static void pipeClose(String p) { try { FFmpegKitConfig.closeFFmpegPipe(p); } catch (Throwable ignored) {} }

    private static String input(Context ctx, Uri uri) {
        if ("file".equals(uri.getScheme())) return uri.getPath();
        return FFmpegKitConfig.getSafParameterForRead(ctx, uri);
    }

    /** Runs FFmpeg; throws with the last lines it printed when it fails. */
    private static void exec(List<String> args, long durMs, Transcode.Progress p, long timeoutSec) throws Exception {
        synchronized (ONE) {
            final ArrayDeque<String> tail = new ArrayDeque<>();
            final CountDownLatch done = new CountDownLatch(1);
            final FFmpegSession[] res = new FFmpegSession[1];
            final long[] beat = {System.currentTimeMillis()};
            final int[] at = {0};
            final long[] seen = {-1};
            stalled = false;
            if (cancelled) throw new Exception(STOPPED);
            FFmpegSession started = FFmpegKit.executeWithArgumentsAsync(args.toArray(new String[0]),
                    s -> { res[0] = s; done.countDown(); },
                    log -> {
                        String m = log.getMessage();
                        if (m == null) return;
                        m = m.trim();
                        if (m.isEmpty()) return;
                        synchronized (tail) { tail.add(m); while (tail.size() > 10) tail.poll(); }
                    },
                    st -> {
                        lastFrames = st.getVideoFrameNumber();
                        // only real progress counts: a stuck FFmpeg can keep reporting the same numbers
                        long mark = st.getVideoFrameNumber() * 31L + (long) st.getTime() + st.getSize();
                        if (mark != seen[0]) { seen[0] = mark; beat[0] = System.currentTimeMillis(); }
                        if (durMs > 0) at[0] = (int) Math.max(0, Math.min(99, st.getTime() * 100 / durMs));
                        if (p != null && durMs > 0) p.pct(at[0]);
                    });
            curId = started.getSessionId();
            // watch it: FFmpeg can stop responding (seen at the very end of a file), and nothing else would ever give up on it
            final long began = System.currentTimeMillis();
            try {
                while (!done.await(2, TimeUnit.SECONDS)) {
                    long now = System.currentTimeMillis();
                    String why = cancelled ? STOPPED
                            : timeoutSec > 0 && now - began > timeoutSec * 1000 ? "took longer than " + timeoutSec + " s"
                            : now - beat[0] > STALL_MS ? "stopped responding at " + at[0] + "% (" + (now - began) / 1000 + " s in)" : null;
                    if (why == null) continue;
                    try { FFmpegKit.cancel(started.getSessionId()); } catch (Throwable ignored) {}
                    boolean ended = done.await(12, TimeUnit.SECONDS);
                    if (!cancelled && !ended) stalled = true;
                    throw new Exception(cancelled ? STOPPED : why + (ended ? "" : ", and would not stop"));
                }
            } finally { curId = 0; }
            FFmpegSession s = res[0];
            if (s != null && ReturnCode.isSuccess(s.getReturnCode())) return;
            StringBuilder sb = new StringBuilder();
            synchronized (tail) { for (String m : tail) { if (sb.length() > 0) sb.append(" / "); sb.append(m); } }
            String msg = sb.toString();
            throw new Exception(msg.length() > 500 ? msg.substring(msg.length() - 500) : msg);
        }
    }

    private static String scale(int maxShort) { return scale(maxShort, ""); }
    private static String scale(int maxShort, String tune) {
        return "scale=w='if(gt(iw,ih),-2,min(iw," + maxShort + "))':h='if(gt(iw,ih),min(ih," + maxShort + "),-2)'"
                + (tune.contains("cs") ? "" : ":out_color_matrix=bt709") + ":flags=" + (tune.contains("cb") ? "bilinear" : "fast_bilinear");
    }

    /** Wide-colour (BT.2020: every iPhone HDR video) source: true when the file says so. */
    static boolean wide(Context ctx, Uri uri) {
        MediaExtractor x = new MediaExtractor();
        try {
            x.setDataSource(ctx, uri, null);
            for (int i = 0; i < x.getTrackCount(); i++) {
                MediaFormat f = x.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m == null || !m.startsWith("video/")) continue;
                return f.containsKey(MediaFormat.KEY_COLOR_STANDARD) && f.getInteger(MediaFormat.KEY_COLOR_STANDARD) == MediaFormat.COLOR_STANDARD_BT2020;
            }
        } catch (Exception ignored) {
        } finally { x.release(); }
        return false;
    }

    /** The picture chain: frame rate, then the 10-bit HDR picture to an 8-bit bt709 one at the wanted size.
     *  Tuning words: "c8" = drop to 8-bit before the resize (same picture, checked: 56 dB apart), "cb" = the plain bilinear scaler.
     *  Which is fastest differs by chip, so the speed test times them (on this tablet the first way ran at 3.5 frames a second). */
    private static String chain(String tune, int maxShort, int fpsCap, String fmt) {
        // "cs" (fg-40): 8-bit, resize, and only then turn the BT.2020 colours into BT.709 on the small picture. The tablet test showed
        // the colour change on full-size 4K frames costs about a third of a copy; done after the resize it is nearly free, and the
        // picture matches the old way within 42 dB (checked on a job clip).
        if (tune.contains("cs")) return (fpsCap > 0 && fpsCap < 60 ? "fps=" + fpsCap + "," : "") + "format=yuv420p," + scale(maxShort, tune)
                + ",colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p,format=" + fmt;
        return (fpsCap > 0 && fpsCap < 60 ? "fps=" + fpsCap + "," : "") + (tune.contains("c8") ? "format=yuv420p," : "") + scale(maxShort, tune) + ",format=" + fmt;
    }

    /** True when the file has a video track players can find. */
    private static boolean playable(File f) {
        if (!f.isFile() || f.length() < 20_000) return false;
        MediaExtractor x = new MediaExtractor();
        try {
            x.setDataSource(f.getAbsolutePath());
            for (int i = 0; i < x.getTrackCount(); i++) {
                String m = x.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("video/")) return true;
            }
        } catch (Exception ignored) {
        } finally { x.release(); }
        return false;
    }

    // ---------- speed: the tablet tests a few ways on a few seconds of video and keeps the fastest per kind of video ----------
    static final String ENGINE = "ff6.0";
    private static final String PREFS = "tune";
    private static volatile int lastFrames;
    private static volatile boolean stalled; // the last run had to be abandoned

    /** The kind of job a tuning belongs to: source size and frame rate, and what is being made. */
    private static String kind(int srcShort, double srcFps, int maxShort, int fpsCap) {
        return ENGINE + " " + (srcShort >= 2000 ? "4K" : srcShort >= 1000 ? "1080p" : "small") + (srcFps >= 50 ? " 60fps" : " 30fps")
                + " to " + maxShort + "p" + (fpsCap > 0 && fpsCap <= 30 ? " 30fps" : "");
    }

    /** Decoder options for a tuning name: "skip" = leave out frames nothing depends on, "t4"/"t6" = that many threads. */
    private static List<String> pre(String tune) {
        List<String> a = new ArrayList<>();
        if (tune.contains("skip")) a.addAll(Arrays.asList("-skip_frame", "noref"));
        if (tune.contains("t4")) a.addAll(Arrays.asList("-threads", "4"));
        if (tune.contains("t6")) a.addAll(Arrays.asList("-threads", "6"));
        return a;
    }

    private static String convWords(String tune) {
        if (tune.contains("cs")) return ", colours converted after the resize" + (tune.contains("cb") ? " + plain scaler" : "");
        boolean c8 = tune.contains("c8"), cb = tune.contains("cb");
        return c8 && cb ? ", 8-bit first + plain scaler" : c8 ? ", 8-bit first" : cb ? ", plain scaler" : "";
    }
    private static String words(String tune) {
        if (tune.isEmpty()) return "every frame, all cores";
        return (tune.contains("skip") ? "every other frame" : "every frame") + (tune.contains("t4") ? ", 4 threads" : tune.contains("t6") ? ", 6 threads" : ", all cores") + convWords(tune);
    }

    /** One encode. enc: {encoder, pixel format, rate flag, rate}. */
    private static void encode(Context ctx, Uri uri, File out, Transcode.Progress p, int maxShort, int fpsCap, long progressMs, long ssMs, long lenMs, String[] enc, String tune) throws Exception {
        encode(ctx, uri, out, p, maxShort, fpsCap, progressMs, ssMs, lenMs, enc, tune, 0);
    }
    private static void encode(Context ctx, Uri uri, File out, Transcode.Progress p, int maxShort, int fpsCap, long progressMs, long ssMs, long lenMs, String[] enc, String tune, long limitSec) throws Exception {
        out.delete();
        List<String> a = new ArrayList<>(Arrays.asList("-y", "-hide_banner"));
        a.addAll(pre(tune));
        if (lenMs > 0) a.addAll(Arrays.asList("-ss", secs(ssMs), "-t", secs(lenMs)));
        a.addAll(Arrays.asList("-i", input(ctx, uri), "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
                "-vf", chain(tune, maxShort, fpsCap, enc[1]),
                "-c:v", enc[0], enc[2], enc[3], "-g", "30",
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                "-c:a", "aac", "-b:a", "128k", "-ac", "2",
                "-movflags", "+faststart", "-max_muxing_queue_size", "4096", out.getAbsolutePath()));
        exec(a, progressMs, p, limitSec);
        if (!playable(out)) throw new Exception("the file it wrote has no picture");
    }

    /** The few seconds a speed test reads. A fresh list each time: an input opened through the folder permission can be used once. */
    private static List<String> sample(Context ctx, Uri uri, long ss, long len) {
        return Arrays.asList("-ss", secs(ss), "-t", secs(len), "-i", input(ctx, uri), "-map", "0:v:0", "-an");
    }

    /**
     * Tries each way on a few seconds from the video and returns the fastest that gives a good result.
     * "skip" is only kept when the decoder really left out about half the frames, evenly (so motion stays smooth).
     */
    private static String bench(Context ctx, Uri uri, int maxShort, int fpsCap, long durMs, double srcFps, boolean canSkip, String[] enc, String key, android.content.SharedPreferences sp, Transcode.Progress p) {
        final long ss = Math.min(5000, durMs / 4), len = 6000;
        final File tmp = new File(ctx.getCacheDir(), "speedtest.mp4");
        List<String> vars = new ArrayList<>();
        vars.add("");
        StringBuilder rep = new StringBuilder();
        // where the time goes, on the same few seconds: reading the picture alone, then with the resize, then the whole copy
        final String vf = (fpsCap > 0 && fpsCap < 60 ? "fps=" + fpsCap + "," : "") + scale(maxShort) + ",format=" + enc[1];
        double tAll = -1, tSkip = -1;
        try {
            List<String> a = new ArrayList<>(Arrays.asList("-hide_banner")); a.addAll(sample(ctx, uri, ss, len)); a.addAll(Arrays.asList("-fps_mode", "passthrough", "-f", "null", "-"));
            long t0 = System.currentTimeMillis(); exec(a, 0, null, 600); tAll = (System.currentTimeMillis() - t0) / 1000.0;
        } catch (Exception e) { rep.append("decoding alone failed · "); }
        if (canSkip) {
            // does leaving out the frames nothing depends on give half the frames? (decode only, nothing written)
            try {
                lastFrames = 0;
                List<String> a = new ArrayList<>(Arrays.asList("-hide_banner", "-skip_frame", "noref")); a.addAll(sample(ctx, uri, ss, len)); a.addAll(Arrays.asList("-fps_mode", "passthrough", "-f", "null", "-"));
                long t0 = System.currentTimeMillis(); exec(a, 0, null, 600); tSkip = (System.currentTimeMillis() - t0) / 1000.0;
                double all = len / 1000.0 * srcFps, got = lastFrames;
                boolean ok = got >= all * 0.4 && got <= all * 0.62;
                if (ok) { vars.add("skip"); vars.add("skip t6"); } else tSkip = -1;
                rep.append("every other frame ").append(ok ? "works" : "doesn't apply").append(" (").append((int) got).append(" of ").append((int) all).append(" frames) · ");
            } catch (Exception e) { rep.append("skip check failed · "); tSkip = -1; }
        }
        if (tAll > 0) rep.append(String.format(Locale.US, "decoding alone: %.1f s", tAll)).append(tSkip > 0 ? String.format(Locale.US, " (%.1f s every other frame)", tSkip) : "").append(" · ");
        // the picture conversion is where this tablet loses its time: time each way of doing it and keep the quickest
        String conv = "";
        double convT = Double.MAX_VALUE;
        rep.append("decoding + picture conversion: ");
        for (String c : new String[]{"", "c8", "cb", "c8 cb"}) {
            try {
                List<String> a = new ArrayList<>(Arrays.asList("-hide_banner")); if (tSkip > 0) a.addAll(Arrays.asList("-skip_frame", "noref"));
                a.addAll(sample(ctx, uri, ss, len)); a.addAll(Arrays.asList("-vf", chain(c, maxShort, fpsCap, enc[1]), "-f", "null", "-"));
                long t0 = System.currentTimeMillis();
                exec(a, 0, null, convT == Double.MAX_VALUE ? 300 : (long) Math.min(300, convT * 1.3 + 15)); // a way already beaten is cut short
                double t = (System.currentTimeMillis() - t0) / 1000.0;
                rep.append(String.format(Locale.US, "%.1f s", t)).append(c.isEmpty() ? " as before" : convWords(c)).append(" · ");
                if (t < convT * 0.9) { convT = t; conv = c; } // a new way has to be clearly faster to replace the proven one
            } catch (Exception e) {
                if (STOPPED.equals(e.getMessage())) return ""; // Stop was pressed: keep nothing, test again next time
                rep.append(c.isEmpty() ? "as before" : convWords(c).substring(2)).append(": too slow or failed · ");
            }
        }
        rep.append("whole copy: ");
        if (!conv.isEmpty()) for (int k = 0; k < vars.size(); k++) vars.set(k, (vars.get(k) + " " + conv).trim());
        if (vars.size() == 1) { vars.add(("t6 " + conv).trim()); vars.add(("t4 " + conv).trim()); }
        String best = "";
        double bestT = Double.MAX_VALUE;
        int i = 0;
        for (String v : vars) {
            if (p != null) p.pct(++i);
            try {
                long t0 = System.currentTimeMillis();
                encode(ctx, uri, tmp, null, maxShort, fpsCap, 0, ss, len, enc, v, bestT == Double.MAX_VALUE ? 300 : (long) Math.min(300, bestT * 1.5 + 20));
                double t = (System.currentTimeMillis() - t0) / 1000.0;
                rep.append(words(v)).append(": ").append(String.format(Locale.US, "%.1f s", t)).append(" · ");
                if (t < bestT * 0.97) { bestT = t; best = v; } // a later way has to be clearly faster to win
            } catch (Exception e) { rep.append(words(v)).append(": failed · "); }
        }
        tmp.delete();
        if (bestT == Double.MAX_VALUE) return ""; // nothing could be timed: the usual way, and test again next time
        rep.append("fastest: ").append(words(best)).append(String.format(Locale.US, " (%.1fx the length of the video)", bestT / (len / 1000.0)));
        sp.edit().putString(key, best).putString(key + "|test", rep.toString()).putString(key + "|pred", String.format(Locale.US, "%.2f", bestT / (len / 1000.0))).remove(key + "|slow").apply();
        return best;
    }

    /** What the speed tests found, for the Settings card and the log: {kind: {way, test, speed}}. */
    static org.json.JSONObject learned(Context ctx) {
        org.json.JSONObject o = new org.json.JSONObject();
        try {
            java.util.Map<String, ?> all = ctx.getSharedPreferences(PREFS, 0).getAll();
            for (java.util.Map.Entry<String, ?> e : all.entrySet()) {
                String k = e.getKey();
                if (k.contains("|") || k.equals("v")) continue;
                o.put(k, new org.json.JSONObject().put("way", words(String.valueOf(e.getValue())))
                        .put("test", String.valueOf(all.get(k + "|test") == null ? "" : all.get(k + "|test")))
                        .put("speed", String.valueOf(all.get(k + "|speed") == null ? "" : all.get(k + "|speed"))));
            }
        } catch (Exception ignored) {}
        return o;
    }

    /** How many times in a row the tablet's own decoders failed on HDR video; after two they are not tried again. */
    static int hwFails(Context ctx) { return ctx.getSharedPreferences(PREFS, 0).getInt("hw|fail", 0); }
    static void hwResult(Context ctx, boolean ok) { ctx.getSharedPreferences(PREFS, 0).edit().putInt("hw|fail", ok ? 0 : hwFails(ctx) + 1).apply(); }
    static boolean wasStopped(Throwable t) { return t != null && STOPPED.equals(t.getMessage()); }

    static void forget(Context ctx) { ctx.getSharedPreferences(PREFS, 0).edit().clear().apply(); }

    /**
     * H.264 copy of the video (or of the part from ssMs lasting lenMs when lenMs &gt; 0), short side at most maxShort.
     * Tries the tablet's H.264 encoder, then two software encoders. Whole-video copies use the way the speed test
     * found fastest for this kind of video (and run the test the first time).
     */
    /**
     * Quick look (12/11): decodes only the key frames (about one a second on iPhone video), so the copy is made many times faster
     * than a full one. It plays choppy but keeps every picture at its real time and the whole sound track, so you can review and
     * find the spots; a photo grabbed from it still comes from the original at full quality (Bridge.grab reads the original first).
     */
    static void quick(Context ctx, Uri uri, File out, Transcode.Progress p, long durMs) throws Exception {
        out.getParentFile().mkdirs();
        boolean cs = wide(ctx, uri);
        String vf = "format=yuv420p," + scale(720, cs ? "cs" : "") + (cs ? ",colorspace=all=bt709:iall=bt2020:fast=1:format=yuv420p" : "") + ",format=";
        String[][] encs = {{"h264_mediacodec", "nv12", "-b:v", "3M"}, {"libopenh264", "yuv420p", "-b:v", "3M"}, {"mpeg4", "yuv420p", "-q:v", "5"}};
        List<String> fails = new ArrayList<>();
        final long began = System.currentTimeMillis();
        for (String[] e : encs) {
            out.delete();
            List<String> a = new ArrayList<>(Arrays.asList("-y", "-hide_banner", "-skip_frame", "nokey", "-i", input(ctx, uri),
                    "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-vf", vf + e[1], "-fps_mode", "vfr",
                    "-c:v", e[0], e[2], e[3], "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", "-max_muxing_queue_size", "4096", out.getAbsolutePath()));
            try {
                exec(a, durMs, p, 0);
                if (playable(out)) {
                    last = "quick look (key frames only), " + e[0] + ", " + (System.currentTimeMillis() - began) / 1000 + " s";
                    return;
                }
                fails.add(e[0] + ": the file it wrote has no picture");
            } catch (Exception x) {
                if (STOPPED.equals(x.getMessage())) { out.delete(); throw x; }
                fails.add(e[0] + ": " + x.getMessage());
            }
        }
        throw new Exception("quick look failed: " + String.join(" · ", fails));
    }

    static void copy(Context ctx, Uri uri, File out, Transcode.Progress p, int maxShort, int fpsCap, long durMs, long ssMs, long lenMs, double srcFps, int srcShort) throws Exception {
        // sharp enough that a paused frame holds up on the tablet's screen
        String rate = maxShort <= 720 ? "5M" : maxShort <= 1080 ? (fpsCap > 0 && fpsCap < 60 ? "8M" : "16M") : "30M";
        // 60 fps iPhone video carries every other frame as one nothing else depends on: for a 30 fps copy the
        // decoder can skip those outright, which is close to half the work
        if (lenMs > 0) synchronized (ONE) { cancelled = false; } // a clip cut is its own job; waits for a copy that is being stopped
        final boolean canSkip = fpsCap > 0 && fpsCap <= 30 && srcFps >= 50;
        final long began = System.currentTimeMillis();
        String[][] encs = {
                {"h264_mediacodec", "nv12", "-b:v", rate},
                {"libopenh264", "yuv420p", "-b:v", rate},
                {"mpeg4", "yuv420p", "-q:v", "4"}};
        String tune = "", key = null; // "every other frame" only once a speed test has shown it works on this kind of video
        android.content.SharedPreferences sp = ctx.getSharedPreferences(PREFS, 0);
        // fg-30: the "every other frame" option was misnamed until now, so earlier speed tests never really tried it
        if (sp.getInt("v", 0) < 3) sp.edit().clear().putInt("v", 3).apply(); // fg-35: test again, now with the picture conversion ways
        if (lenMs <= 0 && srcShort > 0) {
            key = kind(srcShort, srcFps, maxShort, fpsCap);
            String saved = sp.getString(key, null);
            if (saved != null) tune = saved;
            else if (durMs > 40_000) tune = bench(ctx, uri, maxShort, fpsCap, durMs, srcFps, canSkip, encs[0], key, sp, p);
            if (p != null) p.pct(0);
        }
        List<String> fails = new ArrayList<>();
        out.getParentFile().mkdirs();
        boolean cs = wide(ctx, uri);
        for (String[] e : encs) {
            if (cancelled) break;
            if (hwStalls >= 2 && "h264_mediacodec".equals(e[0])) { fails.add(e[0] + ": left out, it stopped responding twice"); continue; }
            if (cs) {
                // the quicker colour order first; if this FFmpeg won't take it, the old way on the same encoder
                try {
                    String t2 = (tune.replace("c8", "") + " cs").trim();
                    encode(ctx, uri, out, p, maxShort, fpsCap, lenMs > 0 ? lenMs : durMs, ssMs, lenMs, e, t2);
                    tune = t2;
                    if (p != null) p.pct(100);
                    long took = (System.currentTimeMillis() - began) / 1000;
                    last = "built-in decoder " + ENGINE + " (" + words(tune) + "), " + e[0] + ", " + maxShort + "p, " + took + " s"
                            + (durMs > 0 && lenMs <= 0 ? String.format(Locale.US, " = %.1fx the video's length", took * 1000.0 / durMs) : "");
                    if (key != null && durMs > 20_000) sp.edit().putString(key + "|speed", String.format(Locale.US, "%.1f", took * 1000.0 / durMs)).apply();
                    return;
                } catch (Exception x) {
                    if (STOPPED.equals(x.getMessage())) { out.delete(); throw x; }
                    fails.add(e[0] + " (colours after resize): " + x.getMessage());
                    if (stalled && "h264_mediacodec".equals(e[0])) { hwStalls++; continue; }
                    if (p != null) p.pct(0);
                }
            }
            try {
                encode(ctx, uri, out, p, maxShort, fpsCap, lenMs > 0 ? lenMs : durMs, ssMs, lenMs, e, tune);
                if (p != null) p.pct(100);
                long took = (System.currentTimeMillis() - began) / 1000;
                last = "built-in decoder " + ENGINE + " (" + words(tune) + "), " + e[0] + ", " + maxShort + "p, " + took + " s"
                        + (durMs > 0 && lenMs <= 0 ? String.format(Locale.US, " = %.1fx the video's length", took * 1000.0 / durMs) : "");
                // keep learning: how long whole copies of this kind really take
                if (key != null && durMs > 20_000) sp.edit().putString(key + "|speed", String.format(Locale.US, "%.1f", took * 1000.0 / durMs)).apply();
                // keep it honest: two long copies in a row well slower than the test said, and the next long video is tested again
                if (key != null && durMs > 40_000) {
                    double pred = 0; try { pred = Double.parseDouble(sp.getString(key + "|pred", "0")); } catch (Exception ignored) {}
                    boolean slow = pred > 0 && took * 1000.0 / durMs > pred * 1.6;
                    int n = slow ? sp.getInt(key + "|slow", 0) + 1 : 0;
                    if (n >= 2) sp.edit().remove(key).remove(key + "|slow").apply(); else sp.edit().putInt(key + "|slow", n).apply();
                }
                return;
            } catch (Exception x) {
                if (STOPPED.equals(x.getMessage())) { out.delete(); throw x; }
                fails.add(e[0] + ": " + x.getMessage());
                if (stalled && "h264_mediacodec".equals(e[0])) hwStalls++;
                if (p != null) p.pct(0);
            }
        }
        out.delete();
        if (cancelled) throw new Exception(STOPPED);
        throw new Exception(String.join("  |  ", fails));
    }

    private static String secs(long ms) { return String.format(Locale.US, "%.3f", ms / 1000.0); }

    /** One frame as a JPEG. exact = the frame at that time (decodes from the key frame before it); otherwise the nearest key frame (fast). */
    static void frame(Context ctx, Uri uri, long timeMs, File out, int maxSide, boolean exact) throws Exception {
        synchronized (ONE) { cancelled = false; } // a frame grab is its own job; waits for a copy that is being stopped
        out.getParentFile().mkdirs();
        out.delete();
        List<String> a = new ArrayList<>(Arrays.asList("-y", "-hide_banner"));
        if (!exact) a.add("-noaccurate_seek");
        a.addAll(Arrays.asList("-ss", secs(Math.max(0, timeMs)), "-i", input(ctx, uri), "-map", "0:v:0", "-frames:v", "1",
                "-vf", (maxSide > 0
                        ? "scale=w='if(gt(iw,ih),min(iw," + maxSide + "),-2)':h='if(gt(iw,ih),-2,min(ih," + maxSide + "))':out_color_matrix=bt709"
                        : "scale=out_color_matrix=bt709") + ",format=yuvj420p",
                "-q:v", "2", out.getAbsolutePath()));
        exec(a, 0, null, 90);
        if (!out.isFile() || out.length() < 500) throw new Exception("no frame at that time");
    }
}
