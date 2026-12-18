package com.revo.app;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.TextView;

/** Shared visual constants and small view factories (white bg, #D9D9D9 cards, big radii). */
final class Ui {
    static final int WHITE = 0xFFFFFFFF;
    static final int BLACK = 0xFF000000;
    static final int CARD = 0xFFD9D9D9;
    static final int GREEN = 0xFF1B7A2B;
    static final int ACCENT = 0xFF7B5CFF;
    static final int RED = 0xFFFF3B30;
    static final int OVERDUE = 0xFFC62828;
    static final int TEXT = 0xFF000000;
    static final int TEXT_SOFT = 0xFF555555;
    static final int TEXT_FAINT = 0xFF999999;
    static final int DIVIDER = 0xFFE5E5E5;

    static final int NORMAL = Typeface.NORMAL;
    static final int BOLD = Typeface.BOLD;

    private Ui() {}

    static int dp(Context c, int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    static GradientDrawable rounded(Context c, int color, int radiusDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(c, radiusDp));
        return d;
    }

    static GradientDrawable roundedStroke(Context c, int fillColor, int strokeColor, int radiusDp, int strokeDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fillColor);
        d.setCornerRadius(dp(c, radiusDp));
        d.setStroke(dp(c, strokeDp), strokeColor);
        return d;
    }

    static TextView text(Context c, String s, int sp, int color, int style) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTypeface(Typeface.create((String) null, style));
        t.setTextColor(color);
        return t;
    }

    static TextView label(Context c, String s, int sp, int color) {
        TextView t = text(c, s, sp, color, BOLD);
        return t;
    }

    /** Big rounded black button with white label. */
    static TextView blackButton(Context c, String label) {
        TextView b = text(c, label, 15, WHITE, BOLD);
        b.setBackground(rounded(c, BLACK, 12));
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(c, 14), dp(c, 11), dp(c, 11), dp(c, 11));
        b.setClickable(true);
        return b;
    }

    /** Small text button used inside task rows. */
    static TextView rowButton(Context c, String label, int color) {
        TextView b = text(c, label, 12, color, BOLD);
        b.setPadding(dp(c, 6), dp(c, 4), dp(c, 6), dp(c, 4));
        b.setClickable(true);
        b.setFocusable(false);
        return b;
    }

    /** Pill-shaped small badge (priority / period marker). */
    static TextView pill(Context c, String label, int textColor, int borderColor) {
        TextView p = text(c, label, 10, textColor, NORMAL);
        p.setBackground(roundedStroke(c, WHITE, borderColor, 9, 1));
        p.setPadding(dp(c, 6), dp(c, 1), dp(c, 6), dp(c, 1));
        p.setClickable(true);
        p.setFocusable(false);
        return p;
    }

    static void setVisible(View v, boolean visible) {
        v.setVisibility(visible ? View.VISIBLE : View.GONE);
    }
}
