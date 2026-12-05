package com.strickland.framegrabber;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.effect.BitmapOverlay;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.TextureOverlay;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;

import com.google.common.collect.ImmutableList;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Cuts a clip at full resolution and burns in the markups, each shown only for its own time range,
 * plus the stamp and DR watermark. Blur and zoom need the moving picture itself, so in clips a blur
 * becomes a solid cover and a zoom becomes its outline box.
 */
public final class Clips {
    private Clips() {}

    interface Done { void ok(File f); void fail(String msg); void progress(int pct); }

    static final class Ann {
        String type, text, color;
        float x0, y0, x1, y1, cx, cy, r, size;
        int n;
        double t0, t1;
        float[][] pts;
    }

    static List<Ann> parse(JSONArray arr) {
        List<Ann> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            Ann a = new Ann();
            a.type = o.optString("type");
            a.text = o.optString("text");
            a.color = o.optString("color", "#e3262b");
            a.x0 = (float) o.optDouble("x0", 0); a.y0 = (float) o.optDouble("y0", 0);
            a.x1 = (float) o.optDouble("x1", a.x0); a.y1 = (float) o.optDouble("y1", a.y0);
            if (o.isNull("x1")) { a.x1 = Float.NaN; a.y1 = Float.NaN; }
            a.cx = (float) o.optDouble("cx", 0); a.cy = (float) o.optDouble("cy", 0); a.r = (float) o.optDouble("r", .12);
            a.size = (float) o.optDouble("size", 1);
            a.n = o.optInt("n");
            a.t0 = o.optDouble("t0", 0);
            a.t1 = o.optDouble("t1", 1e9);
            JSONArray p = o.optJSONArray("pts");
            if (p != null) {
                a.pts = new float[p.length()][2];
                for (int k = 0; k < p.length(); k++) {
                    JSONArray q = p.optJSONArray(k);
                    if (q != null) { a.pts[k][0] = (float) q.optDouble(0); a.pts[k][1] = (float) q.optDouble(1); }
                }
            }
            out.add(a);
        }
        return out;
    }

    static int color(String s) { try { return Color.parseColor(s); } catch (Exception e) { return 0xFFE3262B; } }

    static void draw(Canvas g, Ann a, int W, int H) {
        float lw = Math.max(2, Math.round(Math.max(W, H) * 0.0042f)) * (a.size > 0 ? a.size : 1);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color(a.color));
        p.setStrokeWidth(lw);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeJoin(Paint.Join.ROUND);
        p.setStyle(Paint.Style.STROKE);
        float x0 = Math.min(a.x0, a.x1) * W, x1 = Math.max(a.x0, a.x1) * W, y0 = Math.min(a.y0, a.y1) * H, y1 = Math.max(a.y0, a.y1) * H;
        switch (a.type) {
            case "circle": g.drawOval(new RectF(x0, y0, x1, y1), p); break;
            case "rect": g.drawRect(x0, y0, x1, y1, p); break;
            case "zoom": p.setStrokeWidth(Math.max(2, lw * .6f)); g.drawRect(x0, y0, x1, y1, p); break;
            case "blur": {
                Paint f = new Paint();
                f.setColor(0xEB3C3C3C);
                g.drawRect(x0, y0, x1, y1, f);
                break;
            }
            case "arrow": {
                float ax = a.x0 * W, ay = a.y0 * H, bx = a.x1 * W, by = a.y1 * H;
                double ang = Math.atan2(by - ay, bx - ax);
                float h = lw * 5;
                g.drawLine(ax, ay, bx, by, p);
                Path head = new Path();
                head.moveTo(bx, by);
                head.lineTo((float) (bx - h * Math.cos(ang - .45)), (float) (by - h * Math.sin(ang - .45)));
                head.lineTo((float) (bx - h * Math.cos(ang + .45)), (float) (by - h * Math.sin(ang + .45)));
                head.close();
                p.setStyle(Paint.Style.FILL);
                g.drawPath(head, p);
                break;
            }
            case "pen": {
                if (a.pts == null || a.pts.length < 2) break;
                Path path = new Path();
                path.moveTo(a.pts[0][0] * W, a.pts[0][1] * H);
                for (int i = 1; i < a.pts.length; i++) path.lineTo(a.pts[i][0] * W, a.pts[i][1] * H);
                g.drawPath(path, p);
                break;
            }
            case "text": {
                float fs = lw * 6.5f;
                Paint t = new Paint(Paint.ANTI_ALIAS_FLAG);
                t.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
                t.setTextSize(fs);
                float w = t.measureText(a.text), pad = fs * .3f, tx = a.x0 * W, ty = a.y0 * H;
                Paint bg = new Paint();
                bg.setColor(0xB8000000);
                g.drawRect(tx - pad, ty - fs - pad * .3f, tx + w + pad, ty + pad * 1.1f, bg);
                t.setColor(color(a.color));
                g.drawText(a.text, tx, ty, t);
                break;
            }
            case "callout": {
                float r = lw * 4.6f, cx = a.x0 * W, cy = a.y0 * H;
                if (!Float.isNaN(a.x1) && Math.hypot(a.x1 * W - cx, a.y1 * H - cy) > r * 1.5) g.drawLine(cx, cy, a.x1 * W, a.y1 * H, p);
                Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
                f.setColor(color(a.color));
                g.drawCircle(cx, cy, r, f);
                Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
                ring.setStyle(Paint.Style.STROKE);
                ring.setColor(Color.WHITE);
                ring.setStrokeWidth(Math.max(1.5f, lw * .5f));
                g.drawCircle(cx, cy, r, ring);
                Paint t = new Paint(Paint.ANTI_ALIAS_FLAG);
                t.setColor(Color.WHITE);
                t.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
                t.setTextSize(r * 1.25f);
                t.setTextAlign(Paint.Align.CENTER);
                Paint.FontMetrics fm = t.getFontMetrics();
                g.drawText(String.valueOf(a.n), cx, cy - (fm.ascent + fm.descent) / 2, t);
                break;
            }
            default: break;
        }
    }

    /** Stamp line bottom-left (bottom-right when the mark sits bottom-left) and the DR mark in its corner. */
    static void stampAndMark(Canvas g, int W, int H, String stamp, String corner, boolean logo) {
        float fs = Math.max(12, Math.round(H / 38f)), pad = fs * .6f;
        if (logo) {
            float s = fs * 1.6f;
            Paint t = new Paint(Paint.ANTI_ALIAS_FLAG);
            t.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
            t.setTextSize(s);
            float tw = t.measureText("DR"), bw = tw + s * .55f, bh = s * 1.15f;
            float x = corner.endsWith("l") ? pad * 1.5f : W - bw - pad * 1.5f;
            float y = corner.startsWith("t") ? pad * 1.5f : H - bh - pad * 1.5f;
            Paint bg = new Paint(); bg.setColor(0x59000000);
            g.drawRect(x, y, x + bw, y + bh, bg);
            Paint st = new Paint(Paint.ANTI_ALIAS_FLAG);
            st.setStyle(Paint.Style.STROKE); st.setColor(0xD1FFFFFF); st.setStrokeWidth(Math.max(2, s * .07f));
            g.drawRect(x, y, x + bw, y + bh, st);
            t.setColor(0xD1FFFFFF);
            Paint.FontMetrics fm = t.getFontMetrics();
            g.drawText("DR", x + (bw - tw) / 2, y + bh / 2 - (fm.ascent + fm.descent) / 2, t);
        }
        if (stamp == null || stamp.isEmpty()) return;
        Paint t = new Paint(Paint.ANTI_ALIAS_FLAG);
        t.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        t.setTextSize(fs);
        t.setColor(Color.WHITE);
        float w = t.measureText(stamp);
        float x = !"bl".equals(corner) ? pad : W - w - pad * 3, y = H - fs * 2.2f;
        Paint bg = new Paint(); bg.setColor(0x9E000000);
        g.drawRect(x, y, x + w + pad * 2, y + fs * 1.7f, bg);
        Paint.FontMetrics fm = t.getFontMetrics();
        g.drawText(stamp, x + pad, y + fs * .86f - (fm.ascent + fm.descent) / 2, t);
    }

    /** Overlay that redraws only when the set of visible markups (or the stamp minute) changes. */
    static final class MarkOverlay extends BitmapOverlay {
        final List<Ann> anns; final int W, H; final double t0; final long startMs;
        final String unit, corner, stampFmt; final boolean logo, dateOn;
        Bitmap bmp; String key = null; Double firstPts = null;

        MarkOverlay(List<Ann> anns, int W, int H, double t0, long startMs, String unit, String corner, boolean logo, boolean dateOn, String stampFmt) {
            this.anns = anns; this.W = W; this.H = H; this.t0 = t0; this.startMs = startMs;
            this.unit = unit; this.corner = corner; this.logo = logo; this.dateOn = dateOn; this.stampFmt = stampFmt;
        }

        @Override public Bitmap getBitmap(long presentationTimeUs) {
            double pts = presentationTimeUs / 1e6;
            if (firstPts == null) firstPts = pts;
            // timestamps may start at 0 after clipping, or keep the source time; handle both
            double t = firstPts < t0 - 0.2 ? pts + t0 : pts;
            StringBuilder k = new StringBuilder();
            for (int i = 0; i < anns.size(); i++) { Ann a = anns.get(i); if (t >= a.t0 - 1e-3 && t <= a.t1 + 1e-3) k.append(i).append(','); }
            String stamp = stampFmt;
            if (dateOn && startMs > 0) {
                String when = new SimpleDateFormat("MMM d, yyyy h:mm a", Locale.US).format(new Date(startMs + (long) (t * 1000)));
                stamp = stampFmt.replace("{time}", when);
            } else stamp = stampFmt.replace("  ·  {time}", "").replace("{time}", "");
            k.append('|').append(stamp);
            String nk = k.toString();
            if (bmp == null || !nk.equals(key)) {
                if (bmp == null) bmp = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
                bmp.eraseColor(Color.TRANSPARENT);
                Canvas g = new Canvas(bmp);
                for (Ann a : anns) if (t >= a.t0 - 1e-3 && t <= a.t1 + 1e-3) draw(g, a, W, H);
                stampAndMark(g, W, H, stamp, corner, logo);
                key = nk;
            }
            return bmp;
        }
    }

    /** A 720p H.264 copy for smooth playback when the tablet's web player can't show the original (HEVC, HDR, .mov). */
    static void proxy(Context ctx, Uri uri, File out, Done done) {
        try {
            out.getParentFile().mkdirs();
            EditedMediaItem edited = new EditedMediaItem.Builder(MediaItem.fromUri(uri))
                    .setEffects(new Effects(ImmutableList.of(), ImmutableList.of(Presentation.createForHeight(720))))
                    .build();
            Composition comp = new Composition.Builder(new EditedMediaItemSequence(edited))
                    .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
                    .build();
            Transformer tr = new Transformer.Builder(ctx)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .addListener(new Transformer.Listener() {
                        @Override public void onCompleted(Composition c, ExportResult r) { done.ok(out); }
                        @Override public void onError(Composition c, ExportResult r, ExportException e) { done.fail(e.getMessage() == null ? "Could not convert" : e.getMessage()); }
                    })
                    .build();
            tr.start(comp, out.getAbsolutePath());
            Handler h = new Handler(Looper.getMainLooper());
            ProgressHolder ph = new ProgressHolder();
            h.postDelayed(new Runnable() {
                @Override public void run() {
                    int state = tr.getProgress(ph);
                    if (state == Transformer.PROGRESS_STATE_NOT_STARTED) return;
                    if (state == Transformer.PROGRESS_STATE_AVAILABLE) done.progress(ph.progress);
                    h.postDelayed(this, 700);
                }
            }, 700);
        } catch (Exception e) {
            done.fail(e.getMessage() == null ? e.toString() : e.getMessage());
        }
    }

    /**
     * job: {uri, t0, t1, width, height, fps, anns[], unit, startMs, corner, logo, dateOn, stamp ("... {time}")}
     * Must be called on the main thread (Transformer needs a Looper).
     */
    static void export(Context ctx, JSONObject job, File out, Done done) {
        try {
            double t0 = job.getDouble("t0"), t1 = job.getDouble("t1");
            int W = job.optInt("width", 1920), H = job.optInt("height", 1080);
            if (W <= 0 || H <= 0) { W = 1920; H = 1080; }
            out.getParentFile().mkdirs();
            MediaItem item = new MediaItem.Builder()
                    .setUri(Uri.parse(job.getString("uri")))
                    .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                            .setStartPositionMs((long) (t0 * 1000)).setEndPositionMs((long) (t1 * 1000)).build())
                    .build();
            MarkOverlay overlay = new MarkOverlay(parse(job.optJSONArray("anns")), W, H, t0, job.optLong("startMs"),
                    job.optString("unit"), job.optString("corner", "tr"), job.optBoolean("logo", true), job.optBoolean("dateOn", true), job.optString("stamp"));
            ImmutableList<TextureOverlay> overlays = ImmutableList.of(overlay);
            EditedMediaItem edited = new EditedMediaItem.Builder(item)
                    .setEffects(new Effects(ImmutableList.of(), ImmutableList.of(new OverlayEffect(overlays))))
                    .build();
            Composition comp = new Composition.Builder(new EditedMediaItemSequence(edited))
                    .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
                    .build();
            double fps = job.optDouble("fps", 30);
            if (fps <= 1) fps = 30;
            int bitrate = (int) Math.min(80_000_000L, Math.max(12_000_000L, (long) (W * (long) H * fps * 0.14)));
            Transformer tr = new Transformer.Builder(ctx)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setEncoderFactory(new DefaultEncoderFactory.Builder(ctx)
                            .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                            .build())
                    .addListener(new Transformer.Listener() {
                        @Override public void onCompleted(Composition c, ExportResult r) { done.ok(out); }
                        @Override public void onError(Composition c, ExportResult r, ExportException e) { done.fail(e.getMessage() == null ? "Export failed" : e.getMessage()); }
                    })
                    .build();
            tr.start(comp, out.getAbsolutePath());
            Handler h = new Handler(Looper.getMainLooper());
            ProgressHolder ph = new ProgressHolder();
            h.postDelayed(new Runnable() {
                @Override public void run() {
                    int state = tr.getProgress(ph);
                    if (state == Transformer.PROGRESS_STATE_NOT_STARTED) return;
                    if (state == Transformer.PROGRESS_STATE_AVAILABLE) done.progress(ph.progress);
                    h.postDelayed(this, 700);
                }
            }, 700);
        } catch (Exception e) {
            done.fail(e.getMessage() == null ? e.toString() : e.getMessage());
        }
    }
}
