package io.github.bibilimiter.bookviewer;

// BookViewer Android版：今のアプリ（HTML/JS）をアプリの中に入れて、WebView で動かす。
// ・アプリの中のファイルは https://appassets.androidplatform.net/ の住所で出す（読んだ位置などの保存が使えるように）
// ・ファイルアプリなどで PDF / ZIP をタップしたら、そのファイルを /open/番号 の住所で少しずつ渡す（丸ごと読まない）

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html";
    static final int PICK = 1;

    WebView web;
    FrameLayout root;
    View fullView;
    WebChromeClient.CustomViewCallback fullCallback;
    ValueCallback<Uri[]> pickCallback;

    // タップで開いたファイル（番号ごと）
    static class Opened {
        String name; long size; long mtime; FileChannel ch; ParcelFileDescriptor pfd;
    }
    final Map<String, Opened> files = new HashMap<>();
    volatile String pending;  // まだ画面に渡していないファイルの番号
    volatile boolean pageReady;  // 画面を読みこみ終えた

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(Color.parseColor("#1f2937"));
        getWindow().setNavigationBarColor(Color.parseColor("#111827"));
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#111827"));
        web = makeWeb();
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        takeIntent(getIntent(), false);
        if (saved != null) web.restoreState(saved);
        else web.loadUrl(HOME);
    }

    WebView makeWeb() {
        WebView web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        web.setBackgroundColor(Color.parseColor("#111827"));
        web.addJavascriptInterface(new Bridge(), "BVAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        return web;
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        takeIntent(intent, true);
    }

    @Override
    public void onBackPressed() {
        if (fullView != null) { web.getWebChromeClient().onHideCustomView(); return; }
        if (web.canGoBack()) { web.goBack(); return; }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        for (Opened o : files.values()) closeQuietly(o);
        files.clear();
        if (isFinishing()) {
            File[] old = new File(getCacheDir(), "open").listFiles();
            if (old != null) for (File f : old) f.delete();
        }
        super.onDestroy();
    }

    // ---------------- タップで開いたファイルを受けとる ----------------
    void takeIntent(Intent intent, boolean running) {
        if (intent == null) return;
        Uri uri = null;
        String act = intent.getAction();
        if (Intent.ACTION_VIEW.equals(act)) uri = intent.getData();
        else if (Intent.ACTION_SEND.equals(act)) uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null) return;
        final Uri u = uri;
        final String type = intent.getType();
        intent.setAction(Intent.ACTION_MAIN);  // 画面を作りなおしても、もう一度開かないように
        new Thread(() -> {
            String tok;
            try { tok = open(u, type); } catch (Exception e) { tok = null; showError(e); }
            if (tok == null) return;
            pending = tok;
            if (running || pageReady) runOnUiThread(() -> web.evaluateJavascript("window.bvAndroidOpen && bvAndroidOpen()", null));
        }).start();
    }

    void showError(Exception e) {
        final String msg = "開けませんでした：" + e.getMessage();
        runOnUiThread(() -> new android.app.AlertDialog.Builder(this).setMessage(msg).setPositiveButton("OK", null).show());
    }

    String open(Uri uri, String type) throws IOException {
        Opened o = new Opened();
        o.name = null; o.size = -1; o.mtime = 0;
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0 && !c.isNull(i)) o.name = c.getString(i);
                i = c.getColumnIndex(OpenableColumns.SIZE);
                if (i >= 0 && !c.isNull(i)) o.size = c.getLong(i);
                i = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                if (i >= 0 && !c.isNull(i)) o.mtime = c.getLong(i);
            }
        } catch (Exception ignore) { }
        if (o.name == null) o.name = uri.getLastPathSegment() == null ? "book" : uri.getLastPathSegment().replaceAll("^.*/", "");
        String low = o.name.toLowerCase(Locale.ROOT);
        if (!low.endsWith(".pdf") && !low.endsWith(".zip") && !low.endsWith(".cbz")) {
            String t = type != null ? type : getContentResolver().getType(uri);
            if (t != null && t.contains("pdf")) o.name += ".pdf";
            else if (t != null && (t.contains("zip") || t.contains("cbz") || t.contains("comicbook"))) o.name += ".zip";
        }
        ParcelFileDescriptor pfd = getContentResolver().openFileDescriptor(uri, "r");
        if (pfd == null) throw new IOException("ファイルが開けません");
        FileChannel ch = null;
        if (pfd.getStatSize() >= 0) {
            try {
                ch = new FileInputStream(pfd.getFileDescriptor()).getChannel();
                ch.position(0);
                if (o.size < 0) o.size = ch.size();
            } catch (IOException e) { ch = null; }
        }
        if (ch == null) {
            // 先頭から順にしか読めないファイル（ネットの上のファイルなど）：いったんアプリの中に写す
            closeQuietly(pfd);
            File dir = new File(getCacheDir(), "open");
            dir.mkdirs();
            File f = new File(dir, UUID.randomUUID().toString());
            try (InputStream in = getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(f)) {
                if (in == null) throw new IOException("ファイルが開けません");
                byte[] buf = new byte[1 << 20];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            pfd = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY);
            ch = new FileInputStream(pfd.getFileDescriptor()).getChannel();
            o.size = ch.size();
        }
        o.pfd = pfd; o.ch = ch;
        String tok = UUID.randomUUID().toString();
        synchronized (files) { files.put(tok, o); }
        return tok;
    }

    static void closeQuietly(Opened o) {
        try { if (o.ch != null) o.ch.close(); } catch (IOException ignore) { }
        closeQuietly(o.pfd);
    }
    static void closeQuietly(ParcelFileDescriptor p) {
        try { if (p != null) p.close(); } catch (IOException ignore) { }
    }

    byte[] readRange(String tok, long start, long end) throws IOException {
        Opened o;
        synchronized (files) { o = files.get(tok); }
        if (o == null) throw new IOException("ファイルがもうありません");
        start = Math.max(0, Math.min(start, o.size));
        end = Math.max(start, Math.min(end, o.size));
        ByteBuffer b = ByteBuffer.allocate((int) (end - start));
        long pos = start;
        while (b.hasRemaining()) {
            int n = o.ch.read(b, pos);
            if (n < 0) break;
            pos += n;
        }
        return b.array();
    }

    // ---------------- 画面（JS）から呼ぶもの ----------------
    class Bridge {
        @JavascriptInterface
        public String version() {
            try {
                PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
                return p.versionName;
            } catch (Exception e) { return "?"; }
        }
        @JavascriptInterface
        public boolean hasOpen() { return pending != null; }
        @JavascriptInterface
        public String takeOpen() {
            String tok = pending;
            pending = null;
            if (tok == null) return null;
            Opened o;
            synchronized (files) { o = files.get(tok); }
            if (o == null) return null;
            try {
                JSONObject j = new JSONObject();
                j.put("token", tok); j.put("name", o.name); j.put("size", o.size); j.put("mtime", o.mtime);
                return j.toString();
            } catch (Exception e) { return null; }
        }
        @JavascriptInterface
        public String read(String tok, double start, double end) {
            try { return Base64.encodeToString(readRange(tok, (long) start, (long) end), Base64.NO_WRAP); }
            catch (Exception e) { return null; }
        }
        @JavascriptInterface
        public void keepScreen(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
    }

    // ---------------- アプリの中のファイルと、タップしたファイルを出す ----------------
    class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String path = u.getPath() == null ? "/" : u.getPath();
            if (path.startsWith("/open/")) return serveOpen(path.substring(6), req.getRequestHeaders());
            if (path.equals("/")) path = "/index.html";
            try {
                AssetManager am = getAssets();
                InputStream in = am.open("web" + path);
                Map<String, String> h = new HashMap<>();
                h.put("Cache-Control", "no-cache");
                return new WebResourceResponse(mimeOf(path), null, 200, "OK", h, in);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
            }
        }

        // 画面の部品（WebView の中身）が落ちたときは、アプリごと落とさずに作りなおす
        @Override
        public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
            android.util.Log.w("BookViewer", "render process gone, crash=" + detail.didCrash());
            root.removeView(view);
            view.destroy();
            pageReady = false;
            web = makeWeb();
            root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.loadUrl(HOME);
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
            if (pending != null) view.evaluateJavascript("window.bvAndroidOpen && bvAndroidOpen()", null);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            // PDF の中のリンクなど、ほかの住所はブラウザで開く
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignore) { }
            return true;
        }
    }

    WebResourceResponse serveOpen(String tok, Map<String, String> headers) {
        tok = Uri.decode(tok);
        Opened o;
        synchronized (files) { o = files.get(tok); }
        Map<String, String> h = new HashMap<>();
        if (o == null) return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", h, new ByteArrayInputStream(new byte[0]));
        long start = 0, end = o.size;  // end は含まない
        String range = null;
        for (Map.Entry<String, String> e : headers.entrySet()) if ("range".equalsIgnoreCase(e.getKey())) range = e.getValue();
        boolean part = false;
        if (range != null && range.startsWith("bytes=")) {
            String[] p = range.substring(6).split("-", 2);
            try {
                if (!p[0].isEmpty()) start = Long.parseLong(p[0].trim());
                if (p.length > 1 && !p[1].trim().isEmpty()) end = Long.parseLong(p[1].trim()) + 1;
                part = true;
            } catch (NumberFormatException ignore) { }
        }
        start = Math.max(0, Math.min(start, o.size));
        end = Math.max(start, Math.min(end, o.size));
        h.put("Accept-Ranges", "bytes");
        h.put("Content-Length", String.valueOf(end - start));
        h.put("Cache-Control", "no-store");
        if (part) h.put("Content-Range", "bytes " + start + "-" + (end - 1) + "/" + o.size);
        // 丸ごと読みこまず、少しずつ渡す（大きい本を本棚に取りこむときも、アプリの記憶を使いすぎない）
        return new WebResourceResponse("application/octet-stream", null, part ? 206 : 200, part ? "Partial Content" : "OK", h, new RangeStream(o.ch, start, end));
    }

    // ファイルの start から end（含まない）までを順に読む
    static class RangeStream extends InputStream {
        final FileChannel ch; long pos; final long end;
        RangeStream(FileChannel ch, long start, long end) { this.ch = ch; this.pos = start; this.end = end; }
        @Override public int read() throws IOException {
            byte[] b = new byte[1];
            return read(b, 0, 1) <= 0 ? -1 : (b[0] & 0xff);
        }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (pos >= end) return -1;
            int n = (int) Math.min(len, end - pos);
            int got = ch.read(ByteBuffer.wrap(b, off, n), pos);
            if (got <= 0) return -1;
            pos += got;
            return got;
        }
        @Override public int available() { return (int) Math.min(Integer.MAX_VALUE, end - pos); }
    }

    static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    // ---------------- ファイルを選ぶ画面・画面いっぱい ----------------
    class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (pickCallback != null) pickCallback.onReceiveValue(null);
            pickCallback = cb;
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf", "application/zip", "application/x-zip-compressed", "application/x-cbz", "application/vnd.comicbook+zip", "application/octet-stream"});
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try { startActivityForResult(i, PICK); }
            catch (Exception e) { pickCallback = null; return false; }
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullView != null) { callback.onCustomViewHidden(); return; }
            fullView = view; fullCallback = callback;
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            setBars(false);
        }

        @Override
        public void onHideCustomView() {
            if (fullView == null) return;
            root.removeView(fullView);
            fullView = null;
            if (fullCallback != null) fullCallback.onCustomViewHidden();
            fullCallback = null;
            setBars(true);
        }
    }

    void setBars(boolean show) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (show) c.show(WindowInsets.Type.systemBars());
            else {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(show ? 0 :
                    View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req != PICK) { super.onActivityResult(req, res, data); return; }
        ValueCallback<Uri[]> cb = pickCallback;
        pickCallback = null;
        if (cb == null) return;
        Uri[] out = null;
        if (res == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                out = new Uri[clip.getItemCount()];
                for (int i = 0; i < out.length; i++) out[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) out = new Uri[]{data.getData()};
        }
        cb.onReceiveValue(out);
    }
}
