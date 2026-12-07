package com.strickland.framegrabber;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.pdf.PdfDocument;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.EnumMap;
import java.util.Map;

/** Builds the per-unit pre-existing conditions report and the printable QR unit cards. */
public final class Pdfs {
    private Pdfs() {}

    private static final int W = 612, H = 792, M = 40; // US Letter in points

    static TextPaint tp(float size, boolean bold, int color) {
        TextPaint p = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        p.setTextSize(size);
        p.setColor(color);
        p.setTypeface(Typeface.create(Typeface.SANS_SERIF, bold ? Typeface.BOLD : Typeface.NORMAL));
        return p;
    }

    /** Draws wrapped text and returns its height. */
    static float text(Canvas c, String s, TextPaint p, float x, float y, int width) {
        if (s == null || s.isEmpty()) return 0;
        StaticLayout l = StaticLayout.Builder.obtain(s, 0, s.length(), p, width)
                .setAlignment(Layout.Alignment.ALIGN_NORMAL).setLineSpacing(0, 1.1f).build();
        c.save();
        c.translate(x, y);
        l.draw(c);
        c.restore();
        return l.getHeight();
    }

    static Bitmap load(File f, int maxSide) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getAbsolutePath(), o);
        int s = 1;
        while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= maxSide) s *= 2;
        BitmapFactory.Options d = new BitmapFactory.Options();
        d.inSampleSize = s;
        return BitmapFactory.decodeFile(f.getAbsolutePath(), d);
    }

    static void header(Canvas c, String left, int pageNo) {
        TextPaint small = tp(9, false, 0xFF555555);
        c.drawText(left, M, M, small);
        String pg = "p" + pageNo;
        c.drawText(pg, W - M - small.measureText(pg), M, small);
        Paint line = new Paint();
        line.setColor(0xFF999999);
        line.setStrokeWidth(0.5f);
        c.drawLine(M, M + 6, W - M, M + 6, line);
    }

    public static File unitReport(File filesDir, JSONObject j) throws Exception {
        String unit = j.optString("unit");
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        File out = new File(dir, "Unit" + unit + "_PreExisting.pdf");
        PdfDocument doc = new PdfDocument();
        int pageNo = 1;

        // Cover
        PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
        Canvas c = page.getCanvas();
        TextPaint ink = tp(11, false, Color.BLACK);
        TextPaint inkB = tp(13, true, Color.BLACK);
        TextPaint mute = tp(10, false, 0xFF555555);
        c.drawText(j.optString("company", "DR Building and Restoration"), M, M + 4, inkB);
        Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
        box.setStyle(Paint.Style.STROKE);
        box.setStrokeWidth(1.5f);
        c.drawRect(W - M - 30, M - 12, W - M, M + 8, box);
        TextPaint dr = tp(12, true, Color.BLACK);
        c.drawText("DR", W - M - 15 - dr.measureText("DR") / 2, M + 3, dr);
        Paint rule = new Paint();
        rule.setStrokeWidth(1.5f);
        c.drawLine(M, M + 14, W - M, M + 14, rule);
        float y = M + 50;
        c.drawText("Pre-existing conditions", M, y, tp(24, true, Color.BLACK));
        y += 30;
        c.drawText("Unit " + unit, M, y, tp(20, true, Color.BLACK));
        y += 18;
        y += text(c, j.optString("address"), mute, M, y, W - 2 * M) + 14;
        String[][] rows = {
                {"Stack / floor", j.optString("stack") + " / " + j.optString("floor")},
                {"Inspected", j.optString("date")},
                {"Inspector", j.optString("inspector")},
                {"Photos / clips", j.optJSONArray("photos") == null ? "0" : j.optJSONArray("photos").length() + " / " + (j.optJSONArray("clips") == null ? 0 : j.optJSONArray("clips").length())},
        };
        // 3D view of the building with this unit picked out, beside the details
        File model = j.optString("model").isEmpty() ? null : new File(filesDir, j.optString("model"));
        if (model != null && model.isFile()) {
            Bitmap mb = load(model, 1200);
            if (mb != null) {
                float bw = 250, bh = Math.min(170, bw * mb.getHeight() / (float) mb.getWidth());
                RectF dst = new RectF(W - M - bw, y - 12, W - M, y - 12 + bh);
                c.drawBitmap(mb, new Rect(0, 0, mb.getWidth(), mb.getHeight()), dst, new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG));
                mb.recycle();
            }
        }
        for (String[] r : rows) {
            c.drawText(r[0], M, y, mute);
            c.drawText(r[1], M + 110, y, ink);
            y += 16;
        }
        y += 16;
        if (model != null && model.isFile()) y = Math.max(y, M + 50 + 30 + 18 + 190);
        String summary = j.optString("summary");
        if (!summary.isEmpty()) {
            c.drawText("Summary", M, y, inkB);
            y += 8;
            y += text(c, summary, ink, M, y, W - 2 * M) + 16;
        }
        org.json.JSONArray ops = j.optJSONArray("openings");
        if (ops != null && ops.length() > 0) {
            c.drawText("Shutters, screens and doors", M, y, inkB);
            y += 8;
            for (int i = 0; i < ops.length(); i++) y += text(c, "\u2022 " + ops.optString(i), ink, M, y, W - 2 * M) + 4;
            y += 12;
        }
        c.drawText("Damage summary", M, y, inkB);
        y += 8;
        Paint thin = new Paint();
        thin.setColor(0xFF999999);
        thin.setStrokeWidth(0.5f);
        c.drawLine(M, y, W - M, y, thin);
        y += 14;
        JSONArray callouts = j.optJSONArray("callouts");
        if (callouts == null || callouts.length() == 0) {
            c.drawText("No numbered callouts were marked.", M, y, mute);
            y += 16;
        } else {
            for (int i = 0; i < callouts.length(); i++) {
                JSONObject co = callouts.getJSONObject(i);
                if (y > H - M - 30) {
                    doc.finishPage(page);
                    pageNo++;
                    page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
                    c = page.getCanvas();
                    header(c, "Unit " + unit + " · Damage summary (continued)", pageNo);
                    y = M + 30;
                }
                c.drawText(String.valueOf(co.optInt("n")), M, y, inkB);
                float hgt = text(c, co.optString("desc", "(no description)"), ink, M + 28, y - 10, W - 2 * M - 90);
                c.drawText(co.optString("ref"), W - M - 50, y, mute);
                y += Math.max(16, hgt + 6);
            }
        }
        JSONArray clips = j.optJSONArray("clips");
        if (clips != null && clips.length() > 0) {
            y += 12;
            c.drawText("Video clips", M, y, inkB);
            y += 16;
            for (int i = 0; i < clips.length() && y < H - M; i++) {
                JSONObject cl = clips.getJSONObject(i);
                y += text(c, cl.optString("name") + "  ·  " + cl.optString("range") + (cl.optString("note").isEmpty() ? "" : "  ·  " + cl.optString("note")), ink, M, y - 10, W - 2 * M) + 6;
            }
        }
        doc.finishPage(page);

        // Photos, two per page
        JSONArray photos = j.optJSONArray("photos");
        if (photos != null) {
            int slotH = (H - 2 * M - 30) / 2;
            for (int i = 0; i < photos.length(); i += 2) {
                pageNo++;
                page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
                c = page.getCanvas();
                header(c, "Unit " + unit + " · Pre-existing conditions", pageNo);
                for (int k = 0; k < 2 && i + k < photos.length(); k++) {
                    JSONObject p = photos.getJSONObject(i + k);
                    float top = M + 20 + k * (slotH + 10);
                    File f = new File(filesDir, p.optString("file"));
                    float imgBottom = top;
                    if (f.isFile()) {
                        Bitmap b = load(f, 1600);
                        if (b != null) {
                            float maxW = W - 2 * M, maxH = slotH - 70;
                            float s = Math.min(maxW / b.getWidth(), maxH / b.getHeight());
                            float dw = b.getWidth() * s, dh = b.getHeight() * s;
                            RectF dst = new RectF(M, top, M + dw, top + dh);
                            Paint bp = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                            c.drawBitmap(b, new Rect(0, 0, b.getWidth(), b.getHeight()), dst, bp);
                            imgBottom = top + dh;
                            b.recycle();
                        }
                    }
                    float ty = imgBottom + 16;
                    c.drawText(p.optString("title"), M, ty, inkB);
                    ty += 4;
                    ty += text(c, p.optString("sub"), mute, M, ty, W - 2 * M) + 2;
                    text(c, p.optString("note"), ink, M, ty, W - 2 * M);
                }
                doc.finishPage(page);
            }
        }
        JSONArray sigs = j.optJSONArray("signatures");
        if (sigs != null && sigs.length() > 0) signatures(doc, filesDir, sigs, "Unit " + unit + " · Pre-existing conditions", ++pageNo);
        try (FileOutputStream fos = new FileOutputStream(out)) {
            doc.writeTo(fos);
        }
        doc.close();
        return out;
    }

    /** Printable QR unit cards, 2 x 4 per page. Payload LAPALMA:UNIT:406 */
    public static File qrSheet(File filesDir, JSONArray units, String title) throws Exception {
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        File out = new File(dir, "Unit_QR_cards.pdf");
        PdfDocument doc = new PdfDocument();
        int cols = 2, rows = 4;
        float cw = (W - 2 * M) / (float) cols, ch = (H - 2 * M) / (float) rows;
        QRCodeWriter writer = new QRCodeWriter();
        Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
        hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.H);
        hints.put(EncodeHintType.MARGIN, 1);
        Paint black = new Paint();
        black.setColor(Color.BLACK);
        Paint dash = new Paint();
        dash.setStyle(Paint.Style.STROKE);
        dash.setColor(0xFFAAAAAA);
        dash.setStrokeWidth(0.5f);
        dash.setPathEffect(new android.graphics.DashPathEffect(new float[]{4, 4}, 0));
        TextPaint big = tp(30, true, Color.BLACK);
        TextPaint sub = tp(11, false, 0xFF333333);
        int per = cols * rows;
        for (int i = 0; i < units.length(); i += per) {
            PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, i / per + 1).create());
            Canvas c = page.getCanvas();
            for (int k = 0; k < per && i + k < units.length(); k++) {
                JSONObject u = units.getJSONObject(i + k);
                float x = M + (k % cols) * cw, y = M + (k / cols) * ch;
                c.drawRect(x + 4, y + 4, x + cw - 4, y + ch - 4, dash);
                int qs = (int) (ch - 40);
                BitMatrix m = writer.encode("LAPALMA:UNIT:" + u.optString("unit"), BarcodeFormat.QR_CODE, 64, 64, hints);
                float cell = qs / (float) m.getWidth();
                float qx = x + 14, qy = y + 20;
                for (int yy = 0; yy < m.getHeight(); yy++)
                    for (int xx = 0; xx < m.getWidth(); xx++)
                        if (m.get(xx, yy)) c.drawRect(qx + xx * cell, qy + yy * cell, qx + (xx + 1) * cell + 0.3f, qy + (yy + 1) * cell + 0.3f, black);
                float tx = qx + qs + 12;
                c.drawText("UNIT", tx, y + 50, sub);
                c.drawText(u.optString("unit"), tx, y + 84, big);
                c.drawText("Stack " + u.optString("stack") + " · Floor " + u.optString("floor"), tx, y + 104, sub);
                c.drawText(title, tx, y + 120, sub);
            }
            doc.finishPage(page);
        }
        try (FileOutputStream fos = new FileOutputStream(out)) {
            doc.writeTo(fos);
        }
        doc.close();
        return out;
    }

    /** A last page with the signatures taken on the tablet: [{file, line}]. */
    private static void signatures(PdfDocument doc, File filesDir, JSONArray sigs, String title, int pageNo) {
        PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
        Canvas c = page.getCanvas();
        header(c, title, pageNo);
        Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG); ink.setTextSize(11); ink.setColor(0xff222222);
        Paint head = new Paint(Paint.ANTI_ALIAS_FLAG); head.setTextSize(15); head.setFakeBoldText(true); head.setColor(0xff111111);
        Paint rule = new Paint(); rule.setColor(0xff999999); rule.setStrokeWidth(0.8f);
        float y = M + 44;
        c.drawText("Signatures", M, y, head);
        y += 18;
        for (int i = 0; i < sigs.length() && y < H - M - 110; i++) {
            JSONObject g = sigs.optJSONObject(i);
            if (g == null) continue;
            File f = new File(filesDir, g.optString("file"));
            Bitmap b = f.isFile() ? load(f, 900) : null;
            float h = 80;
            if (b != null) {
                float s = Math.min(260f / b.getWidth(), h / b.getHeight());
                c.drawBitmap(b, new Rect(0, 0, b.getWidth(), b.getHeight()), new RectF(M, y, M + b.getWidth() * s, y + b.getHeight() * s), new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG));
            }
            y += h + 4;
            c.drawLine(M, y, M + 300, y, rule);
            y += 14;
            c.drawText(g.optString("line"), M, y, ink);
            y += 30;
        }
        doc.finishPage(page);
    }
}
