package com.shopcaller.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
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
        setContentView(web);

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
