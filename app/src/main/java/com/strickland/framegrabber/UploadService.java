package com.strickland.framegrabber;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.IBinder;

/** Sends the upload queue to Drive in the background, waiting out dead zones and resuming on Wi-Fi. */
public class UploadService extends Service {
    interface Notifier { void show(String text, int pct); }

    private static final String CH = "uploads";
    private static final int ID = 7;
    private Thread worker;
    private final Object wake = new Object();
    private ConnectivityManager.NetworkCallback netCb;

    @Override public IBinder onBind(Intent i) { return null; }

    private Notification note(String text, int pct) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CH)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("Frame Grabber")
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true);
        if (pct > 0 && pct < 100) b.setProgress(100, pct, false);
        return b.build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "Uploads to Drive", NotificationManager.IMPORTANCE_LOW));
        Notification n = note("Getting uploads ready", 0);
        if (android.os.Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(ID, n);
        synchronized (wake) { wake.notifyAll(); }
        if (worker == null || !worker.isAlive()) {
            worker = new Thread(this::loop, "fg-uploads");
            worker.start();
        }
        if (netCb == null) {
            netCb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) { synchronized (wake) { wake.notifyAll(); } }
            };
            try { getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(netCb); } catch (Exception ignored) {}
        }
        return START_STICKY;
    }

    private void loop() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        Notifier notifier = (t, p) -> { if (nm != null) nm.notify(ID, note(t, p)); };
        try {
            for (int round = 0; round < 500; round++) {
                boolean left = UploadQueue.pass(this, notifier);
                if (!left || UploadQueue.needsSignIn) break;
                notifier.show("Waiting for a connection to finish uploads", 0);
                synchronized (wake) { wake.wait(60000); }
            }
        } catch (InterruptedException ignored) {
        } finally {
            UploadQueue.clearDone(this);
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
    }

    /** Android 15 lets a data-sync service run 6 hours a day; past that it must stop. What's left stays queued for the next start. */
    @Override public void onTimeout(int startId, int fgsType) {
        Bridge.logNative("uploads paused: Android's 6-hour daily limit for background uploads was reached; they carry on the next time the app opens");
        if (worker != null) worker.interrupt();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        if (netCb != null) { try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(netCb); } catch (Exception ignored) {} }
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }
}
