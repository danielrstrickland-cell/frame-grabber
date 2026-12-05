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
    static void cancel() { try { FFmpegKit.cancel(); } catch (Throwable ignored) {} }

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
            FFmpegSession started = FFmpegKit.executeWithArgumentsAsync(args.toArray(new String[0]),
                    s -> { res[0] = s; done.countDown(); },
                    log -> {
                        String m = log.getMessage();
                        if (m == null) return;
                        m = m.trim();
                        if (m.isEmpty()) return;
                        synchronized (tail) { tail.add(m); while (tail.size() > 10) tail.poll(); }
                    },
                    st -> { if (p != null && durMs > 0) p.pct((int) Math.max(0, Math.min(99, st.getTime() * 100 / durMs))); });
            if (timeoutSec > 0) {
                if (!done.await(timeoutSec, TimeUnit.SECONDS)) {
                    FFmpegKit.cancel(started.getSessionId());
                    done.await(10, TimeUnit.SECONDS);
                    throw new Exception("took longer than " + timeoutSec + " s");
                }
            } else done.await();
            FFmpegSession s = res[0];
            if (s != null && ReturnCode.isSuccess(s.getReturnCode())) return;
            StringBuilder sb = new StringBuilder();
            synchronized (tail) { for (String m : tail) { if (sb.length() > 0) sb.append(" / "); sb.append(m); } }
            if (s != null && s.getFailStackTrace() != null) sb.append(" / ").append(s.getFailStackTrace());
            String msg = sb.toString();
            throw new Exception(msg.length() > 500 ? msg.substring(msg.length() - 500) : msg);
        }
    }

    private static String scale(int maxShort) {
        return "scale=w='if(gt(iw,ih),-2,min(iw," + maxShort + "))':h='if(gt(iw,ih),min(ih," + maxShort + "),-2)':out_color_matrix=bt709:flags=fast_bilinear";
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

    /**
     * H.264 copy of the video (or of the part from ssMs lasting lenMs when lenMs &gt; 0), short side at most maxShort.
     * Tries the tablet's H.264 encoder, then two software encoders.
     */
    static void copy(Context ctx, Uri uri, File out, Transcode.Progress p, int maxShort, int fpsCap, long durMs, long ssMs, long lenMs, double srcFps) throws Exception {
        // sharp enough that a paused frame holds up on the tablet's screen
        String rate = maxShort <= 720 ? "5M" : maxShort <= 1080 ? (fpsCap > 0 && fpsCap < 60 ? "8M" : "16M") : "30M";
        // 60 fps iPhone video carries every other frame as one nothing else depends on: for a 30 fps copy the
        // decoder can skip those outright, which is close to half the work
        final boolean half = fpsCap > 0 && fpsCap <= 30 && srcFps >= 50;
        final long began = System.currentTimeMillis();
        String[][] encs = {
                {"h264_mediacodec", "nv12", "-b:v", rate},
                {"libopenh264", "yuv420p", "-b:v", rate},
                {"mpeg4", "yuv420p", "-q:v", "4"}};
        List<String> fails = new ArrayList<>();
        out.getParentFile().mkdirs();
        for (String[] e : encs) {
            out.delete();
            List<String> a = new ArrayList<>(Arrays.asList("-y", "-hide_banner"));
            if (half) a.addAll(Arrays.asList("-skip_frame", "nonref"));
            if (lenMs > 0) a.addAll(Arrays.asList("-ss", secs(ssMs), "-t", secs(lenMs)));
            a.addAll(Arrays.asList("-i", input(ctx, uri), "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
                    "-vf", (fpsCap > 0 && fpsCap < 60 ? "fps=" + fpsCap + "," : "") + scale(maxShort) + ",format=" + e[1],
                    "-c:v", e[0], e[2], e[3], "-g", "30",
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
                    "-movflags", "+faststart", "-max_muxing_queue_size", "4096", out.getAbsolutePath()));
            try {
                exec(a, lenMs > 0 ? lenMs : durMs, p, 0);
                if (!playable(out)) throw new Exception("the file it wrote has no picture");
                if (p != null) p.pct(100);
                last = "built-in decoder" + (half ? " (every other frame)" : "") + ", " + e[0] + ", " + maxShort + "p, " + (System.currentTimeMillis() - began) / 1000 + " s";
                return;
            } catch (Exception x) {
                fails.add(e[0] + ": " + x.getMessage());
                if (p != null) p.pct(0);
            }
        }
        out.delete();
        throw new Exception(String.join("  |  ", fails));
    }

    private static String secs(long ms) { return String.format(Locale.US, "%.3f", ms / 1000.0); }

    /** One frame as a JPEG. exact = the frame at that time (decodes from the key frame before it); otherwise the nearest key frame (fast). */
    static void frame(Context ctx, Uri uri, long timeMs, File out, int maxSide, boolean exact) throws Exception {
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
