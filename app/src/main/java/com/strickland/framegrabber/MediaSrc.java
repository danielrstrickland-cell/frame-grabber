package com.strickland.framegrabber;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;
import android.provider.MediaStore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeSet;

/**
 * A whole storage volume (the SD card) as a video source, read through Android's media index instead of the folder picker.
 * Android won't let the folder picker choose the top of an SD card ("for privacy, create a folder"), and moving the videos into a
 * folder needs room the card doesn't have (Daniel, 12/11). With "Photos and videos" access the app can read every video on the card.
 * A source's tree is "media:<volume name>"; its videos are content://media/... links, which every reader in the app already opens
 * through the ContentResolver (probe, player, copies, FFmpeg's saf: links, fingerprints).
 */
final class MediaSrc {
    static final String PREFIX = "media:";

    static boolean is(String tree) { return tree != null && tree.startsWith(PREFIX); }
    static String vol(String tree) { return tree.substring(PREFIX.length()); }

    /** The storage volumes that are mounted: [{tree, name, removable}], SD cards first. */
    static JSONArray volumes(Context ctx) throws Exception {
        JSONArray out = new JSONArray(), inner = new JSONArray();
        StorageManager sm = (StorageManager) ctx.getSystemService(Context.STORAGE_SERVICE);
        for (StorageVolume v : sm.getStorageVolumes()) {
            if (!Environment.MEDIA_MOUNTED.equals(v.getState()) && !Environment.MEDIA_MOUNTED_READ_ONLY.equals(v.getState())) continue;
            String name = android.os.Build.VERSION.SDK_INT >= 30 ? v.getMediaStoreVolumeName() : (v.isPrimary() ? MediaStore.VOLUME_EXTERNAL_PRIMARY : null);
            if (name == null) continue;
            JSONObject o = new JSONObject().put("tree", PREFIX + name).put("name", v.getDescription(ctx)).put("removable", v.isRemovable());
            (v.isRemovable() ? out : inner).put(o);
        }
        for (int i = 0; i < inner.length(); i++) out.put(inner.get(i));
        return out;
    }

    static String name(Context ctx, String tree) {
        try {
            JSONArray vs = volumes(ctx);
            for (int i = 0; i < vs.length(); i++) if (tree.equals(vs.getJSONObject(i).getString("tree"))) return vs.getJSONObject(i).getString("name");
        } catch (Exception ignored) {}
        return "SD card";
    }

    private static final String[] COLS = {MediaStore.Video.Media._ID, MediaStore.Video.Media.DISPLAY_NAME, MediaStore.Video.Media.SIZE,
            MediaStore.Video.Media.DATE_MODIFIED, MediaStore.Video.Media.RELATIVE_PATH};

    /** Every video on the volume, in the same shape as Saf.videos: [{uri, name, folder, size, modified}]. */
    static JSONArray videos(ContentResolver cr, String tree) throws Exception {
        JSONArray arr = new JSONArray();
        Uri base = MediaStore.Video.Media.getContentUri(vol(tree));
        try (Cursor c = cr.query(base, COLS, null, null, MediaStore.Video.Media.DATE_MODIFIED + " DESC")) {
            if (c == null) throw new Exception("The tablet's media list isn't available");
            while (c.moveToNext()) {
                String name = c.getString(1);
                if (name == null || name.startsWith(".")) continue; // "._IMG.MOV" = a Mac's info file
                String rel = c.isNull(4) ? "" : c.getString(4);
                JSONObject o = new JSONObject();
                o.put("uri", ContentUris.withAppendedId(base, c.getLong(0)).toString());
                o.put("name", name);
                o.put("folder", rel);
                o.put("size", c.getLong(2));
                o.put("modified", c.getLong(3) * 1000L);
                arr.put(o);
            }
        }
        return arr;
    }

    /** Browse: the folders and videos at one level, same shape as Saf.listDir (docId = the folder path, "" = top of the card). */
    static JSONArray listDir(ContentResolver cr, String tree, String docId) throws Exception {
        String here = docId == null ? "" : docId;
        JSONArray all = videos(cr, tree), out = new JSONArray();
        TreeSet<String> dirs = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        Map<String, JSONObject> files = new LinkedHashMap<>();
        for (int i = 0; i < all.length(); i++) {
            JSONObject v = all.getJSONObject(i);
            String rel = v.optString("folder");
            if (!rel.startsWith(here)) continue;
            String rest = rel.substring(here.length());
            if (rest.isEmpty()) files.put(v.getString("uri"), v);
            else dirs.add(rest.substring(0, rest.indexOf('/') < 0 ? rest.length() : rest.indexOf('/')));
        }
        for (String d : dirs) out.put(new JSONObject().put("docId", here + d + "/").put("name", d).put("dir", true).put("video", false));
        for (JSONObject v : files.values())
            out.put(new JSONObject().put("docId", v.getString("uri")).put("uri", v.getString("uri")).put("name", v.getString("name"))
                    .put("dir", false).put("video", true).put("size", v.getLong("size")).put("modified", v.getLong("modified")));
        return out;
    }

    static boolean isMediaUri(Uri u) { return u != null && MediaStore.AUTHORITY.equals(u.getAuthority()); }
}
