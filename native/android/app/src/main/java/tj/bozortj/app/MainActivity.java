package tj.bozortj.app;

// BozorTJ · оболочка Android для сайта маркетплейса.
//
// Схема та же, что в Smart Maktab: WebView открывает живой сайт, фото товаров
// выбираются из галереи, внешние ссылки (GitHub Releases, Google Drive, Supabase)
// уходят в системный браузер, «назад» работает как в браузере.
//
// Что специально НЕ делаем:
//  • не храним копию сайта внутри APK — приложение всегда актуальное;
//  • не включаем FLAG_SECURE — продавцу нужно делать скриншоты товаров;
//  • не запрашиваем лишние разрешения (камера/микрофон/геолокация не нужны).

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

public final class MainActivity extends Activity {

    // Живой сайт маркетплейса на GitHub Pages.
    private static final String LIVE_HOST = "parvizbozor.github.io";
    private static final String LIVE_ORIGIN = "https://" + LIVE_HOST;
    private static final String LIVE_HOME = LIVE_ORIGIN + "/parvizbozor.tj/";
    private static final String START_URL = LIVE_HOME + "index.html";

    private static final int PICK_FILE = 41;

    private WebView view;
    private android.webkit.ValueCallback<Uri[]> filePicker;
    private long lastBackPress;
    private boolean offlineDialogShowing;

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().setStatusBarColor(Color.parseColor("#04121f"));
        getWindow().setNavigationBarColor(Color.parseColor("#04121f"));

        FrameLayout holder = new FrameLayout(this);
        holder.setBackgroundColor(Color.parseColor("#060a14"));

        view = new WebView(this);
        view.setBackgroundColor(Color.parseColor("#060a14"));
        holder.addView(view, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(holder);

        configureWebView();

        if (saved != null) {
            view.restoreState(saved);
        } else {
            view.loadUrl(START_URL);
        }
    }

    private void configureWebView() {
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        // Приложение всегда с актуальной версией сайта — кэш только для статики.
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true);
        WebView.setWebContentsDebuggingEnabled(false);

        view.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView w, String url, Bitmap favicon) {
                offlineDialogShowing = false;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if (own(uri)) return false;
                // Всё внешнее (GitHub Releases с EXE/APK, Google Drive, Supabase,
                // платёжные ссылки) открываем в браузере — там есть загрузки.
                if (request.isForMainFrame() && request.hasGesture()) {
                    openOutside(uri);
                    return true;
                }
                if (!request.isForMainFrame()) return false;
                openOutside(uri);
                return true;
            }

            @Override
            public void onReceivedError(WebView w, WebResourceRequest request,
                                        WebResourceError error) {
                if (request == null || !request.isForMainFrame()) return;
                showOffline();
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView w,
                                             android.webkit.ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePicker != null) return false;
                filePicker = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("image/*");
                    if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(
                            Intent.createChooser(intent, "Фото товара"), PICK_FILE);
                    return true;
                } catch (ActivityNotFoundException ex) {
                    filePicker = null;
                    toast("На телефоне нет галереи");
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(android.webkit.PermissionRequest request) {
                // Сайту камера/микрофон не нужны — не выдаём ничего лишнего.
                request.deny();
            }
        });

        // a[download] и любые прямые файлы — тоже в браузер, у него есть менеджер загрузок.
        view.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException ex) {
                toast("Не удалось открыть ссылку");
            }
        });
    }

    private boolean own(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        if (!"https".equals(uri.getScheme())) return false;
        return host.equals(LIVE_HOST) || host.endsWith("." + LIVE_HOST);
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ex) {
            toast("Не удалось открыть ссылку");
        }
    }

    private void showOffline() {
        if (offlineDialogShowing || isFinishing()) return;
        offlineDialogShowing = true;
        new AlertDialog.Builder(this)
                .setTitle("Нет интернета")
                .setMessage("BozorTJ работает онлайн. Проверьте связь и попробуйте снова.")
                .setPositiveButton("Повторить", (d, which) -> {
                    offlineDialogShowing = false;
                    view.loadUrl(START_URL);
                })
                .setNegativeButton("Закрыть", (d, which) -> finish())
                .show();
    }

    private void toast(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == PICK_FILE) {
            if (filePicker != null) {
                filePicker.onReceiveValue(WebChromeClient.FileChooserParams
                        .parseResult(resultCode, data));
                filePicker = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (view != null) view.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (view != null && view.canGoBack()) {
            view.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2000) {
            super.onBackPressed();
            return;
        }
        lastBackPress = now;
        toast("Нажмите «назад» ещё раз, чтобы выйти");
    }

    @Override
    protected void onDestroy() {
        if (view != null) {
            view.setWebChromeClient(null);
            view.destroy();
            view = null;
        }
        super.onDestroy();
    }
}
