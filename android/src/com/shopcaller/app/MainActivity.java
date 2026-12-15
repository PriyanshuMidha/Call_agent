package com.shopcaller.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;
import android.webkit.WebChromeClient;
import android.webkit.URLUtil;
import android.os.Environment;
import android.app.DownloadManager;
import android.widget.FrameLayout;
import android.view.WindowInsetsController;
import android.view.WindowInsets;
import android.os.Build;
import android.graphics.Insets;
import android.graphics.Color;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Shop Caller app: the website in a full-screen WebView, plus what a website alone cannot do.
 *
 * FLAG_SECURE: Android blocks screenshots and screen recording of this app (they come out black),
 * and hides its preview in the recent-apps screen.
 */
public class MainActivity extends Activity {
    private WebView web;
    private String home;
    private SimCaller simCaller;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);

        home = getString(R.string.app_url);
        web = new WebView(this);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        // Android 15 draws apps under the status bar and the gesture bar. Keep the page between them
        // (else the top bar's Refresh / Log out sit under the clock and can't be tapped), and above
        // the keyboard so the remarks box stays visible while typing.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        root.addView(web, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
                return WindowInsets.CONSUMED;
            });
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(light, light); // dark icons on the white bars
            }
        }
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(Color.WHITE);
            getWindow().setNavigationBarColor(Color.WHITE);
            if (Build.VERSION.SDK_INT < 30) {
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | (Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
            }
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " ShopCallerApp/1.0");
        CookieManager.getInstance().setAcceptCookie(true);

        // Free SIM calling: the page calls ShopCallerNative.call(shopId); see SimCaller.java.
        simCaller = new SimCaller(this, web, home);
        web.addJavascriptInterface(simCaller, "ShopCallerNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                // Our own site stays inside the app.
                if (Uri.parse(home).getHost().equals(u.getHost())) return false;
                // tel:, mailto:, other sites: hand to the phone's own apps.
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (!req.isForMainFrame()) return;
                String html = "<html><body style='font-family:sans-serif;text-align:center;padding:60px 24px;color:#333'>"
                    + "<div style='font-size:42px'>📶</div><h2>Can't reach Shop Caller</h2>"
                    + "<p style='color:#777'>Check your internet connection.</p>"
                    + "<button onclick=\"location.href='" + home + "'\" style='font-size:17px;padding:12px 28px;"
                    + "border:0;border-radius:10px;background:#3b4cca;color:#fff'>Try again</button></body></html>";
                view.loadDataWithBaseURL(home, html, "text/html", "utf-8", null);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap icon) {
                CookieManager.getInstance().flush();
            }
        });

        // Let pages show alert()/confirm() (a bare WebView silently answers "no" to confirm()).
        web.setWebChromeClient(new WebChromeClient());

        // CSV exports: save to the phone's Downloads folder, logged in as the current user.
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> {
            try {
                String name = URLUtil.guessFileName(url, disposition, mime);
                DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) r.addRequestHeader("Cookie", cookie);
                r.addRequestHeader("User-Agent", userAgent);
                r.setMimeType(mime);
                r.setTitle(name);
                r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (Build.VERSION.SDK_INT >= 29) r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                else r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(r);
                Toast.makeText(this, "Downloading " + name + " (see Downloads)", Toast.LENGTH_LONG).show();
            } catch (Exception e) {
                Toast.makeText(this, "Download failed: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });

        if (saved != null) web.restoreState(saved);
        else web.loadUrl(home);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        simCaller.onPermissionResult(requestCode);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (simCaller != null) { simCaller.setVisible(true); simCaller.onResume(); }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (simCaller != null) simCaller.setVisible(false);
        CookieManager.getInstance().flush(); // stay logged in after the app is closed
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}
