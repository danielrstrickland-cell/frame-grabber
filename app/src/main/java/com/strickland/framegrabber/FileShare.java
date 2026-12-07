package com.strickland.framegrabber;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/** Read-only share of the app's own files (PDFs) to a viewer or the print dialog. */
public class FileShare extends ContentProvider {
    static final String AUTH = "com.strickland.framegrabber.files";

    static Uri uriFor(Context ctx, File f) throws IOException {
        String base = ctx.getFilesDir().getCanonicalPath();
        String p = f.getCanonicalPath();
        if (!p.startsWith(base)) throw new IOException("outside files");
        return new Uri.Builder().scheme("content").authority(AUTH).path(p.substring(base.length())).build();
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        try {
            File base = getContext().getFilesDir();
            File f = new File(base, uri.getPath());
            if (!f.getCanonicalPath().startsWith(base.getCanonicalPath())) throw new FileNotFoundException();
            return f;
        } catch (IOException e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    @Override public boolean onCreate() { return true; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] proj, String sel, String[] args, String sort) {
        try {
            File f = resolve(uri);
            MatrixCursor c = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
            c.addRow(new Object[]{f.getName(), f.length()});
            return c;
        } catch (Exception e) { return null; }
    }

    @Override public String getType(Uri uri) {
        String p = uri.getPath() == null ? "" : uri.getPath().toLowerCase();
        if (p.endsWith(".pdf")) return "application/pdf";
        if (p.endsWith(".jpg")) return "image/jpeg";
        if (p.endsWith(".mp4")) return "video/mp4";
        if (p.endsWith(".apk")) return "application/vnd.android.package-archive";
        return "application/octet-stream";
    }

    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
