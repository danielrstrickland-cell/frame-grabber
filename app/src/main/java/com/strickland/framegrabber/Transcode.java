package com.strickland.framegrabber;

import android.content.Context;
import android.graphics.SurfaceTexture;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLExt;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.os.Handler;
import android.os.HandlerThread;
import android.view.Surface;

import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.List;

/**
 * Plain H.264 playback copy made with the tablet's own decoder, set up the way video players set it
 * up (no extra options), drawn through OpenGL into the encoder. Used first because the Media3
 * Transformer path fails on this tablet's HEVC decoder for iPhone HDR (Dolby Vision) files.
 * Audio is copied as-is when it's AAC. Blocking: call off the main thread.
 */
final class Transcode {
    interface Progress { void pct(int p); }

    private Transcode() {}

    /** Tries each decoder that will start; one that fails partway (e.g. on a 4K 60 fps HDR stream) hands over to the next. */
    static void run(Context ctx, Uri uri, File out, Progress progress, int maxShort, int fpsCap, boolean baseline) throws Exception {
        java.util.Set<String> skip = new java.util.HashSet<>();
        List<String> fails = new ArrayList<>();
        for (int attempt = 0; attempt < 4; attempt++) {
            String[] used = {null};
            try { runOnce(ctx, uri, out, progress, maxShort, fpsCap, baseline, skip, used); return; }
            catch (Exception e) {
                fails.add((used[0] != null ? used[0] + ": " : "") + e.getMessage());
                if (used[0] == null || !String.valueOf(e.getMessage()).startsWith("convert")) break;
                skip.add(used[0]);
                progress.pct(0);
            }
        }
        throw new Exception(String.join(" · then ", fails));
    }

    /**
     * Dolby Vision data (NAL types 62/63) inside an HEVC sample trips some decoders: drop it, keep the HDR picture.
     * Samples come from the extractors with start codes (00 00 01); anything else is left alone. Returns the new length.
     */
    static int stripDv(ByteBuffer b, int off, int len) {
        if (len < 5) return len;
        byte[] d = new byte[len];
        ByteBuffer v = b.duplicate();
        v.position(off);
        v.get(d, 0, len);
        if (!(d[0] == 0 && d[1] == 0 && (d[2] == 1 || (d[2] == 0 && d[3] == 1)))) return len;
        int w = 0, start = 0; // start = where the current unit's start code begins
        boolean cut = false;
        int i = 2;
        while (true) {
            // find the next start code after the current one
            int next = -1, scan = Math.max(i, start + 3);
            for (int k = scan; k + 2 < len; k++) {
                if (d[k + 2] > 1) { k += 2; continue; }
                if (d[k] == 0 && d[k + 1] == 0 && d[k + 2] == 1) { next = (k > start + 3 && d[k - 1] == 0) ? k - 1 : k; break; }
            }
            int end = next < 0 ? len : next;
            int hdr = start + (d[start + 2] == 1 ? 3 : 4);
            int type = hdr < end ? (d[hdr] >> 1) & 0x3F : -1;
            if (type == 62 || type == 63) cut = true;
            else { if (w != start) System.arraycopy(d, start, d, w, end - start); w += end - start; }
            if (next < 0) break;
            start = next;
            i = next + 3;
        }
        if (!cut) return len;
        v = b.duplicate();
        v.position(off);
        v.put(d, 0, w);
        return w;
    }

    private static void runOnce(Context ctx, Uri uri, File out, Progress progress, int maxShort, int fpsCap, boolean baseline, java.util.Set<String> skip, String[] used) throws Exception {
        MediaExtractor vx = new MediaExtractor();
        MediaExtractor ax = null;
        MediaCodec dec = null, enc = null;
        MediaMuxer mux = null;
        Gl gl = null;
        SurfaceTexture st = null;
        Surface decSurface = null;
        HandlerThread ht = null;
        boolean muxStarted = false;
        String step = "open";
        try {
            vx.setDataSource(ctx, uri, null);
            int vt = -1;
            MediaFormat vf = null;
            for (int i = 0; i < vx.getTrackCount(); i++) {
                MediaFormat f = vx.getTrackFormat(i);
                String m = f.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("video/")) { vt = i; vf = f; break; }
            }
            if (vt < 0) throw new Exception("no video track");
            vx.selectTrack(vt);
            int w = vf.getInteger(MediaFormat.KEY_WIDTH), h = vf.getInteger(MediaFormat.KEY_HEIGHT);
            int rot = vf.containsKey(MediaFormat.KEY_ROTATION) ? vf.getInteger(MediaFormat.KEY_ROTATION) : rotationOf(ctx, uri);
            long durUs = vf.containsKey(MediaFormat.KEY_DURATION) ? vf.getLong(MediaFormat.KEY_DURATION) : 0;
            int fps = 30;
            try { if (vf.containsKey(MediaFormat.KEY_FRAME_RATE)) fps = Math.round(num(vf, MediaFormat.KEY_FRAME_RATE)); } catch (Exception ignored) {}
            if (fps < 10 || fps > 120) fps = 30;

            // output: same size up to 1080 on the short side, even numbers for the encoder
            int ow = w, oh = h, s = Math.min(w, h);
            if (s > maxShort) { ow = w * maxShort / s; oh = h * maxShort / s; }
            final int outFps = Math.min(fps, fpsCap);
            ow &= ~1; oh &= ~1;

            // audio, copied straight through
            int at = -1;
            MediaFormat af = null;
            ax = new MediaExtractor();
            ax.setDataSource(ctx, uri, null);
            for (int i = 0; i < ax.getTrackCount(); i++) {
                MediaFormat f = ax.getTrackFormat(i);
                if (MediaFormat.MIMETYPE_AUDIO_AAC.equals(f.getString(MediaFormat.KEY_MIME))) { at = i; af = f; break; }
            }
            if (at >= 0) ax.selectTrack(at); else { ax.release(); ax = null; }

            step = "encoder";
            MediaFormat ef = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, ow, oh);
            ef.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            ef.setInteger(MediaFormat.KEY_BIT_RATE, (int) Math.min(40_000_000L, Math.max(baseline ? 4_000_000L : 10_000_000L, (long) ow * oh * outFps / 8)));
            ef.setInteger(MediaFormat.KEY_FRAME_RATE, outFps);
            if (baseline) { ef.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline); ef.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel31); }
            ef.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1);
            enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            ef.setInteger(MediaFormat.KEY_PRIORITY, 1); // not real time: as fast as it can go
            ef.setInteger(MediaFormat.KEY_OPERATING_RATE, Short.MAX_VALUE);
            try { enc.configure(ef, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE); }
            catch (Exception pe) { // the profile or speed request wasn't accepted: let the encoder pick
                ef.removeKey(MediaFormat.KEY_PROFILE); ef.removeKey(MediaFormat.KEY_LEVEL);
                ef.removeKey(MediaFormat.KEY_PRIORITY); ef.removeKey(MediaFormat.KEY_OPERATING_RATE);
                enc.release(); enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
                enc.configure(ef, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            }
            Surface encSurface = enc.createInputSurface();
            enc.start();

            step = "opengl";
            gl = new Gl(encSurface, ow, oh);
            ht = new HandlerThread("fg-frames");
            ht.start();
            st = new SurfaceTexture(gl.tex);
            final Object lock = new Object();
            final boolean[] avail = {false};
            st.setOnFrameAvailableListener(t -> { synchronized (lock) { avail[0] = true; lock.notifyAll(); } }, new Handler(ht.getLooper()));
            decSurface = new Surface(st);

            step = "decoder";
            List<String> errs = new ArrayList<>();
            dec = openDecoder(vf, decSurface, errs, skip, w, h, fps);
            if (dec == null) throw new Exception("no decoder would start: " + String.join(" | ", errs));
            used[0] = dec.getName();
            final boolean hevc = "video/dolby-vision".equals(vf.getString(MediaFormat.KEY_MIME)) || "video/hevc".equals(vf.getString(MediaFormat.KEY_MIME));

            out.getParentFile().mkdirs();
            mux = new MediaMuxer(out.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            if (rot != 0) mux.setOrientationHint(rot);
            int muxV = -1, muxA = -1;

            step = "convert";
            MediaCodec.BufferInfo di = new MediaCodec.BufferInfo(), ei = new MediaCodec.BufferInfo();
            ByteBuffer abuf = ByteBuffer.allocate(af != null && af.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE) ? Math.max(64 * 1024, af.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)) : 256 * 1024);
            MediaCodec.BufferInfo ai = new MediaCodec.BufferInfo();
            boolean inDone = false, decDone = false, encDone = false, audioDone = ax == null;
            int fedIn = 0, framesOut = 0, written = 0;
            long lastPct = -1, lastVideoUs = 0, lastFrameUs = -1;
            float[] mtx = new float[16];
            while (!encDone) {
                if (!inDone) {
                    int ii = dec.dequeueInputBuffer(5000);
                    if (ii >= 0) {
                        ByteBuffer b = dec.getInputBuffer(ii);
                        int n = vx.readSampleData(b, 0);
                        if (n < 0) { dec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                        else { if (hevc) n = stripDv(b, 0, n); dec.queueInputBuffer(ii, 0, n, vx.getSampleTime(), 0); vx.advance(); fedIn++; }
                    }
                    // a decoder that can't read this kind of video (10-bit on an 8-bit decoder) swallows it and gives nothing back
                    if (fedIn > 180 && framesOut == 0) throw new Exception("the decoder took " + fedIn + " frames in and gave none back");
                }
                if (!decDone) {
                    int oi = dec.dequeueOutputBuffer(di, 5000);
                    if (oi >= 0) {
                        boolean eos = (di.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
                        boolean render = di.size > 0 || !eos;
                        if (render) framesOut++;
                        // keep to the frame rate asked for: skip frames that come too soon
                        if (render && lastFrameUs >= 0 && di.presentationTimeUs - lastFrameUs < 1_000_000L / outFps - 2000) render = false;
                        if (render) lastFrameUs = di.presentationTimeUs;
                        dec.releaseOutputBuffer(oi, render);
                        if (render) {
                            synchronized (lock) {
                                long until = System.currentTimeMillis() + 3000;
                                while (!avail[0] && System.currentTimeMillis() < until) lock.wait(500);
                                boolean got = avail[0];
                                avail[0] = false;
                                if (got) {
                                    st.updateTexImage();
                                    st.getTransformMatrix(mtx);
                                    gl.draw(mtx);
                                    EGLExt.eglPresentationTimeANDROID(gl.dpy, gl.surf, di.presentationTimeUs * 1000L);
                                    EGL14.eglSwapBuffers(gl.dpy, gl.surf);
                                }
                            }
                            if (durUs > 0) {
                                long p = Math.min(99, di.presentationTimeUs * 100 / durUs);
                                if (p != lastPct) { lastPct = p; progress.pct((int) p); }
                            }
                        }
                        if (eos) { decDone = true; enc.signalEndOfInputStream(); }
                    }
                }
                // drain the encoder
                while (true) {
                    int eo = enc.dequeueOutputBuffer(ei, decDone ? 10000 : 0);
                    if (eo == MediaCodec.INFO_TRY_AGAIN_LATER) break;
                    if (eo == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        muxV = mux.addTrack(enc.getOutputFormat());
                        if (af != null) muxA = mux.addTrack(af);
                        mux.start();
                        muxStarted = true;
                        continue;
                    }
                    if (eo < 0) continue;
                    ByteBuffer ob = enc.getOutputBuffer(eo);
                    if ((ei.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) ei.size = 0;
                    if (ei.size > 0 && muxStarted) {
                        ob.position(ei.offset); ob.limit(ei.offset + ei.size);
                        mux.writeSampleData(muxV, ob, ei);
                        lastVideoUs = ei.presentationTimeUs;
                        written++;
                    }
                    enc.releaseOutputBuffer(eo, false);
                    if ((ei.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) { encDone = true; break; }
                }
                // keep the audio alongside the video written so far
                if (!audioDone && muxStarted && muxA >= 0) {
                    while (true) {
                        long t = ax.getSampleTime();
                        if (t < 0) { audioDone = true; break; }
                        if (t > lastVideoUs + 500_000 && !encDone) break;
                        abuf.clear();
                        int n = ax.readSampleData(abuf, 0);
                        if (n < 0) { audioDone = true; break; }
                        ai.set(0, n, t, (ax.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                        mux.writeSampleData(muxA, abuf, ai);
                        ax.advance();
                    }
                }
            }
            if (!audioDone && muxStarted && muxA >= 0) {
                while (true) {
                    long t = ax.getSampleTime();
                    if (t < 0) break;
                    abuf.clear();
                    int n = ax.readSampleData(abuf, 0);
                    if (n < 0) break;
                    ai.set(0, n, t, 0);
                    mux.writeSampleData(muxA, abuf, ai);
                    ax.advance();
                }
            }
            if (!muxStarted || written == 0) throw new Exception("no frames came out (" + fedIn + " in, " + framesOut + " decoded)");
            mux.stop(); // a failure here means a broken file: let it be an error
            muxStarted = false;
            progress.pct(100);
        } catch (Exception e) {
            out.delete();
            throw new Exception(step + ": " + describe(e), e);
        } finally {
            try { if (dec != null) { dec.stop(); dec.release(); } } catch (Exception ignored) {}
            try { if (enc != null) { enc.stop(); enc.release(); } } catch (Exception ignored) {}
            try { if (mux != null && muxStarted) mux.stop(); } catch (Exception ignored) {}
            try { if (mux != null) mux.release(); } catch (Exception ignored) {}
            if (decSurface != null) decSurface.release();
            if (st != null) st.release();
            if (gl != null) gl.release();
            if (ht != null) ht.quitSafely();
            vx.release();
            if (ax != null) ax.release();
        }
    }

    /** The file's own decoder setup first (what players use), then plain HEVC for Dolby Vision, then software. */
    private static boolean canDo(MediaCodecInfo ci, String mime, int w, int h, int fps) {
        try {
            MediaCodecInfo.VideoCapabilities vc = ci.getCapabilitiesForType(mime).getVideoCapabilities();
            return vc == null || vc.areSizeAndRateSupported(w, h, fps) || vc.areSizeAndRateSupported(h, w, fps);
        } catch (Exception e) { return true; }
    }

    private static MediaCodec openDecoder(MediaFormat vf, Surface surface, List<String> errs, java.util.Set<String> skip, int w, int h, int fps) {
        List<Object[]> tries = new ArrayList<>(); // {MediaFormat, codec name or null}
        MediaFormat base = new MediaFormat(vf);
        base.removeKey(MediaFormat.KEY_ROTATION);
        String mime = base.getString(MediaFormat.KEY_MIME);
        MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
        String name = list.findDecoderForFormat(base);
        if (name != null && !skip.contains(name)) tries.add(new Object[]{base, name});
        MediaFormat plain = new MediaFormat(base);
        if ("video/dolby-vision".equals(mime) || "video/hevc".equals(mime)) plain.setString(MediaFormat.KEY_MIME, "video/hevc");
        plain.removeKey(MediaFormat.KEY_PROFILE);
        plain.removeKey(MediaFormat.KEY_LEVEL);
        plain.removeKey("codecs-string");
        String pm = plain.getString(MediaFormat.KEY_MIME);
        List<Object[]> soft = new ArrayList<>(), weak = new ArrayList<>();
        for (MediaCodecInfo ci : list.getCodecInfos()) {
            if (ci.isEncoder() || skip.contains(ci.getName())) continue;
            for (String t : ci.getSupportedTypes()) {
                if (!t.equalsIgnoreCase(pm)) continue;
                // hardware that says it can do this size and frame rate, then software, then hardware that says it can't
                if (ci.isHardwareAccelerated()) (canDo(ci, t, w, h, fps) ? tries : weak).add(new Object[]{plain, ci.getName()});
                else soft.add(new Object[]{plain, ci.getName()});
                break;
            }
        }
        tries.addAll(soft);
        tries.addAll(weak);
        for (Object[] t : tries) {
            for (int fast = 1; fast >= 0; fast--) {
                MediaCodec c = null;
                try {
                    MediaFormat f = new MediaFormat((MediaFormat) t[0]);
                    if (fast == 1) { f.setInteger(MediaFormat.KEY_PRIORITY, 1); f.setInteger(MediaFormat.KEY_OPERATING_RATE, Short.MAX_VALUE); }
                    c = MediaCodec.createByCodecName((String) t[1]);
                    c.configure(f, surface, null, 0);
                    c.start();
                    return c;
                } catch (Exception e) {
                    if (fast == 0) errs.add(t[1] + (t[0] == plain ? " (plain)" : "") + ": " + describe(e));
                    if (c != null) try { c.release(); } catch (Exception ignored) {}
                }
            }
        }
        return null;
    }

    static String describe(Throwable e) {
        StringBuilder sb = new StringBuilder();
        for (Throwable t = e; t != null && sb.length() < 400; t = t.getCause()) {
            if (sb.length() > 0) sb.append(" ← ");
            sb.append(t.getClass().getSimpleName());
            if (t.getMessage() != null) sb.append(' ').append(Clips.shortErr(t.getMessage()));
            if (t instanceof MediaCodec.CodecException) {
                MediaCodec.CodecException ce = (MediaCodec.CodecException) t;
                sb.append(" [").append(ce.getDiagnosticInfo()).append(" code ").append(ce.getErrorCode()).append(']');
            }
            if (t.getCause() == t) break;
        }
        return sb.toString();
    }

    private static float num(MediaFormat f, String k) {
        try { return f.getFloat(k); } catch (Exception e) { return f.getInteger(k); }
    }

    private static int rotationOf(Context ctx, Uri uri) {
        android.media.MediaMetadataRetriever r = new android.media.MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            return (int) Media.parseLong(r.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
        } catch (Exception e) { return 0; }
        finally { try { r.release(); } catch (Exception ignored) {} }
    }

    /** EGL on the encoder's input surface plus one external texture for decoded frames. */
    static final class Gl {
        final EGLDisplay dpy; final EGLContext ctx; final EGLSurface surf; final int tex, prog, aPos, aTex, uSt;
        final int w, h;
        final FloatBuffer quad;

        Gl(Surface target, int w, int h) throws Exception {
            this.w = w; this.h = h;
            dpy = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
            int[] ver = new int[2];
            if (!EGL14.eglInitialize(dpy, ver, 0, ver, 1)) throw new Exception("eglInitialize");
            int[] attrs = {EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
                    EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, 0x3142 /* EGL_RECORDABLE_ANDROID */, 1, EGL14.EGL_NONE};
            EGLConfig[] cfg = new EGLConfig[1];
            int[] n = new int[1];
            if (!EGL14.eglChooseConfig(dpy, attrs, 0, cfg, 0, 1, n, 0) || n[0] == 0) throw new Exception("eglChooseConfig");
            ctx = EGL14.eglCreateContext(dpy, cfg[0], EGL14.EGL_NO_CONTEXT, new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE}, 0);
            surf = EGL14.eglCreateWindowSurface(dpy, cfg[0], target, new int[]{EGL14.EGL_NONE}, 0);
            if (surf == null || surf == EGL14.EGL_NO_SURFACE) throw new Exception("eglCreateWindowSurface");
            if (!EGL14.eglMakeCurrent(dpy, surf, surf, ctx)) throw new Exception("eglMakeCurrent");
            int[] t = new int[1];
            GLES20.glGenTextures(1, t, 0);
            tex = t[0];
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
            prog = program(
                    "attribute vec4 aPos; attribute vec4 aTex; uniform mat4 uSt; varying vec2 v;\n" +
                    "void main(){ gl_Position = aPos; v = (uSt * aTex).xy; }",
                    "#extension GL_OES_EGL_image_external : require\n" +
                    "precision mediump float; varying vec2 v; uniform samplerExternalOES s;\n" +
                    "void main(){ gl_FragColor = texture2D(s, v); }");
            aPos = GLES20.glGetAttribLocation(prog, "aPos");
            aTex = GLES20.glGetAttribLocation(prog, "aTex");
            uSt = GLES20.glGetUniformLocation(prog, "uSt");
            float[] q = {-1, -1, 0, 0,  1, -1, 1, 0,  -1, 1, 0, 1,  1, 1, 1, 1};
            quad = ByteBuffer.allocateDirect(q.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
            quad.put(q).position(0);
        }

        void draw(float[] st) {
            GLES20.glViewport(0, 0, w, h);
            GLES20.glClearColor(0, 0, 0, 1);
            GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
            GLES20.glUseProgram(prog);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex);
            quad.position(0);
            GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 16, quad);
            GLES20.glEnableVertexAttribArray(aPos);
            quad.position(2);
            GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 16, quad);
            GLES20.glEnableVertexAttribArray(aTex);
            GLES20.glUniformMatrix4fv(uSt, 1, false, st, 0);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        }

        void release() {
            EGL14.eglMakeCurrent(dpy, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            EGL14.eglDestroySurface(dpy, surf);
            EGL14.eglDestroyContext(dpy, ctx);
            EGL14.eglReleaseThread();
            EGL14.eglTerminate(dpy);
        }

        private static int program(String vs, String fs) throws Exception {
            int v = shader(GLES20.GL_VERTEX_SHADER, vs), f = shader(GLES20.GL_FRAGMENT_SHADER, fs);
            int p = GLES20.glCreateProgram();
            GLES20.glAttachShader(p, v);
            GLES20.glAttachShader(p, f);
            GLES20.glLinkProgram(p);
            int[] ok = new int[1];
            GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0);
            if (ok[0] == 0) throw new Exception("link: " + GLES20.glGetProgramInfoLog(p));
            return p;
        }

        private static int shader(int type, String src) throws Exception {
            int s = GLES20.glCreateShader(type);
            GLES20.glShaderSource(s, src);
            GLES20.glCompileShader(s);
            int[] ok = new int[1];
            GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0);
            if (ok[0] == 0) throw new Exception("shader: " + GLES20.glGetShaderInfoLog(s));
            return s;
        }
    }
}
