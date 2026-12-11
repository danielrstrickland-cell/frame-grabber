package com.strickland.framegrabber;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/** Storage Access Framework helpers: walk a picked folder, find or make subfolders, write files. */
public final class Saf {
    private Saf() {}

    public static final class Entry {
        public String docId, name, mime;
        public long size, modified;
        public Uri uri;
        boolean isDir() { return Document.MIME_TYPE_DIR.equals(mime); }
    }

    public static Uri rootDoc(Uri tree) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    }

    public static List<Entry> children(ContentResolver cr, Uri tree, String parentDocId) {
        List<Entry> out = new ArrayList<>();
        Uri kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] cols = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
                Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED};
        try (Cursor c = cr.query(kids, cols, null, null, null)) {
            if (c == null) return out;
            while (c.moveToNext()) {
                Entry e = new Entry();
                e.docId = c.getString(0);
                e.name = c.getString(1);
                e.mime = c.getString(2);
                e.size = c.isNull(3) ? 0 : c.getLong(3);
                e.modified = c.isNull(4) ? 0 : c.getLong(4);
                e.uri = DocumentsContract.buildDocumentUriUsingTree(tree, e.docId);
                out.add(e);
            }
        } catch (Exception ignored) {}
        return out;
    }

    static boolean isVideo(Entry e) {
        String n = e.name == null ? "" : e.name.toLowerCase();
        // "._IMG_1234.MOV" = the little info file a Mac leaves next to each video on an SD card: not a video (12/11: 128 "failed copies")
        if (n.startsWith("._")) return false;
        if (e.mime != null && e.mime.startsWith("video/")) return true;
        return n.endsWith(".mp4") || n.endsWith(".mov") || n.endsWith(".m4v") || n.endsWith(".3gp");
    }

    /** Every video under the tree, depth-first, with its folder path for display. */
    public static JSONArray videos(ContentResolver cr, Uri tree, int maxDepth) {
        JSONArray arr = new JSONArray();
        walk(cr, tree, DocumentsContract.getTreeDocumentId(tree), "", 0, maxDepth, arr);
        return arr;
    }

    private static void walk(ContentResolver cr, Uri tree, String docId, String path, int depth, int maxDepth, JSONArray arr) {
        for (Entry e : children(cr, tree, docId)) {
            try {
                if (e.isDir()) {
                    if (depth < maxDepth && e.name != null && !e.name.startsWith(".")) walk(cr, tree, e.docId, path + e.name + "/", depth + 1, maxDepth, arr);
                } else if (isVideo(e)) {
                    JSONObject o = new JSONObject();
                    o.put("uri", e.uri.toString());
                    o.put("name", e.name);
                    o.put("folder", path);
                    o.put("size", e.size);
                    o.put("modified", e.modified);
                    arr.put(o);
                }
            } catch (Exception ignored) {}
        }
    }

    public static JSONArray listDir(ContentResolver cr, Uri tree, String docId) throws Exception {
        JSONArray arr = new JSONArray();
        if (docId == null || docId.isEmpty()) docId = DocumentsContract.getTreeDocumentId(tree);
        for (Entry e : children(cr, tree, docId)) {
            JSONObject o = new JSONObject();
            o.put("docId", e.docId);
            o.put("uri", e.uri.toString());
            o.put("name", e.name);
            o.put("dir", e.isDir());
            o.put("video", !e.isDir() && isVideo(e));
            o.put("size", e.size);
            o.put("modified", e.modified);
            arr.put(o);
        }
        return arr;
    }

    /** Folder named {@code name} under {@code parent}, made if missing. Returns its document Uri. */
    public static Uri dir(ContentResolver cr, Uri tree, Uri parent, String name) throws Exception {
        String pid = DocumentsContract.getDocumentId(parent);
        for (Entry e : children(cr, tree, pid)) {
            if (e.isDir() && name.equalsIgnoreCase(e.name)) return e.uri;
        }
        Uri made = DocumentsContract.createDocument(cr, parent, Document.MIME_TYPE_DIR, name);
        if (made == null) throw new Exception("Could not make folder " + name);
        return made;
    }

    /** Write a file at tree/a/b/name, replacing a file with the same name. */
    public static Uri write(ContentResolver cr, Uri tree, String[] folders, String name, String mime, byte[] data) throws Exception {
        Uri parent = rootDoc(tree);
        for (String f : folders) if (f != null && !f.isEmpty()) parent = dir(cr, tree, parent, f);
        String pid = DocumentsContract.getDocumentId(parent);
        Uri target = null;
        for (Entry e : children(cr, tree, pid)) if (!e.isDir() && name.equals(e.name)) { target = e.uri; break; }
        if (target == null) target = DocumentsContract.createDocument(cr, parent, mime, name);
        if (target == null) throw new Exception("Could not make file " + name);
        try (OutputStream os = cr.openOutputStream(target, "wt")) {
            if (os == null) throw new Exception("Could not open " + name);
            os.write(data);
        }
        return target;
    }

    /** Open an output stream for a new file at tree/a/b/name. */
    public static OutputStream create(ContentResolver cr, Uri tree, String[] folders, String name, String mime) throws Exception {
        Uri parent = rootDoc(tree);
        for (String f : folders) if (f != null && !f.isEmpty()) parent = dir(cr, tree, parent, f);
        String pid = DocumentsContract.getDocumentId(parent);
        Uri target = null;
        for (Entry e : children(cr, tree, pid)) if (!e.isDir() && name.equals(e.name)) { target = e.uri; break; }
        if (target == null) target = DocumentsContract.createDocument(cr, parent, mime, name);
        if (target == null) throw new Exception("Could not make file " + name);
        OutputStream os = cr.openOutputStream(target, "wt");
        if (os == null) throw new Exception("Could not open " + name);
        return os;
    }
}
