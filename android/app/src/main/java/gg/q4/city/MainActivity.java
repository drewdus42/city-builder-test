package gg.q4.city;

import android.app.Activity;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String VIRTUAL_HOST = "q4city.local";
    private static final String ORIGIN = "https://" + VIRTUAL_HOST;
    private static final String GAME_URL = ORIGIN + "/index.html";
    private static final int BG_COLOR = Color.parseColor("#0D1320");
    private static final int REQ_IMPORT_CITY = 1001;
    private static final int REQ_EXPORT_CITY = 1002;

    private FrameLayout rootLayout;
    private WebView webView;
    private OnBackInvokedCallback backInvokedCallback;
    private long lastBackPressMs = 0L;
    private ValueCallback<Uri[]> fileUploadCallback;
    private byte[] pendingExportBytes;
    private String pendingExportName;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(BG_COLOR);
        setContentView(rootLayout);

        initWebView();
        applyImmersiveMode();
        registerBackHandler();

        webView.loadUrl(GAME_URL);
    }

    private void initWebView() {
        webView = new WebView(this);
        webView.setBackgroundColor(BG_COLOR);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setVerticalScrollBarEnabled(false);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);

        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void exportCity(final String filename, final String base64Data) {
                try {
                    final byte[] data = Base64.decode(base64Data, Base64.DEFAULT);
                    runOnUiThread(() -> {
                        pendingExportBytes = data;
                        pendingExportName = (filename == null || filename.isEmpty()) ? "city.q4city" : filename;
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("application/octet-stream");
                        intent.putExtra(Intent.EXTRA_TITLE, pendingExportName);
                        try {
                            startActivityForResult(intent, REQ_EXPORT_CITY);
                        } catch (Exception e) {
                            pendingExportBytes = null;
                            Toast.makeText(MainActivity.this, "No file picker available", Toast.LENGTH_SHORT).show();
                        }
                    });
                } catch (Exception ignored) {
                }
            }
        }, "Q4Android");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && VIRTUAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    return serveLocalAsset(uri.getPath(), request.getRequestHeaders());
                }
                // Allow PeerJS signaling & Cloudflare TURN Worker for optional Co-op
                if (uri != null && uri.getHost() != null) {
                    String host = uri.getHost().toLowerCase(Locale.ROOT);
                    if (host.endsWith("peerjs.com")
                            || host.equals("junkmech.mute-recipe-079d.workers.dev")) {
                        return null;
                    }
                }
                // Everything else stays 100% offline
                return new WebResourceResponse(
                        "text/plain",
                        "UTF-8",
                        204,
                        "No Content",
                        new HashMap<>(),
                        new ByteArrayInputStream(new byte[0])
                );
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return uri == null || !VIRTUAL_HOST.equalsIgnoreCase(uri.getHost());
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view == webView) {
                    rootLayout.removeView(webView);
                    webView.destroy();
                    initWebView();
                    webView.loadUrl(GAME_URL);
                    return true;
                }
                return super.onRenderProcessGone(view, detail);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // Allow PeerJS WebRTC data channels inside the WebView
                runOnUiThread(() -> {
                    try {
                        request.grant(request.getResources());
                    } catch (Exception ignored) {
                        request.deny();
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (fileUploadCallback != null) {
                    fileUploadCallback.onReceiveValue(null);
                }
                fileUploadCallback = filePathCallback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQ_IMPORT_CITY);
                    return true;
                } catch (Exception e) {
                    fileUploadCallback = null;
                    return false;
                }
            }
        });

        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
    }

    private WebResourceResponse serveLocalAsset(String rawPath, Map<String, String> reqHeaders) {
        String assetPath = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath))
                ? "index.html"
                : rawPath.startsWith("/") ? rawPath.substring(1) : rawPath;

        if (assetPath.contains("..")) {
            return notFound();
        }

        String mime = guessMimeType(assetPath);
        String encoding = isTextMime(mime) ? "UTF-8" : null;

        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", ORIGIN);
        headers.put("Accept-Ranges", "bytes");
        headers.put("Cache-Control", "no-store");

        // Handle HTTP Range requests (used by HTML5 <audio> for MP3 playback)
        String rangeHeader = null;
        if (reqHeaders != null) {
            for (Map.Entry<String, String> entry : reqHeaders.entrySet()) {
                if ("range".equalsIgnoreCase(entry.getKey())) {
                    rangeHeader = entry.getValue();
                    break;
                }
            }
        }

        if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
            try {
                long totalLength = getAssetLength(assetPath);
                if (totalLength > 0) {
                    String spec = rangeHeader.substring("bytes=".length()).trim();
                    int comma = spec.indexOf(',');
                    if (comma >= 0) spec = spec.substring(0, comma).trim();
                    int dash = spec.indexOf('-');
                    long start = 0;
                    long end = totalLength - 1;
                    if (dash >= 0) {
                        String sPart = spec.substring(0, dash).trim();
                        String ePart = spec.substring(dash + 1).trim();
                        if (!sPart.isEmpty()) {
                            start = Long.parseLong(sPart);
                        }
                        if (!ePart.isEmpty()) {
                            end = Math.min(Long.parseLong(ePart), totalLength - 1);
                        }
                    }
                    if (start < 0 || start >= totalLength || end < start) {
                        return notFound();
                    }
                    long length = end - start + 1;
                    InputStream raw = getAssets().open(assetPath);
                    long skipped = 0;
                    while (skipped < start) {
                        long n = raw.skip(start - skipped);
                        if (n <= 0) break;
                        skipped += n;
                    }
                    InputStream bounded = new BoundedInputStream(raw, length);
                    headers.put("Content-Range", "bytes " + start + "-" + end + "/" + totalLength);
                    headers.put("Content-Length", String.valueOf(length));
                    return new WebResourceResponse(mime, encoding, 206, "Partial Content", headers, bounded);
                }
            } catch (Exception ignored) {
                // Fall through to full stream
            }
        }

        try {
            long totalLength = getAssetLength(assetPath);
            if (totalLength > 0) {
                headers.put("Content-Length", String.valueOf(totalLength));
            }
            InputStream stream = getAssets().open(assetPath);
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException e) {
            return notFound();
        }
    }

    private long getAssetLength(String assetPath) {
        try (AssetFileDescriptor afd = getAssets().openFd(assetPath)) {
            return afd.getLength();
        } catch (IOException ignored) {
            return -1;
        }
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Not Found",
                new HashMap<>(),
                new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8))
        );
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.equals("application/javascript")
                || mime.equals("application/json")
                || mime.equals("application/manifest+json")
                || mime.equals("image/svg+xml");
    }

    private static final class BoundedInputStream extends InputStream {
        private final InputStream delegate;
        private long remaining;

        BoundedInputStream(InputStream delegate, long length) {
            this.delegate = delegate;
            this.remaining = length;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = delegate.read();
            if (b != -1) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int toRead = (int) Math.min(len, remaining);
            int n = delegate.read(b, off, toRead);
            if (n > 0) remaining -= n;
            return n;
        }

        @Override
        public void close() throws IOException {
            delegate.close();
        }
    }

    private void registerBackHandler() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            backInvokedCallback = this::handleBackNavigation;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    backInvokedCallback
            );
        }
    }

    private void handleBackNavigation() {
        long now = System.currentTimeMillis();
        if (webView != null) {
            webView.evaluateJavascript(
                    "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true}));",
                    null
            );
        }
        if (now - lastBackPressMs < 1800L) {
            finish();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "Press back again to exit Q4 City", Toast.LENGTH_SHORT).show();
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBackNavigation();
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            );
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveMode();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.evaluateJavascript("window.q4&&window.q4.emit&&window.q4.emit('pause');", null);
            webView.onPause();
            webView.pauseTimers();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.resumeTimers();
            webView.onResume();
            webView.evaluateJavascript("window.q4&&window.q4.emit&&window.q4.emit('resume');", null);
        }
        applyImmersiveMode();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_IMPORT_CITY) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[] { data.getData() };
            }
            if (fileUploadCallback != null) {
                fileUploadCallback.onReceiveValue(results);
                fileUploadCallback = null;
            }
        } else if (requestCode == REQ_EXPORT_CITY) {
            if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null && pendingExportBytes != null) {
                try (OutputStream os = getContentResolver().openOutputStream(data.getData())) {
                    if (os != null) {
                        os.write(pendingExportBytes);
                        os.flush();
                        Toast.makeText(this, "Exported " + pendingExportName, Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(this, "Export failed", Toast.LENGTH_SHORT).show();
                }
            }
            pendingExportBytes = null;
            pendingExportName = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backInvokedCallback);
        }
        if (webView != null) {
            rootLayout.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
