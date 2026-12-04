package com.strickland.framegrabber;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Offline speech-to-text of a video's own audio (Vosk small English model, downloaded once). */
public final class Speech {
    private Speech() {}

    static final String MODEL_URL = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip";
    private static Model model;

    static File dir(Context c) { return new File(c.getFilesDir(), "vosk-model"); }

    static boolean ready(Context c) { return new File(dir(c), "am/final.mdl").isFile() || new File(dir(c), "conf/model.conf").isFile(); }

    interface Progress { void on(int pct); }

    static void download(Context c, Progress p) throws Exception {
        File tmp = new File(c.getCacheDir(), "vosk.zip");
        HttpURLConnection con = (HttpURLConnection) new URL(MODEL_URL).openConnection();
        con.setConnectTimeout(20000);
        con.setReadTimeout(60000);
        con.setInstanceFollowRedirects(true);
        if (con.getResponseCode() >= 400) throw new Exception("Download failed (" + con.getResponseCode() + ")");
        long total = con.getContentLengthLong();
        try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
            byte[] b = new byte[256 * 1024];
            long got = 0; int n, last = -1;
            while ((n = in.read(b)) > 0) {
                out.write(b, 0, n);
                got += n;
                int pct = total > 0 ? (int) (got * 90 / total) : 0;
                if (pct != last) { p.on(pct); last = pct; }
            }
        }
        File target = dir(c);
        File staging = new File(c.getFilesDir(), "vosk-staging");
        deleteTree(staging);
        staging.mkdirs();
        try (ZipInputStream z = new ZipInputStream(new java.io.FileInputStream(tmp))) {
            ZipEntry e;
            byte[] b = new byte[64 * 1024];
            while ((e = z.getNextEntry()) != null) {
                String name = e.getName();
                int slash = name.indexOf('/');
                if (slash >= 0) name = name.substring(slash + 1); // drop the top folder
                if (name.isEmpty() || name.contains("..")) continue;
                File f = new File(staging, name);
                if (e.isDirectory()) { f.mkdirs(); continue; }
                f.getParentFile().mkdirs();
                try (FileOutputStream o = new FileOutputStream(f)) { int n; while ((n = z.read(b)) > 0) o.write(b, 0, n); }
            }
        }
        tmp.delete();
        deleteTree(target);
        if (!staging.renameTo(target)) throw new Exception("Could not install the speech model");
        p.on(100);
    }

    static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static synchronized Model model(Context c) throws Exception {
        if (model == null) {
            if (!ready(c)) throw new Exception("Speech model not downloaded yet");
            model = new Model(dir(c).getAbsolutePath());
        }
        return model;
    }

    /** Words spoken between startMs and endMs: {text, words:[{w,s,e}]} with times in seconds of the video. */
    static JSONObject transcribe(Context c, Uri uri, long startMs, long endMs) throws Exception {
        short[] pcm = decode16k(c, uri, startMs, endMs);
        JSONObject out = new JSONObject();
        JSONArray words = new JSONArray();
        StringBuilder text = new StringBuilder();
        if (pcm.length == 0) { out.put("text", ""); out.put("words", words); return out; }
        try (Recognizer rec = new Recognizer(model(c), 16000f)) {
            rec.setWords(true);
            int step = 8000;
            for (int i = 0; i < pcm.length; i += step) {
                int len = Math.min(step, pcm.length - i);
                short[] chunk = new short[len];
                System.arraycopy(pcm, i, chunk, 0, len);
                if (rec.acceptWaveForm(chunk, len)) collect(rec.getResult(), startMs / 1000.0, words, text);
            }
            collect(rec.getFinalResult(), startMs / 1000.0, words, text);
        }
        out.put("text", text.toString().trim());
        out.put("words", words);
        return out;
    }

    private static void collect(String json, double offset, JSONArray words, StringBuilder text) {
        try {
            JSONObject r = new JSONObject(json);
            String t = r.optString("text");
            if (!t.isEmpty()) text.append(t).append(' ');
            JSONArray res = r.optJSONArray("result");
            if (res != null) for (int i = 0; i < res.length(); i++) {
                JSONObject w = res.getJSONObject(i);
                words.put(new JSONObject().put("w", w.optString("word")).put("s", offset + w.optDouble("start")).put("e", offset + w.optDouble("end")));
            }
        } catch (Exception ignored) {}
    }

    /** Decodes the audio track between two times to 16 kHz mono 16-bit. */
    static short[] decode16k(Context c, Uri uri, long startMs, long endMs) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        ex.setDataSource(c, uri, null);
        int track = -1;
        MediaFormat fmt = null;
        for (int i = 0; i < ex.getTrackCount(); i++) {
            MediaFormat f = ex.getTrackFormat(i);
            String mime = f.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith("audio/")) { track = i; fmt = f; break; }
        }
        if (track < 0) { ex.release(); return new short[0]; }
        ex.selectTrack(track);
        ex.seekTo(startMs * 1000L, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
        MediaCodec dec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
        dec.configure(fmt, null, null, 0);
        dec.start();
        int srcRate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        int ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
        java.io.ByteArrayOutputStream mono = new java.io.ByteArrayOutputStream();
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        boolean inDone = false, outDone = false;
        long endUs = endMs * 1000L, startUs = startMs * 1000L;
        int guard = 0;
        while (!outDone && guard++ < 200000) {
            if (!inDone) {
                int ii = dec.dequeueInputBuffer(5000);
                if (ii >= 0) {
                    ByteBuffer buf = dec.getInputBuffer(ii);
                    int n = buf == null ? -1 : ex.readSampleData(buf, 0);
                    long t = ex.getSampleTime();
                    if (n < 0 || t > endUs) { dec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                    else { dec.queueInputBuffer(ii, 0, n, t, 0); ex.advance(); }
                }
            }
            int oi = dec.dequeueOutputBuffer(info, 5000);
            if (oi >= 0) {
                if (info.size > 0 && info.presentationTimeUs >= startUs - 50000 && info.presentationTimeUs <= endUs) {
                    ByteBuffer ob = dec.getOutputBuffer(oi);
                    if (ob != null) {
                        ob.position(info.offset);
                        ob.limit(info.offset + info.size);
                        java.nio.ShortBuffer sb = ob.order(ByteOrder.nativeOrder()).asShortBuffer();
                        short[] s = new short[sb.remaining()];
                        sb.get(s);
                        for (int i = 0; i + ch - 1 < s.length; i += ch) {
                            int sum = 0;
                            for (int k = 0; k < ch; k++) sum += s[i + k];
                            short v = (short) (sum / ch);
                            mono.write(v & 0xff);
                            mono.write((v >> 8) & 0xff);
                        }
                    }
                }
                dec.releaseOutputBuffer(oi, false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
            }
        }
        dec.stop();
        dec.release();
        ex.release();
        byte[] b = mono.toByteArray();
        int n = b.length / 2;
        short[] src = new short[n];
        for (int i = 0; i < n; i++) src[i] = (short) ((b[2 * i] & 0xff) | (b[2 * i + 1] << 8));
        if (srcRate == 16000) return src;
        int outN = (int) ((long) n * 16000 / srcRate);
        short[] out = new short[outN];
        double ratio = (double) srcRate / 16000;
        for (int i = 0; i < outN; i++) {
            double pos = i * ratio;
            int a = (int) pos;
            double f = pos - a;
            int s0 = src[Math.min(a, n - 1)], s1 = src[Math.min(a + 1, n - 1)];
            out[i] = (short) (s0 + (s1 - s0) * f);
        }
        return out;
    }

    private static final String[] ONES = {"zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"};

    /** Finds "unit four oh six" / "unit 406" / "four hundred six" in a transcript. Returns digits or null. */
    static String unitFrom(String text) {
        if (text == null) return null;
        String t = " " + text.toLowerCase(Locale.US) + " ";
        int at = t.indexOf(" unit ");
        String tail = at >= 0 ? t.substring(at + 6) : t;
        String[] w = tail.trim().split("\\s+");
        StringBuilder digits = new StringBuilder();
        for (int i = 0; i < w.length && digits.length() < 4; i++) {
            String s = w[i];
            int d = -1;
            for (int k = 0; k < 10; k++) if (ONES[k].equals(s)) d = k;
            if (s.equals("oh") || s.equals("o")) d = 0;
            if (s.equals("ten")) { digits.append("10"); continue; }
            if (s.equals("hundred")) { if (digits.length() == 1) { /* "four hundred six" -> 4 0 6 */ if (i + 1 < w.length) { String nx = w[i + 1]; int nd = -1; for (int k = 0; k < 10; k++) if (ONES[k].equals(nx)) nd = k; if (nx.equals("ten")) { digits.append("10"); i++; continue; } if (nd >= 0) { digits.append('0').append(nd); i++; continue; } } digits.append("00"); } continue; }
            if (s.matches("\\d{1,4}")) { digits.append(s); continue; }
            if (d >= 0) digits.append(d);
            else if (digits.length() > 0) break;
        }
        return digits.length() >= 3 ? digits.toString() : null;
    }
}
