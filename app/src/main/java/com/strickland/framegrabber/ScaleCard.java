package com.strickland.framegrabber;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.pdf.PdfDocument;
import android.text.TextPaint;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.EncodeHintType;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.ResultPoint;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.multi.qrcode.QRCodeMultiReader;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.EnumMap;
import java.util.Map;

/**
 * The smart scale card: business-card size (3.5 x 2 in) with a QR code at each end, code centers
 * exactly 2.5 in apart. Layout in inches from the card's top-left (the page uses these numbers too):
 * code side 0.8, code A at (0.15, 0.2), code B at (2.65, 0.2). Payload "FGSCALE:A:2.5" / "FGSCALE:B:2.5".
 */
final class ScaleCard {
    private ScaleCard() {}

    static final float SIDE = 0.8f, AX = 0.15f, AY = 0.2f, SPACING = 2.5f, CW = 3.5f, CH = 2f;

    static File sheet(File filesDir) throws Exception {
        File dir = new File(filesDir, "pdf");
        dir.mkdirs();
        File out = new File(dir, "DR_scale_cards.pdf");
        final int W = 612, H = 792;
        final float in = 72f, left = (W - 2 * CW * in) / 2, top = (H - 5 * CH * in) / 2;
        PdfDocument doc = new PdfDocument();
        PdfDocument.Page page = doc.startPage(new PdfDocument.PageInfo.Builder(W, H, 1).create());
        Canvas c = page.getCanvas();
        Paint black = new Paint();
        black.setColor(Color.BLACK);
        black.setAntiAlias(false);
        Paint cut = new Paint();
        cut.setStyle(Paint.Style.STROKE);
        cut.setColor(0xFFBBBBBB);
        cut.setStrokeWidth(0.5f);
        Paint bar = new Paint();
        bar.setColor(Color.BLACK);
        bar.setStrokeWidth(2f);
        Paint tick = new Paint();
        tick.setColor(Color.BLACK);
        tick.setStrokeWidth(0.8f);
        TextPaint small = Pdfs.tp(6.5f, false, 0xFF333333), mid = Pdfs.tp(8, true, Color.BLACK);
        QRCodeWriter w = new QRCodeWriter();
        Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
        hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M);
        hints.put(EncodeHintType.MARGIN, 0);
        BitMatrix[] codes = {
                w.encode("FGSCALE:A:2.5", BarcodeFormat.QR_CODE, 21, 21, hints),
                w.encode("FGSCALE:B:2.5", BarcodeFormat.QR_CODE, 21, 21, hints)};
        for (int k = 0; k < 10; k++) {
            float ox = left + (k % 2) * CW * in, oy = top + (k / 2) * CH * in;
            c.drawRect(ox, oy, ox + CW * in, oy + CH * in, cut);
            for (int q = 0; q < 2; q++) {
                BitMatrix m = codes[q];
                float cell = SIDE * in / m.getWidth();
                float qx = ox + (AX + q * SPACING) * in, qy = oy + AY * in;
                for (int yy = 0; yy < m.getHeight(); yy++)
                    for (int xx = 0; xx < m.getWidth(); xx++)
                        if (m.get(xx, yy)) c.drawRect(qx + xx * cell, qy + yy * cell, qx + (xx + 1) * cell + 0.05f, qy + (yy + 1) * cell + 0.05f, black);
            }
            String mt = "2.50 in between code centers";
            c.drawText(mt, ox + CW * in / 2 - small.measureText(mt) / 2, oy + (AY + SIDE / 2) * in + 2, small);
            c.drawText("DR", ox + CW * in / 2 - mid.measureText("DR") / 2, oy + (AY + SIDE / 2) * in - 10, mid);
            // 2 inch check bar
            float by = oy + 1.45f * in, bx = ox + 0.75f * in;
            c.drawLine(bx, by, bx + 2 * in, by, bar);
            for (int t = 0; t <= 4; t++) c.drawLine(bx + t * 0.5f * in, by - (t % 2 == 0 ? 5 : 3), bx + t * 0.5f * in, by + (t % 2 == 0 ? 5 : 3), tick);
            c.drawText("2 in", bx + 2 * in + 4, by + 2.5f, small);
            String foot = "DR scale card · print at 100% (actual size), check the bar, laminate";
            c.drawText(foot, ox + CW * in / 2 - small.measureText(foot) / 2, oy + 1.8f * in, small);
        }
        doc.finishPage(page);
        try (FileOutputStream fos = new FileOutputStream(out)) { doc.writeTo(fos); }
        doc.close();
        return out;
    }

    /** Finds scale-card codes in a photo: {w, h, codes:[{text, pts:[[x,y] bottomLeft, topLeft, topRight]}]} in the photo's pixels. */
    static JSONObject find(File img) throws Exception {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(img.getAbsolutePath(), o);
        int fullW = o.outWidth, fullH = o.outHeight;
        JSONObject out = new JSONObject().put("w", fullW).put("h", fullH);
        JSONArray found = new JSONArray();
        // try the whole photo at two sizes: small codes need the bigger one
        for (int target : new int[]{2400, 3600}) {
            int s = 1;
            while (Math.max(fullW, fullH) / (s * 2) >= target) s *= 2;
            BitmapFactory.Options d = new BitmapFactory.Options();
            d.inSampleSize = s;
            Bitmap b = BitmapFactory.decodeFile(img.getAbsolutePath(), d);
            if (b == null) break;
            float k = fullW / (float) b.getWidth();
            int[] px = new int[b.getWidth() * b.getHeight()];
            b.getPixels(px, 0, b.getWidth(), 0, 0, b.getWidth(), b.getHeight());
            BinaryBitmap bb = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(b.getWidth(), b.getHeight(), px)));
            b.recycle();
            Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
            hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
            Result[] rs;
            try { rs = new QRCodeMultiReader().decodeMultiple(bb, hints); } catch (Exception e) { rs = new Result[0]; }
            found = new JSONArray();
            for (Result r : rs) {
                if (r.getText() == null || !r.getText().startsWith("FGSCALE:")) continue;
                ResultPoint[] p = r.getResultPoints();
                if (p == null || p.length < 3) continue;
                JSONArray pts = new JSONArray();
                for (int i = 0; i < 3; i++) pts.put(new JSONArray().put(p[i].getX() * k).put(p[i].getY() * k));
                found.put(new JSONObject().put("text", r.getText()).put("pts", pts));
            }
            if (found.length() >= 2 || (found.length() == 1 && s == 1)) break;
            if (s == 1) break;
        }
        return out.put("codes", found);
    }
}
