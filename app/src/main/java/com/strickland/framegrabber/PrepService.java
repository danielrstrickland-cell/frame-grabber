package com.strickland.framegrabber;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.IBinder;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

/**
 * Makes playback copies with the screen off or the app in the background: a foreground service with a
 * wake lock. Two jobs: the "prepare all videos" queue, and keeping the tablet awake while a single
 * copy asked for from the editor is being made.
 */
public class PrepService extends Service {
    interface Waiter { void done(boolean ok, String payload); }

    private static final String CH = "copies";
    private static final int ID = 8;
    private static final long MIN_FREE = 1_500_000_000L;

    static final Object LOCK = new Object();
    private static final ArrayDeque<JSONObject> queue = new ArrayDeque<>();
    private static final Map<String, List<Waiter>> waiters = new HashMap<>();
    private static JSONObject results = new JSONObject();
    private static int total, made, skipped, failed, holds;
    private static volatile int pct;
    private static volatile String nowName = "", nowSid = "", endNote = "";
    private static volatile boolean running, stopAsked;
    private static volatile PrepService self;
    static volatile MainActivity ui;

    private Thread worker;
    private PowerManager.WakeLock lock;
    private long lastNote;

    @Override public IBinder onBind(Intent i) { return null; }

    // ---------- called from the bridge ----------

    /** Starts (or adds to) the queue. jobs: [{id, uri, name, mode}]. */
    static void start(Context ctx, JSONArray jobs) throws Exception {
        synchronized (LOCK) {
            if (!running) { results = new JSONObject(); total = made = skipped = failed = 0; endNote = ""; }
            for (int i = 0; i < jobs.length(); i++) { queue.add(jobs.getJSONObject(i)); total++; }
            stopAsked = false;
            Soft.resume();
            running = true;
        }
        ctx.startForegroundService(new Intent(ctx, PrepService.class));
    }

    static void stop() {
        synchronized (LOCK) { stopAsked = true; queue.clear(); }
        Soft.cancel();
    }

    /** A single copy is being made for the editor: stay alive until release(). */
    static void hold(Context ctx) {
        synchronized (LOCK) { holds++; }
        if (!running) Soft.resume(); // a Stop from an earlier run must not block a copy asked for now
        try { ctx.startForegroundService(new Intent(ctx, PrepService.class)); } catch (Exception ignored) {}
    }

    static void release() {
        synchronized (LOCK) { holds = Math.max(0, holds - 1); }
        PrepService s = self;
        if (s != null) s.idleCheck(false);
    }

    /**
     * The editor wants a copy while the queue is running: it goes to the front of the queue (or is the one being
     * made already) and the waiter hears when it's done. False when the queue isn't running.
     */
    static boolean join(String sid, String id, String uri, String mode, Waiter w) {
        synchronized (LOCK) {
            if (!running) return false;
            if (!sid.equals(nowSid)) {
                boolean had = false;
                for (java.util.Iterator<JSONObject> it = queue.iterator(); it.hasNext(); ) {
                    JSONObject q = it.next();
                    if (id.equals(q.optString("id")) && mode.equals(q.optString("mode"))) { it.remove(); had = true; }
                }
                try { queue.addFirst(new JSONObject().put("id", id).put("uri", uri).put("mode", mode).put("name", "the video you opened").put("force", true)); }
                catch (Exception e) { return false; }
                if (!had) total++;
            }
            List<Waiter> l = waiters.get(sid);
            if (l == null) { l = new ArrayList<>(); waiters.put(sid, l); }
            l.add(w);
            return true;
        }
    }

    static JSONObject status(Context ctx) throws Exception {
        JSONObject o = new JSONObject();
        synchronized (LOCK) {
            o.put("running", running).put("total", total).put("made", made).put("skipped", skipped).put("failed", failed)
                    .put("left", queue.size()).put("name", nowName).put("pct", pct).put("note", endNote)
                    .put("results", new JSONObject(results.toString()));
        }
        File dir = new File(ctx.getFilesDir(), "proxy");
        long used = 0;
        JSONArray files = new JSONArray(); // finished copies, so the page can find them again after a restart
        JSONObject sizes = new JSONObject();
        File[] fs = dir.listFiles();
        if (fs != null) for (File f : fs) {
            used += f.length();
            if (f.length() > 20000 && !f.getName().contains(".part.")) { files.put(f.getName()); try { sizes.put(f.getName(), f.length()); } catch (Exception ignored) {} }
        }
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        return o.put("used", used).put("free", ctx.getFilesDir().getUsableSpace()).put("files", files).put("sizes", sizes)
                .put("notif", nm == null || nm.areNotificationsEnabled()).put("alive", self != null).put("learned", Soft.learned(ctx));
    }

    // ---------- the service ----------

    private Notification note(String text, int p, boolean ongoing) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CH)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("Frame Grabber")
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(ongoing)
                .setOnlyAlertOnce(true);
        if (p > 0 && p < 100) b.setProgress(100, p, false);
        if (android.os.Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE); // show at once, not after 10 s
        return b.build();
    }

    private void show(String text, int p) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(ID, note(text, p, true));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        self = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "Video copies", NotificationManager.IMPORTANCE_LOW));
        Notification n = note(running ? "Getting videos ready" : "Making a playback copy", 0, true);
        if (android.os.Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, n);
        if (lock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "framegrabber:copies");
            lock.setReferenceCounted(false);
        }
        lock.acquire(24 * 60 * 60 * 1000L);
        if (running && (worker == null || !worker.isAlive())) {
            worker = new Thread(this::loop, "fg-prep");
            worker.start();
        }
        idleCheck(false);
        return START_NOT_STICKY;
    }

    /** Nothing left to do: let the tablet sleep. keepNote leaves the "videos are ready" notification up. */
    private void idleCheck(boolean keepNote) {
        boolean idle;
        synchronized (LOCK) { idle = !running && holds == 0; }
        if (!idle) return;
        try { if (lock != null && lock.isHeld()) lock.release(); } catch (Exception ignored) {}
        stopForeground(keepNote ? STOP_FOREGROUND_DETACH : STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        try { if (lock != null && lock.isHeld()) lock.release(); } catch (Exception ignored) {}
        if (self == this) self = null;
        super.onDestroy();
    }

    private void tell() {
        MainActivity a = ui;
        if (a == null) return;
        try { a.event("prep", status(this).toString()); } catch (Exception ignored) {}
    }

    private void loop() {
        while (true) {
            final JSONObject j;
            synchronized (LOCK) {
                if (stopAsked || queue.isEmpty()) { running = false; break; } // decided under the lock, so join() can't add to a queue that is ending
                j = queue.poll();
            }
            final String id = j.optString("id"), mode = j.optString("mode", "s1080"), name = j.optString("name");
            final String sid = Bridge.safe(id) + "_" + Bridge.safe(mode), rel = "proxy/" + sid + ".mp4";
            synchronized (LOCK) { nowName = name; nowSid = sid; pct = 0; }
            final int at = total - queue.size();
            show("Getting videos ready · " + at + " of " + total + " · " + name, 0);
            tell();
            JSONObject res = new JSONObject();
            boolean ok = false;
            String payload = "\"stopped\"";
            try {
                res.put("mode", mode);
                File out = new File(getFilesDir(), rel);
                Uri uri = Uri.parse(j.getString("uri"));
                if (out.isFile() && out.length() > 20000) {
                    res.put("rel", rel);
                    ok = true;
                } else if (Bridge.busy(sid)) {
                    res.put("skip", "already being made");
                } else {
                    JSONObject p = Media.probe(this, uri);
                    res.put("probe", p);
                    boolean need = j.optBoolean("force") || p.optBoolean("hdr") || "video/dolby-vision".equals(p.optString("vcodec"))
                            || (p.has("hwPlays") && !p.optBoolean("hwPlays")); // e.g. 4K, which nothing on this tablet decodes
                    if (!need) {
                        res.put("skip", "plays as it is");
                    } else if (getFilesDir().getUsableSpace() < MIN_FREE) {
                        synchronized (LOCK) { endNote = "Stopped: the tablet's storage is nearly full"; stopAsked = true; queue.clear(); }
                        res.put("err", "storage is nearly full");
                    } else {
                        final File work = new File(getFilesDir(), "proxy/" + sid + ".part.mp4");
                        final CountDownLatch done = new CountDownLatch(1);
                        final String[] err = {null};
                        Clips.proxy(getApplicationContext(), uri, work, mode, new Clips.Done() {
                            @Override public void ok(File f) { done.countDown(); }
                            @Override public void fail(String msg) { err[0] = msg == null ? "failed" : msg; done.countDown(); }
                            @Override public void progress(int p2) {
                                pct = p2;
                                long now = System.currentTimeMillis();
                                if (now - lastNote < 2000) return;
                                lastNote = now;
                                show("Getting videos ready · " + at + " of " + total + " · " + name, p2);
                                MainActivity a = ui;
                                if (a != null) a.event("proxy", "{\"id\":" + JSONObject.quote(sid) + ",\"pct\":" + p2 + "}");
                            }
                        });
                        done.await();
                        if (err[0] == null && work.isFile() && work.length() > 20000 && work.renameTo(out)) {
                            res.put("rel", rel).put("how", Soft.last);
                            ok = true;
                        } else {
                            work.delete();
                            if (!stopAsked) res.put("err", err[0] == null ? "the copy came out empty" : err[0]);
                        }
                    }
                }
            } catch (Throwable e) {
                try { res.put("err", String.valueOf(e.getMessage() == null ? e : e.getMessage())); } catch (Exception ignored) {}
            }
            List<Waiter> ws;
            synchronized (LOCK) {
                try { if (res.has("rel") || res.has("skip") || res.has("err")) results.put(id, res); } catch (Exception ignored) {}
                if (res.has("rel")) made++; else if (res.has("skip")) skipped++; else if (res.has("err")) failed++;
                nowSid = ""; nowName = ""; pct = 0;
                ws = waiters.remove(sid);
            }
            if (ok) payload = "{\"rel\":" + JSONObject.quote(rel) + ",\"how\":" + JSONObject.quote(res.optString("how")) + "}";
            else if (res.has("err")) payload = JSONObject.quote(res.optString("err"));
            if (ws != null) for (Waiter w : ws) { try { w.done(ok, payload); } catch (Exception ignored) {} }
            tell();
        }
        String end;
        synchronized (LOCK) {
            end = (endNote.isEmpty() ? (stopAsked ? "Stopped" : "Videos are ready") : endNote) + " · " + made + " copied, " + skipped + " didn't need one" + (failed > 0 ? ", " + failed + " failed" : "");
            endNote = end;
        }
        tell();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(ID, note(end, 0, false));
        idleCheck(true);
    }
}
