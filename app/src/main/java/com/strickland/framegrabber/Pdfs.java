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

    static StaticLayout lay(String s, TextPaint p, int width) {
        return StaticLayout.Builder.obtain(s == null ? "" : s, 0, s == null ? 0 : s.length(), p, Math.max(10, width))
                .setAlignment(Layout.Alignment.ALIGN_NORMAL).setLineSpacing(0, 1.1f).build();
    }
    static void draw(Canvas c, StaticLayout l, float x, float y) { c.save(); c.translate(x, y); l.draw(c); c.restore(); }
    static int color(String hex, int fallback) { try { return hex == null || hex.isEmpty() ? fallback : Color.parseColor(hex); } catch (Exception e) { return fallback; } }

    /** A numbered finding badge in its status colour (orange pre-existing, red during work, green repaired, blue reference). */
    static void badge(Canvas c, float cx, float cy, int n, String hex) {
        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setColor(color(hex, 0xFFF29A1F));
        c.drawCircle(cx, cy, 7.5f, f);
        TextPaint t = tp(8.5f, true, Color.WHITE);
        String s = String.valueOf(n);
        c.drawText(s, cx - t.measureText(s) / 2, cy + 3, t);
    }

    /** Keeps a running y and starts a new page (with the header) when a block would not fit. */
    static final class Pager {
        final PdfDocument doc; PdfDocument.Page page; Canvas c; float y; int pageNo; final String title;
        Pager(PdfDocument doc, PdfDocument.Page page, Canvas c, float y, int pageNo, String title) { this.doc = doc; this.page = page; this.c = c; this.y = y; this.pageNo = pageNo; this.title = title; }
        /** True when it had to start a new page. */
        boolean need(float h) {
            if (y + h <= H - M) return false;
            doc.finishPage(page);
            pageNo++;
            page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
            c = page.getCanvas();
            header(c, title, pageNo);
            y = M + 30;
            return true;
        }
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
        // pages that run on: a new page with a header when the next block would not fit
        final Pager pg = new Pager(doc, page, c, y, pageNo, "Unit " + unit + " · Pre-existing conditions");

        // what was checked: every element, found or fine, so nothing reads as skipped
        JSONArray checked = j.optJSONArray("checked");
        if (checked != null && checked.length() > 0) {
            pg.need(40);
            pg.c.drawText("What was checked", M, pg.y, inkB);
            pg.y += 8;
            float c1 = M, c2 = M + 150, c3 = W - M - 52;
            TextPaint th = tp(9.5f, true, 0xFF333333), td = tp(9.5f, false, Color.BLACK);
            Paint hl = new Paint(); hl.setColor(0xFFF0EEE9);
            pg.c.drawRect(M, pg.y, W - M, pg.y + 16, hl);
            pg.c.drawText("Element", c1 + 4, pg.y + 11, th); pg.c.drawText("Condition", c2 + 4, pg.y + 11, th); pg.c.drawText("Photos", c3 + 4, pg.y + 11, th);
            pg.y += 16;
            Paint grid = new Paint(); grid.setColor(0xFFBBBBBB); grid.setStrokeWidth(.5f);
            for (int i = 0; i < checked.length(); i++) {
                JSONObject r = checked.getJSONObject(i);
                StaticLayout le = lay(r.optString("el"), td, (int) (c2 - c1 - 8)), lc = lay(r.optString("cond"), td, (int) (c3 - c2 - 8));
                float h = Math.max(le.getHeight(), lc.getHeight()) + 6;
                if (pg.need(h + 2)) { pg.c.drawText("What was checked (continued)", M, pg.y, inkB); pg.y += 8; }
                draw(pg.c, le, c1 + 4, pg.y + 3); draw(pg.c, lc, c2 + 4, pg.y + 3);
                pg.c.drawText(r.optString("photos"), c3 + 4, pg.y + 12, td);
                pg.c.drawLine(M, pg.y + h, W - M, pg.y + h, grid);
                pg.y += h;
            }
            pg.y += 18;
        }

        pg.need(40);
        pg.c.drawText("Findings", M, pg.y, inkB);
        pg.y += 8;
        Paint thin = new Paint();
        thin.setColor(0xFF999999);
        thin.setStrokeWidth(0.5f);
        pg.c.drawLine(M, pg.y, W - M, pg.y, thin);
        pg.y += 16;
        JSONArray callouts = j.optJSONArray("callouts");
        if (callouts == null || callouts.length() == 0) {
            pg.c.drawText("No numbered findings were marked.", M, pg.y, mute);
            pg.y += 16;
        } else {
            for (int i = 0; i < callouts.length(); i++) {
                JSONObject co = callouts.getJSONObject(i);
                StaticLayout l = lay(co.optString("desc", "(no description)"), ink, W - 2 * M - 90);
                if (pg.need(Math.max(18, l.getHeight() + 6))) { pg.c.drawText("Findings (continued)", M, pg.y, inkB); pg.y += 16; }
                badge(pg.c, M + 8, pg.y - 4, co.optInt("n"), co.optString("color"));
                draw(pg.c, l, M + 24, pg.y - 10);
                pg.c.drawText(co.optString("ref"), W - M - 50, pg.y, mute);
                pg.y += Math.max(18, l.getHeight() + 6);
            }
        }
        JSONArray legend = j.optJSONArray("legend");
        if (legend != null && legend.length() > 0) {
            pg.need(18);
            float lx = M;
            TextPaint lp = tp(8.5f, false, 0xFF444444);
            for (int i = 0; i < legend.length(); i++) {
                JSONObject le = legend.getJSONObject(i);
                Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG); dot.setColor(color(le.optString("color"), 0xFFF29A1F));
                pg.c.drawCircle(lx + 4, pg.y - 3, 4, dot);
                pg.c.drawText(le.optString("label"), lx + 11, pg.y, lp);
                lx += 18 + lp.measureText(le.optString("label"));
            }
            pg.y += 14;
        }
        JSONArray clips = j.optJSONArray("clips");
        if (clips != null && clips.length() > 0) {
            pg.y += 12;
            pg.need(30);
            pg.c.drawText("Video clips", M, pg.y, inkB);
            pg.y += 16;
            for (int i = 0; i < clips.length(); i++) {
                JSONObject cl = clips.getJSONObject(i);
                StaticLayout l = lay(cl.optString("name") + "  ·  " + cl.optString("range") + (cl.optString("note").isEmpty() ? "" : "  ·  " + cl.optString("note")), ink, W - 2 * M);
                pg.need(l.getHeight() + 6);
                draw(pg.c, l, M, pg.y - 10);
                pg.y += l.getHeight() + 6;
            }
        }
        page = pg.page; c = pg.c; pageNo = pg.pageNo;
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
                    JSONArray fs = p.optJSONArray("findings");
                    String note = p.optString("note");
                    boolean noteIsFinding = false;
                    if (fs != null) for (int q = 0; q < fs.length(); q++) if (note.equals(fs.getJSONObject(q).optString("text"))) noteIsFinding = true;
                    if (!noteIsFinding) ty += text(c, note, ink, M, ty, W - 2 * M) + 3;
                    float limit = top + slotH - 4;
                    if (fs != null) for (int q = 0; q < fs.length() && ty < limit - 10; q++) {
                        JSONObject fo = fs.getJSONObject(q);
                        badge(c, M + 7, ty + 6, fo.optInt("n"), fo.optString("color"));
                        ty += Math.max(14, text(c, fo.optString("text"), ink, M + 20, ty, W - 2 * M - 20)) + 2;
                    }
                }
                doc.finishPage(page);
            }
        }
        // statement, inspector, and the original files with their fingerprints
        String statement = j.optString("statement");
        JSONArray files = j.optJSONArray("files");
        if (!statement.isEmpty() || (files != null && files.length() > 0)) {
            pageNo++;
            page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
            Pager fp = new Pager(doc, page, page.getCanvas(), M + 30, pageNo, "Unit " + unit + " · Pre-existing conditions");
            header(fp.c, fp.title, pageNo);
            if (!statement.isEmpty()) {
                fp.c.drawText("Statement", M, fp.y, inkB);
                fp.y += 8;
                fp.y += text(fp.c, statement, ink, M, fp.y, W - 2 * M) + 14;
                fp.c.drawText("Inspector: " + j.optString("inspector") + "  ·  " + j.optString("company", "DR Building and Restoration") + "  ·  " + j.optString("date"), M, fp.y, ink);
                fp.y += 28;
            }
            if (files != null && files.length() > 0) {
                fp.c.drawText("Original files", M, fp.y, inkB);
                fp.y += 8;
                fp.y += text(fp.c, "Each file's SHA-256 fingerprint was recorded by the tablet when the file was first read. Running SHA-256 on the original again gives the same value if it is unchanged. Marked photos are made from these unmarked frames; the drawing is kept separately.", mute, M, fp.y, W - 2 * M) + 8;
                TextPaint fb = tp(9, true, Color.BLACK), fm = tp(7.5f, false, 0xFF333333);
                for (int i = 0; i < files.length(); i++) {
                    JSONObject f = files.getJSONObject(i);
                    if (fp.need(34)) { fp.c.drawText("Original files (continued)", M, fp.y, inkB); fp.y += 14; }
                    long sz = f.optLong("size");
                    fp.c.drawText(f.optString("name") + "   " + f.optString("what") + (f.optString("when").isEmpty() ? "" : "   " + f.optString("when"))
                            + (sz > 0 ? "   " + String.format(java.util.Locale.US, sz > 1 << 20 ? "%.1f MB" : "%.0f KB", sz > 1 << 20 ? sz / 1048576.0 : sz / 1024.0) : "")
                            + (f.optInt("changes") > 0 ? "   " + f.optInt("changes") + " changes logged" : ""), M, fp.y, fb);
                    fp.y += 11;
                    String sha = f.optString("sha");
                    fp.c.drawText(sha.isEmpty() ? "fingerprint not recorded yet" : "SHA-256 " + sha, M, fp.y, fm);
                    fp.y += 16;
                }
            }
            doc.finishPage(fp.page);
            pageNo = fp.pageNo;
        }
        JSONArray sigs = j.optJSONArray("signatures");
        if (sigs != null && sigs.length() > 0) signatures(doc, filesDir, sigs, "Unit " + unit + " · Pre-existing conditions", ++pageNo);
        try (FileOutputStream fos = new FileOutputStream(out)) {
            doc.writeTo(fos);
        }
        doc.close();
        return out;
    }

    /** Printable QR cards, 3 x 5 per page, one per drop and unit. Payload LAPALMA:UNIT:408:D6 (unit 408 on drop 6). */
    public static File qrSheet(File filesDir, JSONArray units, String title) throws Exception {
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        File out = new File(dir, "Unit_QR_cards.pdf");
        PdfDocument doc = new PdfDocument();
        // 10 cards a page (2 x 5), each 3.5 wide x 2 high (business card size), code about 1.6 in. Print at actual size (100%), cut on the dashes.
        int cols = 2, rows = 5;
        float cw = 3.5f * 72, ch = 2f * 72; // exactly 3.5 x 2 in (Daniel, 12/11)
        float mx = (W - cols * cw) / 2, my = (H - rows * ch) / 2;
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
        TextPaint big = tp(28, true, Color.BLACK);
        TextPaint sub = tp(9, false, 0xFF333333);
        TextPaint tiny = tp(7, false, 0xFF666666);
        int per = cols * rows;
        for (int i = 0; i < units.length(); i += per) {
            PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, i / per + 1).create());
            Canvas c = page.getCanvas();
            int onPage = Math.min(per, units.length() - i);
            // cut lines once per grid line (no doubled edges)
            int usedRows = (onPage + cols - 1) / cols;
            for (int r = 0; r <= usedRows; r++) c.drawLine(mx, my + r * ch, W - mx, my + r * ch, dash);
            for (int k = 0; k <= cols; k++) c.drawLine(mx + k * cw, my, mx + k * cw, my + usedRows * ch, dash);
            for (int k = 0; k < onPage; k++) {
                JSONObject u = units.getJSONObject(i + k);
                float x = mx + (k % cols) * cw, y = my + (k / cols) * ch;
                int qs = (int) (ch - 30);
                String drop = u.optString("drop");
                BitMatrix m = writer.encode("LAPALMA:UNIT:" + u.optString("unit") + (drop.isEmpty() ? "" : ":D" + drop), BarcodeFormat.QR_CODE, 64, 64, hints);
                float cell = qs / (float) m.getWidth();
                float qx = x + 8, qy = y + 10;
                for (int yy = 0; yy < m.getHeight(); yy++)
                    for (int xx = 0; xx < m.getWidth(); xx++)
                        if (m.get(xx, yy)) c.drawRect(qx + xx * cell, qy + yy * cell, qx + (xx + 1) * cell + 0.3f, qy + (yy + 1) * cell + 0.3f, black);
                float tx = qx + qs + 6, room = x + cw - tx - 5;
                c.drawText("UNIT", tx, y + 30, sub);
                c.drawText(u.optString("unit"), tx, y + 58, big);
                if (!drop.isEmpty()) {
                    // the same words as the blue mark on the wall: D6 / 4 / A
                    String mark = "D" + drop + " / " + u.optString("floor") + (u.optString("letter").isEmpty() ? "" : " / " + u.optString("letter"));
                    TextPaint mk = tp(12, true, Color.BLACK);
                    while (mk.measureText(mark) > room && mk.getTextSize() > 7) mk.setTextSize(mk.getTextSize() - 0.5f);
                    c.drawText(mark, tx, y + 76, mk);
                    c.drawText("Drop " + drop, tx, y + 92, sub);
                    c.drawText("Stack " + u.optString("stack"), tx, y + 104, sub);
                } else {
                    c.drawText("Stack " + u.optString("stack"), tx, y + 80, sub);
                    c.drawText("Floor " + u.optString("floor"), tx, y + 92, sub);
                }
                c.drawText(title + " · hold near the lens at the start", x + 8, y + ch - 8, tiny);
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
