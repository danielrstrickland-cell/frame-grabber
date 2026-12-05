package com.strickland.framegrabber;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.pdf.PdfDocument;
import android.text.TextPaint;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;

/** As-built repair reports and to-scale elevation drawings per drop. Data comes ready-made from the page. */
final class AsBuilt {
    private AsBuilt() {}

    private static final int W = 612, H = 792, M = 40;

    private static int color(String hex, int def) {
        try { return Color.parseColor(hex); } catch (Exception e) { return def; }
    }

    private static String safe(String s) { return s.replaceAll("[^A-Za-z0-9 ._-]", "").trim().replace(' ', '_'); }

    /**
     * j: {title, scope, company, address, date, inspector, stages[], totals[{type,unit,qty,count}],
     *     repairs[{no, code, type, where, stage, color, dates[[name,date]], size, notes, photos{before[],during[],after[]}}]}
     */
    static File report(File filesDir, JSONObject j) throws Exception {
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        File out = new File(dir, "AsBuilt_" + safe(j.optString("scope", "repairs")) + ".pdf");
        PdfDocument doc = new PdfDocument();
        int pageNo = 1;
        PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
        Canvas c = page.getCanvas();
        TextPaint ink = Pdfs.tp(10, false, Color.BLACK), inkB = Pdfs.tp(12, true, Color.BLACK), mute = Pdfs.tp(9, false, 0xFF555555);
        Paint rule = new Paint();
        rule.setStrokeWidth(1.5f);
        Paint thin = new Paint();
        thin.setColor(0xFF999999);
        thin.setStrokeWidth(0.5f);
        c.drawText(j.optString("company", "DR Building and Restoration"), M, M + 4, inkB);
        drBox(c);
        c.drawLine(M, M + 14, W - M, M + 14, rule);
        float y = M + 50;
        c.drawText("As-built repairs", M, y, Pdfs.tp(24, true, Color.BLACK));
        y += 28;
        c.drawText(j.optString("title"), M, y, Pdfs.tp(16, true, Color.BLACK));
        y += 16;
        y += Pdfs.text(c, j.optString("address"), mute, M, y, W - 2 * M) + 10;
        String[][] rows = {{"Date", j.optString("date")}, {"Prepared by", j.optString("inspector")}, {"Repairs", String.valueOf(j.optJSONArray("repairs") == null ? 0 : j.optJSONArray("repairs").length())}};
        for (String[] r : rows) { c.drawText(r[0], M, y, mute); c.drawText(r[1], M + 100, y, ink); y += 15; }

        // stage counts
        JSONArray reps = j.optJSONArray("repairs");
        JSONArray stages = j.optJSONArray("stages");
        if (stages != null && reps != null) {
            y += 10;
            c.drawText("Where they stand", M, y, inkB);
            y += 6;
            c.drawLine(M, y, W - M, y, thin);
            y += 14;
            float x = M;
            for (int s = 0; s < stages.length(); s++) {
                int n = 0;
                for (int i = 0; i < reps.length(); i++) if (stages.getString(s).equals(reps.getJSONObject(i).optString("stage"))) n++;
                c.drawText(stages.getString(s) + "  " + n, x, y, ink);
                x += (W - 2 * M) / (float) stages.length();
            }
            y += 18;
        }
        // quantity totals
        JSONArray totals = j.optJSONArray("totals");
        if (totals != null && totals.length() > 0) {
            y += 8;
            c.drawText("Quantities", M, y, inkB);
            y += 6;
            c.drawLine(M, y, W - M, y, thin);
            y += 14;
            c.drawText("Repair type", M, y, mute);
            c.drawText("Count", M + 330, y, mute);
            c.drawText("Quantity", M + 400, y, mute);
            y += 14;
            for (int i = 0; i < totals.length(); i++) {
                if (y > H - M - 20) break;
                JSONObject t = totals.getJSONObject(i);
                Pdfs.text(c, t.optString("type"), ink, M, y - 10, 320);
                c.drawText(String.valueOf(t.optInt("count")), M + 330, y, ink);
                c.drawText(t.optString("qty") + " " + t.optString("unit"), M + 400, y, ink);
                y += 15;
            }
        }
        doc.finishPage(page);

        // one block per repair, three photos across
        if (reps != null) {
            float blockH = 230;
            y = H;
            boolean open = false;
            for (int i = 0; i < reps.length(); i++) {
                JSONObject r = reps.getJSONObject(i);
                if (y + blockH > H - M) {
                    if (open) doc.finishPage(page);
                    open = true;
                    pageNo++;
                    page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, pageNo).create());
                    c = page.getCanvas();
                    Pdfs.header(c, j.optString("title") + " · As-built repairs", pageNo);
                    y = M + 24;
                }
                Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
                dot.setColor(color(r.optString("color"), 0xFF888780));
                c.drawCircle(M + 6, y + 6, 6, dot);
                c.drawText(r.optString("no") + "  " + r.optString("type") + (r.optString("code").isEmpty() ? "" : "  (" + r.optString("code") + ")"), M + 18, y + 10, inkB);
                String st = r.optString("stage");
                c.drawText(st, W - M - inkB.measureText(st), y + 10, inkB);
                float ty = y + 18;
                ty += Pdfs.text(c, r.optString("where"), mute, M, ty, W - 2 * M) + 2;
                ty += Pdfs.text(c, r.optString("size"), ink, M, ty, W - 2 * M) + 2;
                JSONArray dates = r.optJSONArray("dates");
                if (dates != null && dates.length() > 0) {
                    StringBuilder sb = new StringBuilder();
                    for (int d = 0; d < dates.length(); d++) {
                        JSONArray p = dates.getJSONArray(d);
                        if (sb.length() > 0) sb.append("   ");
                        sb.append(p.optString(0)).append(" ").append(p.optString(1));
                    }
                    ty += Pdfs.text(c, sb.toString(), mute, M, ty, W - 2 * M) + 2;
                }
                if (!r.optString("notes").isEmpty()) ty += Pdfs.text(c, r.optString("notes"), ink, M, ty, W - 2 * M) + 2;
                // photos
                JSONObject ph = r.optJSONObject("photos");
                String[] kinds = {"before", "during", "after"};
                float pw = (W - 2 * M - 20) / 3f, phH = Math.max(60, y + blockH - 18 - ty - 4);
                for (int k = 0; k < 3; k++) {
                    float px = M + k * (pw + 10);
                    JSONArray list = ph == null ? null : ph.optJSONArray(kinds[k]);
                    Paint frame = new Paint();
                    frame.setStyle(Paint.Style.STROKE);
                    frame.setColor(0xFFBBBBBB);
                    frame.setStrokeWidth(0.5f);
                    RectF box = new RectF(px, ty + 4, px + pw, ty + 4 + phH);
                    c.drawRect(box, frame);
                    if (list != null && list.length() > 0) {
                        File f = new File(filesDir, list.getString(0));
                        Bitmap b = f.isFile() ? Pdfs.load(f, 900) : null;
                        if (b != null) {
                            float sc = Math.min(pw / b.getWidth(), phH / b.getHeight());
                            float dw = b.getWidth() * sc, dh = b.getHeight() * sc;
                            RectF dst = new RectF(px + (pw - dw) / 2, box.top + (phH - dh) / 2, px + (pw + dw) / 2, box.top + (phH + dh) / 2);
                            c.drawBitmap(b, new Rect(0, 0, b.getWidth(), b.getHeight()), dst, new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG));
                            b.recycle();
                        }
                    }
                    String lab = kinds[k].substring(0, 1).toUpperCase() + kinds[k].substring(1) + (list != null && list.length() > 1 ? " (+" + (list.length() - 1) + ")" : "");
                    c.drawText(lab, px, box.bottom + 11, mute);
                }
                y += blockH;
                c.drawLine(M, y - 6, W - M, y - 6, thin);
            }
            if (open) doc.finishPage(page);
        }
        try (FileOutputStream fos = new FileOutputStream(out)) { doc.writeTo(fos); }
        doc.close();
        return out;
    }

    private static void drBox(Canvas c) {
        Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
        box.setStyle(Paint.Style.STROKE);
        box.setStrokeWidth(1.5f);
        c.drawRect(W - M - 30, M - 12, W - M, M + 8, box);
        TextPaint dr = Pdfs.tp(12, true, Color.BLACK);
        c.drawText("DR", W - M - 15 - dr.measureText("DR") / 2, M + 3, dr);
    }

    /**
     * Flat wall view of each drop. j: {company, address, date, mode:"scale"|"fit", drops:[{
     *   drop, widthFt, floors, floorH, units:[{floor, unit, x0, x1, balcony:{depth, rail, sides, sliders} | null}],
     *   repairs:[{n, x, y, w, h, kind, hidden, color}], key:[{n, text}]}]}
     * x along the wall from its left end, y up from the ground, all in feet.
     */
    static File elevations(File filesDir, JSONObject j) throws Exception {
        boolean scale = !"fit".equals(j.optString("mode"));
        int pw = scale ? 1224 : 792, ph = scale ? 792 : 612; // 11x17 or letter, landscape
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        JSONArray drops = j.optJSONArray("drops");
        String name = drops != null && drops.length() == 1 ? "Elevation_Drop" + safe(drops.getJSONObject(0).optString("drop")) : "Elevations";
        File out = new File(dir, name + (scale ? "_11x17" : "_letter") + ".pdf");
        PdfDocument doc = new PdfDocument();
        TextPaint ink = Pdfs.tp(8, false, Color.BLACK), inkB = Pdfs.tp(11, true, Color.BLACK), mute = Pdfs.tp(7, false, 0xFF555555);
        for (int di = 0; drops != null && di < drops.length(); di++) {
            JSONObject d = drops.getJSONObject(di);
            PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(pw, ph, di + 1).create());
            Canvas c = page.getCanvas();
            float m = 30, keyW = scale ? 300 : 200;
            float areaW = pw - 2 * m - keyW - 20, areaH = ph - 2 * m - 70;
            double wft = Math.max(4, d.optDouble("widthFt", 30));
            int floors = d.optInt("floors", 6);
            double fh = d.optDouble("floorH", 10), hft = floors * fh + 4;
            // 1/8" = 1' is 9 pt per foot; drop to 1/16" if it doesn't fit the sheet
            float ppf = scale ? 9f : (float) Math.min(areaW / wft, areaH / hft);
            String scaleTxt = "Scale 1/8\" = 1'-0\" on 11x17";
            if (scale && (wft * ppf > areaW || hft * ppf > areaH)) { ppf = 4.5f; scaleTxt = "Scale 1/16\" = 1'-0\" on 11x17"; }
            if (!scale) scaleTxt = "Fit to page, use the scale bar";
            final float P = ppf;
            float ox = m + (areaW - (float) wft * P) / 2, base = m + 20 + areaH - (areaH - (float) hft * P) / 2;
            // ground line
            Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
            line.setStrokeWidth(0.8f);
            c.drawLine(ox - 10, base, ox + (float) wft * P + 10, base, line);
            Paint wall = new Paint(Paint.ANTI_ALIAS_FLAG);
            wall.setStyle(Paint.Style.STROKE);
            wall.setStrokeWidth(0.6f);
            Paint fillWall = new Paint();
            fillWall.setColor(0xFFF4F1EA);
            c.drawRect(ox, base - (float) (floors * fh) * P, ox + (float) wft * P, base, fillWall);
            c.drawRect(ox, base - (float) (floors * fh) * P, ox + (float) wft * P, base, wall);
            Paint slab = new Paint();
            slab.setColor(0xFFCBC4B4);
            Paint glass = new Paint();
            glass.setColor(0xFF9DB7C8);
            JSONArray units = d.optJSONArray("units");
            for (int i = 0; units != null && i < units.length(); i++) {
                JSONObject u = units.getJSONObject(i);
                float x0 = ox + (float) u.optDouble("x0") * P, x1 = ox + (float) u.optDouble("x1") * P;
                float fy = base - (float) ((u.optInt("floor") - 1) * fh) * P;
                JSONObject b = u.optJSONObject("balcony");
                // sliders / windows on the wall
                int sl = b != null ? Math.max(1, b.optInt("sliders", 2)) : 2;
                float gw = (x1 - x0) * 0.8f / sl, gx = x0 + (x1 - x0) * 0.1f;
                for (int s = 0; s < sl; s++) c.drawRect(gx + s * gw + 1, fy - (float) (fh - 1.5) * P, gx + (s + 1) * gw - 1, fy - 1.2f * P, glass);
                if (b != null) {
                    float slabT = (float) (b.optDouble("slab", 8) / 12.0) * P, rail = (float) (b.optDouble("rail", 42) / 12.0) * P;
                    c.drawRect(x0, fy - slabT, x1, fy, slab);
                    c.drawRect(x0, fy - slabT, x1, fy, wall);
                    Paint rl = new Paint(Paint.ANTI_ALIAS_FLAG);
                    rl.setStrokeWidth(1f);
                    String sides = b.optString("sides", "both");
                    float wallT = (float) (b.optDouble("sideThick", 6) / 12.0) * P;
                    boolean left = !"right".equals(sides) && !"rail".equals(sides), right = !"left".equals(sides) && !"rail".equals(sides);
                    if (left) c.drawRect(x0, fy - slabT - rail, x0 + wallT, fy - slabT, slab);
                    if (right) c.drawRect(x1 - wallT, fy - slabT - rail, x1, fy - slabT, slab);
                    float r0 = left ? x0 + wallT : x0, r1 = right ? x1 - wallT : x1;
                    c.drawLine(r0, fy - slabT - rail, r1, fy - slabT - rail, rl);
                    for (float px = r0; px <= r1; px += Math.max(3, 4 * P / 9f)) c.drawLine(px, fy - slabT - rail, px, fy - slabT, line);
                }
                c.drawText(u.optString("unit"), x0 + 3, fy - (float) (fh - 2.2) * P, mute);
            }
            // floor lines
            Paint fl = new Paint();
            fl.setColor(0xFFAAAAAA);
            fl.setStrokeWidth(0.4f);
            for (int f = 1; f < floors; f++) c.drawLine(ox, base - (float) (f * fh) * P, ox + (float) wft * P, base - (float) (f * fh) * P, fl);
            // repairs
            JSONArray reps = d.optJSONArray("repairs");
            TextPaint num = Pdfs.tp(7, true, Color.WHITE);
            for (int i = 0; reps != null && i < reps.length(); i++) {
                JSONObject r = reps.getJSONObject(i);
                int col = color(r.optString("color"), 0xFFE24B4A);
                float rx = ox + (float) r.optDouble("x") * P, ry = base - (float) r.optDouble("y") * P;
                float rw = Math.max(2, (float) r.optDouble("w", 0) * P), rh = Math.max(2, (float) r.optDouble("h", 0) * P);
                Paint st = new Paint(Paint.ANTI_ALIAS_FLAG);
                st.setStyle(Paint.Style.STROKE);
                st.setColor(col);
                st.setStrokeWidth(1.4f);
                if (r.optBoolean("hidden")) st.setPathEffect(new DashPathEffect(new float[]{3, 2}, 0));
                Paint fi = new Paint(Paint.ANTI_ALIAS_FLAG);
                fi.setColor((col & 0x00FFFFFF) | 0x44000000);
                String kind = r.optString("kind", "area");
                if ("line".equals(kind)) c.drawLine(rx - rw / 2, ry, rx + rw / 2, ry - rh, st);
                else if (!"point".equals(kind)) { RectF rr = new RectF(rx - rw / 2, ry - rh / 2, rx + rw / 2, ry + rh / 2); c.drawRect(rr, fi); c.drawRect(rr, st); }
                Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
                dot.setColor(col);
                c.drawCircle(rx, ry, 5.5f, dot);
                String n = String.valueOf(r.optInt("n"));
                c.drawText(n, rx - num.measureText(n) / 2, ry + 2.5f, num);
            }
            // key
            float kx = pw - m - keyW, ky = m + 30;
            c.drawText("Drop " + d.optString("drop") + " elevation", kx, ky, Pdfs.tp(14, true, Color.BLACK));
            ky += 16;
            c.drawText(j.optString("address"), kx, ky, mute);
            ky += 18;
            JSONArray key = d.optJSONArray("key");
            for (int i = 0; key != null && i < key.length() && ky < ph - m - 70; i++) {
                JSONObject k = key.getJSONObject(i);
                Paint dot = new Paint(Paint.ANTI_ALIAS_FLAG);
                dot.setColor(color(k.optString("color"), 0xFF888780));
                c.drawCircle(kx + 5, ky - 3, 5, dot);
                String n = String.valueOf(k.optInt("n"));
                c.drawText(n, kx + 5 - num.measureText(n) / 2, ky, num);
                ky += Math.max(12, Pdfs.text(c, k.optString("text"), ink, kx + 16, ky - 9, (int) keyW - 16) + 3);
            }
            if (key == null || key.length() == 0) c.drawText("No repairs on this drop yet.", kx, ky, ink);
            c.drawText("Dashed: on the soffit or balcony floor, shown where it sits along the wall", kx, ph - m - 54, mute);
            // title block and scale bar
            Paint tb = new Paint();
            tb.setStyle(Paint.Style.STROKE);
            tb.setStrokeWidth(0.8f);
            c.drawRect(kx, ph - m - 46, pw - m, ph - m, tb);
            c.drawText(j.optString("company", "DR Building and Restoration"), kx + 6, ph - m - 32, inkB);
            c.drawText(scaleTxt + "  ·  " + j.optString("date"), kx + 6, ph - m - 18, ink);
            c.drawText("Sheet " + (di + 1) + " of " + drops.length(), kx + 6, ph - m - 6, mute);
            float sbx = m, sby = ph - m - 6;
            for (int s = 0; s < 4; s++) {
                Paint sp = new Paint();
                sp.setColor(s % 2 == 0 ? Color.BLACK : Color.WHITE);
                c.drawRect(sbx + s * 5 * P, sby - 4, sbx + (s + 1) * 5 * P, sby, sp);
            }
            c.drawRect(sbx, sby - 4, sbx + 20 * P, sby, tb);
            c.drawText("0", sbx, sby - 7, mute);
            c.drawText("10 ft", sbx + 10 * P - 6, sby - 7, mute);
            c.drawText("20 ft", sbx + 20 * P - 8, sby - 7, mute);
            doc.finishPage(page);
        }
        try (FileOutputStream fos = new FileOutputStream(out)) { doc.writeTo(fos); }
        doc.close();
        return out;
    }
}
