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

import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
        // What the picture is coded in: the tablet's web player only reliably shows plain H.264.
        // iPhone HDR is Dolby Vision / HLG HEVC and needs a playback copy.
        android.media.MediaExtractor x = new android.media.MediaExtractor();
        try {
            x.setDataSource(ctx, uri, null);
            for (int i = 0; i < x.getTrackCount(); i++) {
                android.media.MediaFormat f = x.getTrackFormat(i);
                String mime = f.getString(android.media.MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("video/")) continue;
                int transfer = f.containsKey(android.media.MediaFormat.KEY_COLOR_TRANSFER) ? f.getInteger(android.media.MediaFormat.KEY_COLOR_TRANSFER) : 0;
                boolean hdr = transfer == android.media.MediaFormat.COLOR_TRANSFER_ST2084 || transfer == android.media.MediaFormat.COLOR_TRANSFER_HLG;
                o.put("vcodec", mime);
                o.put("hdr", hdr);
                int w = f.containsKey(android.media.MediaFormat.KEY_WIDTH) ? f.getInteger(android.media.MediaFormat.KEY_WIDTH) : o.optInt("width");
                int h = f.containsKey(android.media.MediaFormat.KEY_HEIGHT) ? f.getInteger(android.media.MediaFormat.KEY_HEIGHT) : o.optInt("height");
                boolean wide = f.containsKey(android.media.MediaFormat.KEY_COLOR_STANDARD) && f.getInteger(android.media.MediaFormat.KEY_COLOR_STANDARD) == android.media.MediaFormat.COLOR_STANDARD_BT2020;
                // the tablet test (fg-38) showed its decoders: HEVC Main (8-bit) and H.264 only, nothing over 2560 on a side, so no 4K at all
                boolean plays = !hdr && !"video/dolby-vision".equals(mime) && canDecode(mime, w, h);
                o.put("bt2020", wide);
                o.put("hwPlays", plays);
                o.put("needsCopy", !plays || !"video/avc".equals(mime));
                if (o.optDouble("fps", 0) <= 0 && f.containsKey(android.media.MediaFormat.KEY_FRAME_RATE)) {
                    try { o.put("fps", f.getInteger(android.media.MediaFormat.KEY_FRAME_RATE)); }
                    catch (Exception e) { try { o.put("fps", f.getFloat(android.media.MediaFormat.KEY_FRAME_RATE)); } catch (Exception ignored) {} }
                }
                break;
            }
        } catch (Exception e) {
            if (!o.has("vcodec")) o.put("vcodec", "unknown");
        } finally {
            x.release();
        }
        return o;
    }

    /** True when a decoder on this tablet says it can play this kind of picture at this size (8-bit; HDR is handled by the caller). */
    static boolean canDecode(String mime, int w, int h) {
        if (mime == null || w <= 0 || h <= 0) return false;
        try {
            for (android.media.MediaCodecInfo ci : new android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
                if (ci.isEncoder() || ci.getName().endsWith(".secure")) continue;
                for (String t : ci.getSupportedTypes()) {
                    if (!t.equalsIgnoreCase(mime)) continue;
                    android.media.MediaCodecInfo.VideoCapabilities vc = ci.getCapabilitiesForType(t).getVideoCapabilities();
                    if (vc != null && (vc.isSizeSupported(w, h) || vc.isSizeSupported(h, w))) return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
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

    /**
     * A frame for reading tags. The tablet's own decoder first; when it gives nothing (iPhone HDR video),
     * the built-in software decoder. how[0]: 0 not known yet, 1 the tablet's decoder works, 2 use the built-in one.
     */
    private static Bitmap frameAt(Context ctx, Uri uri, MediaMetadataRetriever r, long tMs, int[] how) {
        if (how[0] != 2) {
            try {
                Bitmap b = r.getScaledFrameAtTime(tMs * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 1600, 1600);
                if (b != null) { how[0] = 1; return b; }
            } catch (Exception ignored) {}
            if (how[0] == 1) return null;
            how[0] = 2;
        }
        File tmp = new File(ctx.getCacheDir(), "scan_" + Thread.currentThread().getId() + ".jpg");
        try {
            Soft.frame(ctx, uri, tMs, tmp, 1600, false);
            return android.graphics.BitmapFactory.decodeFile(tmp.getAbsolutePath());
        } catch (Throwable e) { return null; }
        finally { tmp.delete(); }
    }

    /** Looks for a LAPALMA:UNIT:### (or LAPALMA:UNIT:###:D<drop>) QR code in the first seconds of the video. */
    public static String scanQr(Context ctx, Uri uri, long durationMs) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            long[] times = {300, 800, 1300, 1800, 2500, 3200, 4000, 5000, 6000, 7500, 9000, 11000, 13000};
            int[] how = {0};
            QRCodeReader reader = new QRCodeReader();
            Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            for (long t : times) {
                if (durationMs > 0 && t > durationMs) break;
                Bitmap b = frameAt(ctx, uri, r, t, how);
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


    /** QR first; if no QR shows up, reads written numbers (a card, tape, a door plate) that match a known unit. */
    public static JSONObject scanTag(Context ctx, Uri uri, long durationMs, Set<String> valid) throws Exception {
        JSONObject o = new JSONObject();
        String qr = scanQr(ctx, uri, durationMs);
        if (qr != null) {
            // cards from fg-44 say "408:D6" (unit and drop); older ones just the unit
            String[] pr = qr.split(":D", 2);
            o.put("unit", pr[0].replaceAll("\\D", ""));
            if (pr.length > 1 && !pr[1].isEmpty()) o.put("drop", pr[1].trim());
            o.put("src", "qr");
            return o;
        }
        if (valid == null || valid.isEmpty()) return o;
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        TextRecognizer rec = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        Pattern num = Pattern.compile("(?<!\\d)(\\d{3,4})(?!\\d)");
        try {
            r.setDataSource(ctx, uri);
            long[] times = {500, 1200, 2000, 3000, 4200, 5500, 7000};
            int[] how = {0};
            for (long t : times) {
                if (durationMs > 0 && t > durationMs) break;
                Bitmap b = frameAt(ctx, uri, r, t, how);
                if (b == null) continue;
                Text text = Tasks.await(rec.process(InputImage.fromBitmap(b, 0)), 20, TimeUnit.SECONDS);
                b.recycle();
                String all = text.getText().replace('O', '0').replace('o', '0');
                Matcher m = num.matcher(all);
                while (m.find()) {
                    String n = m.group(1);
                    if (valid.contains(n)) { o.put("unit", n); o.put("src", "ocr"); return o; }
                }
            }
        } finally {
            try { r.release(); } catch (Exception ignored) {}
            rec.close();
        }
        return o;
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
