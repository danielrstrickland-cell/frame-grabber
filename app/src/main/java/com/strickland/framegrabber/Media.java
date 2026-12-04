package com.strickland.framegrabber;

import android.content.Context;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.net.Uri;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.text.SimpleDateFormat;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/** Video metadata, exact-frame grabs and QR reading, all straight from the file. */
public final class Media {
    private Media() {}

    public static JSONObject probe(Context ctx, Uri uri) throws Exception {
        JSONObject o = new JSONObject();
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            o.put("duration", parseLong(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)));
            int w = (int) parseLong(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = (int) parseLong(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            int rot = (int) parseLong(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            if (rot == 90 || rot == 270) { int t = w; w = h; h = t; }
            o.put("width", w);
            o.put("height", h);
            o.put("rotation", rot);
            o.put("fps", parseDouble(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CAPTURE_FRAMERATE)));
            String frames = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT);
            o.put("frames", parseLong(frames));
            o.put("recorded", parseDate(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE)));
            String loc = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION);
            if (loc != null) o.put("location", loc);
        } finally {
            r.release();
        }
        return o;
    }

    static long parseLong(String s) {
        try { return s == null ? 0 : Long.parseLong(s.trim()); } catch (Exception e) { return 0; }
    }

    static double parseDouble(String s) {
        try { return s == null ? 0 : Double.parseDouble(s.trim()); } catch (Exception e) { return 0; }
    }

    /** METADATA_KEY_DATE looks like 20261204T190512.000Z; returns epoch ms or 0. */
    static long parseDate(String s) {
        if (s == null) return 0;
        String[] fmts = {"yyyyMMdd'T'HHmmss.SSS'Z'", "yyyyMMdd'T'HHmmss'Z'", "yyyyMMdd'T'HHmmss"};
        for (String f : fmts) {
            try {
                SimpleDateFormat df = new SimpleDateFormat(f, Locale.US);
                df.setTimeZone(TimeZone.getTimeZone("UTC"));
                java.util.Date d = df.parse(s);
                if (d != null && d.getTime() > 946684800000L) return d.getTime();
            } catch (Exception ignored) {}
        }
        return 0;
    }

    /** Full-resolution frame at exactly timeMs, saved as JPEG in the app's files. */
    public static JSONObject grab(Context ctx, Uri uri, long timeMs, File out) throws Exception {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            Bitmap b = r.getFrameAtTime(timeMs * 1000L, MediaMetadataRetriever.OPTION_CLOSEST);
            if (b == null) throw new Exception("No frame at that time");
            out.getParentFile().mkdirs();
            try (FileOutputStream fos = new FileOutputStream(out)) {
                b.compress(Bitmap.CompressFormat.JPEG, 96, fos);
            }
            JSONObject o = new JSONObject();
            o.put("w", b.getWidth());
            o.put("h", b.getHeight());
            b.recycle();
            return o;
        } finally {
            r.release();
        }
    }

    /** Looks for a LAPALMA:UNIT:### QR code in the first seconds of the video. */
    public static String scanQr(Context ctx, Uri uri, long durationMs) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            long[] times = {300, 800, 1300, 1800, 2500, 3200, 4000, 5000, 6000, 7500, 9000, 11000, 13000};
            QRCodeReader reader = new QRCodeReader();
            Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            for (long t : times) {
                if (durationMs > 0 && t > durationMs) break;
                Bitmap b = r.getScaledFrameAtTime(t * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 1600, 1600);
                if (b == null) continue;
                String hit = decode(reader, b, hints);
                b.recycle();
                if (hit != null) return hit;
            }
        } catch (Exception ignored) {
        } finally {
            try { r.release(); } catch (Exception ignored) {}
        }
        return null;
    }

    private static String decode(QRCodeReader reader, Bitmap b, Map<DecodeHintType, Object> hints) {
        int w = b.getWidth(), h = b.getHeight();
        int[] px = new int[w * h];
        b.getPixels(px, 0, w, 0, 0, w, h);
        LuminanceSource src = new RGBLuminanceSource(w, h, px);
        try {
            Result res = reader.decode(new BinaryBitmap(new HybridBinarizer(src)), hints);
            String t = res.getText();
            if (t != null && t.startsWith("LAPALMA:UNIT:")) return t.substring(13).trim();
        } catch (Exception ignored) {
        } finally {
            reader.reset();
        }
        return null;
    }
}
