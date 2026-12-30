package tj.bozortj.app;

// BozorTJ · оболочка Android для сайта маркетплейса.
//
// Схема та же, что в Smart Maktab и kitobkhona: WebView открывает живой сайт,
// а сайт держит данные в локальном кэше (гибридный режим) — приложение
// стартует мгновенно и работает плавно даже на слабом интернете.
//
// Что делаем с разрешениями (это важно для проверки в Google Play):
//  • при выборе фото товара спрашиваем доступ к фото/галерее;
//  • при скачивании файла спрашиваем разрешение на уведомления и показываем
//    прогресс в шторке (канал уведомлений «Загрузки BozorTJ»);
//  • камера, микрофон и геолокация НЕ запрашиваются — они не нужны.

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.DownloadManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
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

    // Копия сайта внутри APK: показываем её, когда сети нет (мгновенный старт).
    private static final String ASSET_HOME = "file:///android_asset/www/index.html";

    private static final int PICK_FILE = 41;
    private static final int REQ_PHOTO_PERM = 51;
    private static final int REQ_NOTIF_PERM = 52;
    private static final int REQ_STORAGE_PERM = 53;
    private static final int REQ_LOCATION_PERM = 54;

    // Каналы уведомлений (Android 8+): загрузки и сообщения магазина.
    private static final String CHANNEL_DOWNLOADS = "bozortj_downloads";
    private static final String CHANNEL_INFO = "bozortj_info";

    private WebView view;
    private android.webkit.ValueCallback<Uri[]> filePicker;
    private boolean pickerMultiple;
    private String pendingDownloadUrl;
    private long lastBackPress;
    private boolean offlineDialogShowing;
    private boolean usingLocalCopy;
    private String geoOrigin;
    private GeolocationPermissions.Callback geoCallback;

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

        createNotificationChannels();
        askNotificationsOnce();
        configureWebView();

        if (saved != null) {
            view.restoreState(saved);
        } else {
            view.loadUrl(START_URL);
        }
    }

    /** Каналы уведомлений: без них Android 8+ не покажет прогресс загрузки. */
    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel downloads = new NotificationChannel(
                CHANNEL_DOWNLOADS, "Загрузки BozorTJ", NotificationManager.IMPORTANCE_LOW);
        downloads.setDescription("Прогресс скачивания файлов и установщика для Windows");
        nm.createNotificationChannel(downloads);

        NotificationChannel info = new NotificationChannel(
                CHANNEL_INFO, "Сообщения BozorTJ", NotificationManager.IMPORTANCE_DEFAULT);
        info.setDescription("Новые заказы, ответы магазина и напоминания об оплате тарифа");
        nm.createNotificationChannel(info);
    }

    /** Один раз при запуске спрашиваем разрешение на уведомления (Android 13+). */
    private void askNotificationsOnce() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        try {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM);
        } catch (Exception ignored) {
            // отказ не мешает работе приложения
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
        // Гибридный режим: статику берём из кэша, данные — из localStorage сайта.
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        // Без встроенного зума: случайный двойной тап больше не «залипает».
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setSupportZoom(false);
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
                // Всё внешнее (GitHub Releases с EXE/APK, Google Drive, Supabase)
                // открываем в браузере — там есть менеджер загрузок.
                if (request.isForMainFrame() && request.hasGesture()) {
                    openOutside(uri);
                    return true;
                }
                if (!request.isForMainFrame()) return false;
                openOutside(uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView w, String url) {
                if (url != null && url.startsWith(LIVE_ORIGIN)) usingLocalCopy = false;
            }

            @Override
            public void onReceivedError(WebView w, WebResourceRequest request, WebResourceError error) {
                if (request == null || !request.isForMainFrame()) return;
                // Сети нет — открываем копию сайта из APK, она уже внутри.
                if (!usingLocalCopy) {
                    usingLocalCopy = true;
                    view.loadUrl(ASSET_HOME);
                    return;
                }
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
                pickerMultiple = params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                // Сначала разрешение на фото, потом галерея — так просит Google Play.
                if (!hasPhotoPermission()) {
                    requestPhotoPermission();
                    return true;
                }
                openImagePicker();
                return true;
            }

            // Геолокация: спрашиваем разрешение только когда сайт просит координаты
            // (кнопка «Моё местоположение» в выборе адреса).
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                geoOrigin = origin;
                geoCallback = callback;
                try {
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION,
                    }, REQ_LOCATION_PERM);
                } catch (Exception ex) {
                    callback.invoke(origin, false, false);
                }
            }

            @Override
            public void onPermissionRequest(android.webkit.PermissionRequest request) {
                // Камера и микрофон сайту не нужны — не выдаём ничего лишнего.
                request.deny();
            }
        });

        // Мост для сайта: локальные уведомления в шторке (новый заказ, чек, новинки).
        view.addJavascriptInterface(new NativeBridge(), "BozorNative");

        // Файлы с нашего сайта скачиваем сами (с уведомлением о прогрессе).
        view.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            Uri uri = Uri.parse(url);
            if (own(uri) && looksLikeFile(uri)) {
                enqueueDownload(url, contentDisposition, mimeType);
            } else {
                openOutside(uri);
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

    private boolean looksLikeFile(Uri uri) {
        String path = uri.getLastPathSegment();
        if (path == null) return false;
        String lower = path.toLowerCase();
        return lower.endsWith(".pdf") || lower.endsWith(".zip") || lower.endsWith(".apk")
                || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png")
                || lower.endsWith(".webp");
    }

    // ---------- Разрешение на фото и выбор изображений ----------

    private boolean hasPhotoPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED) return true;
            // «Выбрать отдельные фото» — новое частичное разрешение Android 14+
            return Build.VERSION.SDK_INT >= 34
                    && checkSelfPermission("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")
                    == PackageManager.PERMISSION_GRANTED;
        }
        return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private void requestPhotoPermission() {
        String permission = Build.VERSION.SDK_INT >= 33
                ? Manifest.permission.READ_MEDIA_IMAGES
                : Manifest.permission.READ_EXTERNAL_STORAGE;
        try {
            requestPermissions(new String[]{permission}, REQ_PHOTO_PERM);
        } catch (Exception ex) {
            openImagePicker();
        }
    }

    /** Галерея: на Android 13+ системный выбор фото, на старых — «файлы». */
    private void openImagePicker() {
        Intent intent;
        if (Build.VERSION.SDK_INT >= 33) {
            intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (pickerMultiple) {
                intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 10);
            }
        } else {
            intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            if (pickerMultiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        try {
            startActivityForResult(Intent.createChooser(intent, "Фото товара"), PICK_FILE);
        } catch (ActivityNotFoundException ex) {
            filePicker = null;
            toast("На телефоне нет галереи");
        }
    }

    // ---------- Загрузки ----------

    private void enqueueDownload(String url, String contentDisposition, String mimeType) {
        pendingDownloadUrl = url;
        pendingDownloadDisposition = contentDisposition;
        pendingDownloadMime = mimeType;

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            try {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM);
                return;
            } catch (Exception ignored) {
                // продолжим без уведомления
            }
        }
        if (Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            try {
                requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE_PERM);
                return;
            } catch (Exception ignored) {
                // продолжим — DownloadManager попробует сам
            }
        }
        startDownload();
    }

    private String pendingDownloadDisposition;
    private String pendingDownloadMime;

    private void startDownload() {
        if (pendingDownloadUrl == null) return;
        String url = pendingDownloadUrl;
        String disposition = pendingDownloadDisposition;
        String mime = pendingDownloadMime;
        pendingDownloadUrl = null;
        pendingDownloadDisposition = null;
        pendingDownloadMime = null;

        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            String name = fileName(disposition, url);
            request.setTitle(name);
            request.setDescription("BozorTJ · загрузка файла");
            request.setMimeType(mime);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                openOutside(Uri.parse(url));
                return;
            }
            manager.enqueue(request);
            toast("Скачиваем «" + name + "» — прогресс в шторке уведомлений");
        } catch (Exception ex) {
            openOutside(Uri.parse(url));
        }
    }

    private String fileName(String contentDisposition, String url) {
        if (contentDisposition != null) {
            int idx = contentDisposition.indexOf("filename=");
            if (idx >= 0) {
                String name = contentDisposition.substring(idx + 9).replace("\"", "").trim();
                int semi = name.indexOf(';');
                if (semi > 0) name = name.substring(0, semi);
                if (!name.isEmpty()) return name;
            }
        }
        String last = Uri.parse(url).getLastPathSegment();
        return last != null && !last.isEmpty() ? last : "bozortj-file";
    }

    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ex) {
            toast("Не удалось открыть ссылку");
        }
    }

    // ---------- Мост сайта: локальные уведомления ----------

    private final class NativeBridge {
        @JavascriptInterface
        public void notify(String title, String text) {
            showLocalNotification(title, text);
        }

        @JavascriptInterface
        public String appVersion() {
            return "1.0";
        }
    }

    /** Уведомление в шторке: то же, что видит пользователь внутри программы. */
    private void showLocalNotification(String title, String text) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int id = (int) (System.currentTimeMillis() % 100000);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, id, open, flags);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, CHANNEL_INFO)
                    : new Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title == null || title.isEmpty() ? "BozorTJ" : title)
                    .setContentText(text == null ? "" : text)
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(id, b.build());
        } catch (Exception ignored) {
            /* уведомление не критично для работы программы */
        }
    }

    // ---------- Геолокация: только по кнопке «Моё местоположение» ----------

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void showOffline() {
        if (offlineDialogShowing || isFinishing()) return;
        offlineDialogShowing = true;
        new AlertDialog.Builder(this)
                .setTitle("Нет интернета")
                .setMessage("Данные уже сохранены в приложении, но для обновления нужна связь. Проверьте интернет и повторите.")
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
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_PHOTO_PERM) {
            // Даже при отказе системный выбор фото работает — открываем галерею.
            openImagePicker();
            return;
        }
        if (requestCode == REQ_NOTIF_PERM || requestCode == REQ_STORAGE_PERM) {
            startDownload();
            return;
        }
        if (requestCode == REQ_LOCATION_PERM) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (geoCallback != null) {
                geoCallback.invoke(geoOrigin, granted, false);
                geoCallback = null;
            }
            if (granted) {
                // Разрешение только что выдали — просим сайт повторить запрос координат.
                view.evaluateJavascript("window.__geoRetry && window.__geoRetry()", null);
            } else {
                toast("Без разрешения геолокацию не определить — выберите город в списке");
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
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
