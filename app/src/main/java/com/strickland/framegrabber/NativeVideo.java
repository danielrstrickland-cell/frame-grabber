package com.strickland.framegrabber;

import android.content.Context;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.decoder.DecoderInputBuffer;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer;
import androidx.media3.exoplayer.video.VideoRendererEventListener;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The phone's own video player (Media3 ExoPlayer) drawing into a TextureView that sits under the
 * transparent web page, lined up with the editor's stage. Plays iPhone Dolby Vision / HDR originals
 * that the web player can't. Mode "hw" prefers hardware decoders, "sw" software ones.
 */
final class NativeVideo {
    private final MainActivity act;
    private final FrameLayout host;
    private TextureView view;
    private ExoPlayer player;
    private String id = "";
    private final Handler h = new Handler(Looper.getMainLooper());
    private boolean seeking, shown;

    NativeVideo(MainActivity act, FrameLayout host) { this.act = act; this.host = host; }

    /** Dolby Vision profile numbers make some HEVC decoders refuse the stream: drop them for non-DV decoders. */
    static final class Renderer2 extends MediaCodecVideoRenderer {
        Renderer2(Context c, MediaCodecSelector sel, Handler eh, VideoRendererEventListener el) {
            super(c, sel, 0, true, eh, el, 50);
        }
        /** Drop Dolby Vision data from each HEVC sample before the decoder sees it (some decoders fail on it). */
        @Override protected void onQueueInputBuffer(DecoderInputBuffer buffer) throws ExoPlaybackException {
            super.onQueueInputBuffer(buffer);
            MediaCodecInfo ci = getCodecInfo();
            if (ci == null || buffer.data == null || buffer.isEncrypted() || !MimeTypes.VIDEO_H265.equals(ci.mimeType)) return;
            java.nio.ByteBuffer d = buffer.data;
            int lim = d.limit(), n = Transcode.stripDv(d, 0, lim);
            if (n != lim) d.limit(n);
        }
        @Override protected MediaFormat getMediaFormat(Format format, String codecMimeType, CodecMaxValues max, float rate, boolean noPostProcess, int tunneling) {
            MediaFormat f = super.getMediaFormat(format, codecMimeType, max, rate, noPostProcess, tunneling);
            if (MimeTypes.VIDEO_DOLBY_VISION.equals(format.sampleMimeType) && !MimeTypes.VIDEO_DOLBY_VISION.equals(codecMimeType)) {
                f.removeKey(MediaFormat.KEY_PROFILE);
                f.removeKey(MediaFormat.KEY_LEVEL);
            }
            return f;
        }
    }

    private static MediaCodecSelector selector(boolean softwareFirst) {
        return (mime, secure, tunneling) -> {
            List<MediaCodecInfo> list = new ArrayList<>(MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunneling));
            if (softwareFirst) list.sort((a, b) -> Boolean.compare(a.hardwareAccelerated, b.hardwareAccelerated));
            return list;
        };
    }

    void open(String vid, String uri, String mode) {
        close();
        id = vid;
        final boolean sw = "sw".equals(mode);
        // The view has to be visible with a real size from the start: an invisible TextureView never gets
        // its drawing surface, and without one the player never decodes a frame (no picture, no error).
        shown = false;
        view = new TextureView(act);
        host.addView(view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        DefaultRenderersFactory rf = new DefaultRenderersFactory(act) {
            @Override protected void buildVideoRenderers(Context c, int ext, MediaCodecSelector sel, boolean fb, Handler eh, VideoRendererEventListener el, long joinMs, ArrayList<Renderer> out) {
                out.add(new Renderer2(c, selector(sw), eh, el));
            }
        };
        rf.setEnableDecoderFallback(true);
        player = new ExoPlayer.Builder(act, rf).build();
        player.setVideoTextureView(view);
        player.setSeekParameters(SeekParameters.EXACT);
        player.addListener(new Player.Listener() {
            @Override public void onRenderedFirstFrame() { shown = true; send("frame", null); }
            @Override public void onVideoSizeChanged(VideoSize vs) {
                if (vs.width == 0) return;
                try { send("size", new JSONObject().put("w", Math.round(vs.width * (vs.pixelWidthHeightRatio > 0 ? vs.pixelWidthHeightRatio : 1f))).put("h", vs.height)); } catch (Exception ignored) {}
            }
            @Override public void onPlaybackStateChanged(int s) {
                if (s == Player.STATE_READY) {
                    try { send("ready", new JSONObject().put("dur", player.getDuration() == C.TIME_UNSET ? 0 : player.getDuration() / 1000.0)); } catch (Exception ignored) {}
                    if (seeking) { seeking = false; time("seeked"); }
                }
                if (s == Player.STATE_ENDED) send("ended", null);
            }
            @Override public void onIsPlayingChanged(boolean playing) { send(playing ? "play" : "pause", null); if (playing) tick(); }
            @Override public void onPlayerError(PlaybackException e) {
                String m = e.getErrorCodeName() + (e.getCause() != null ? ": " + Transcode.describe(e.getCause()) : "");
                try { send("error", new JSONObject().put("msg", m)); } catch (Exception ignored) {}
            }
        });
        Uri u = uri.startsWith("rel:") ? Uri.fromFile(new java.io.File(act.getFilesDir(), uri.substring(4))) : Uri.parse(uri);
        player.setMediaItem(MediaItem.fromUri(u));
        player.prepare();
    }

    private void tick() {
        h.removeCallbacksAndMessages("tick");
        h.postAtTime(new Runnable() {
            @Override public void run() {
                if (player == null || !player.isPlaying()) return;
                time("time");
                h.postAtTime(this, "tick", android.os.SystemClock.uptimeMillis() + 100);
            }
        }, "tick", android.os.SystemClock.uptimeMillis() + 100);
    }

    private void time(String ev) {
        if (player == null) return;
        try { send(ev, new JSONObject().put("t", player.getCurrentPosition() / 1000.0)); } catch (Exception ignored) {}
    }

    private void send(String type, JSONObject o) {
        try {
            JSONObject e = o == null ? new JSONObject() : o;
            e.put("type", type).put("id", id);
            act.event("nv", e.toString());
        } catch (Exception ignored) {}
    }

    void play() { if (player != null) player.play(); }
    void pause() { if (player != null) { player.pause(); time("time"); } }
    void seek(long ms) { if (player != null) { seeking = true; player.seekTo(Math.max(0, ms)); } }
    void rate(float r) { if (player != null) player.setPlaybackParameters(new PlaybackParameters(r)); }

    /** Where the picture goes, in CSS pixels of the page (= dp). */
    void rect(float x, float y, float w, float hgt, boolean show) {
        if (view == null) return;
        float d = act.getResources().getDisplayMetrics().density;
        if (w >= 2 && hgt >= 2) {
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(Math.round(w * d), Math.round(hgt * d));
            lp.leftMargin = Math.round(x * d);
            lp.topMargin = Math.round(y * d);
            view.setLayoutParams(lp);
        }
        // stay visible until the first frame is drawn (the surface comes from drawing); hide only after that
        view.setVisibility(show || !shown ? View.VISIBLE : View.INVISIBLE);
    }

    void close() {
        h.removeCallbacksAndMessages(null);
        if (player != null) { player.release(); player = null; }
        if (view != null) { host.removeView(view); view = null; }
        seeking = false;
        shown = false;
    }
}
