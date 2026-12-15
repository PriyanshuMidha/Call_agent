package com.shopcaller.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Second safety layer for hiding the number: a full-screen call screen drawn OVER the phone's own call
 * page (the way caller-ID apps do), used when the phone won't let the app come back to the front.
 * Needs "Display over other apps". Screenshots of it come out black (FLAG_SECURE).
 */
class CallCover {
    interface Actions {
        void end();
        void speaker(boolean on);
        void openApp();
    }

    private final Context ctx;
    private final WindowManager wm;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private View root;
    private TextView timer;
    private long startedAt;
    private boolean speakerOn;

    CallCover(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.wm = (WindowManager) this.ctx.getSystemService(Context.WINDOW_SERVICE);
    }

    boolean isShowing() { return root != null; }

    void show(String name, String masked, long callStartedAt, Actions actions) {
        if (root != null || !Settings.canDrawOverlays(ctx)) return;
        startedAt = callStartedAt;

        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setBackgroundColor(Color.rgb(25, 32, 70));
        box.setPadding(dp(24), dp(90), dp(24), dp(60));

        TextView avatar = text(name == null || name.isEmpty() ? "?" : name.trim().substring(0, 1).toUpperCase(), 38, true);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.rgb(59, 76, 202));
        avatar.setBackground(circle);
        avatar.setGravity(Gravity.CENTER);
        box.addView(avatar, new LinearLayout.LayoutParams(dp(92), dp(92)));

        TextView title = text(name, 24, true);
        title.setPadding(0, dp(18), 0, 0);
        box.addView(title);
        TextView num = text(masked, 17, false);
        num.setAlpha(0.8f);
        num.setPadding(0, dp(6), 0, 0);
        box.addView(num);
        timer = text("00:00", 16, false);
        timer.setAlpha(0.75f);
        timer.setPadding(0, dp(14), 0, 0);
        box.addView(timer);

        View spacer = new View(ctx);
        box.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        LinearLayout row = new LinearLayout(ctx);
        row.setGravity(Gravity.CENTER);
        TextView speaker = roundButton("🔊", "Speaker", Color.argb(40, 255, 255, 255));
        speaker.setOnClickListener(v -> {
            speakerOn = !speakerOn;
            ((GradientDrawable) speaker.getBackground()).setColor(speakerOn ? Color.rgb(90, 110, 230) : Color.argb(40, 255, 255, 255));
            actions.speaker(speakerOn);
        });
        TextView end = roundButton("✕", "End", Color.rgb(229, 72, 77));
        end.setOnClickListener(v -> actions.end());
        row.addView(speaker);
        View gap = new View(ctx);
        row.addView(gap, new LinearLayout.LayoutParams(dp(56), 1));
        row.addView(end);
        box.addView(row);

        TextView open = text("Open Shop Caller", 14, false);
        open.setAlpha(0.7f);
        open.setPadding(dp(16), dp(26), dp(16), dp(4));
        open.setOnClickListener(v -> actions.openApp());
        box.addView(open);

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_SECURE,
            PixelFormat.OPAQUE);
        lp.gravity = Gravity.TOP;
        try {
            wm.addView(box, lp);
            root = box;
            tick();
        } catch (Exception ignored) { root = null; }
    }

    void hide() {
        ui.removeCallbacksAndMessages(null);
        if (root != null) {
            try { wm.removeView(root); } catch (Exception ignored) { }
            root = null;
        }
        speakerOn = false;
    }

    private void tick() {
        if (root == null) return;
        long s = Math.max(0, (SystemClock.elapsedRealtime() - startedAt) / 1000);
        timer.setText(String.format("%02d:%02d", s / 60, s % 60));
        ui.postDelayed(this::tick, 1000);
    }

    private TextView text(String s, int sp, boolean bold) {
        TextView t = new TextView(ctx);
        t.setText(s);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private TextView roundButton(String icon, String label, int color) {
        TextView b = text(icon + "\n" + label, 15, false);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(color);
        b.setBackground(bg);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(84), dp(84)));
        return b;
    }

    private int dp(int v) {
        return Math.round(v * ctx.getResources().getDisplayMetrics().density);
    }
}
