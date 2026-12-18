package com.revo.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Schedules task reminder alarms and persists the upcoming list (id, text, remindAt) in
 * SharedPreferences so {@link BootReceiver} can restore them after a reboot.
 */
final class Reminders {
    private static final String PREFS = "revo";
    private static final String KEY_UPCOMING = "upcoming_reminders";
    static final String ACTION_REMIND = "com.revo.app.ACTION_REMIND";

    private Reminders() {}

    /**
     * Cancels previously scheduled alarms, persists the upcoming list, then schedules every
     * future reminder. Exact alarms are used when the system allows them (API 31+ check),
     * otherwise inexact {@code setAndAllowWhileIdle} is used as a fallback.
     */
    static void rescheduleAll(Context ctx, List<Models.Task> tasks) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        for (Models.Task old : readList(prefs)) cancelAlarm(ctx, am, old.id);

        long now = System.currentTimeMillis();
        JSONArray arr = new JSONArray();
        List<Models.Task> upcoming = new ArrayList<>();
        if (tasks != null) {
            for (Models.Task t : tasks) {
                if (t.archived || t.remindAt == null || t.id == null) continue;
                if (Models.remindAtMillis(t.remindAt) <= now) continue;
                upcoming.add(t);
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", t.id);
                    o.put("text", t.text);
                    o.put("remindAt", t.remindAt);
                    arr.put(o);
                } catch (Exception ignored) {}
            }
        }
        prefs.edit().putString(KEY_UPCOMING, arr.toString()).apply();

        for (Models.Task t : upcoming) scheduleAlarm(ctx, am, t.id, t.text, t.remindAt);
    }

    /** Boot restore: re-schedule every persisted reminder that is still in the future (no network). */
    static void restorePersisted(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        for (Models.Task t : readList(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE))) {
            if (Models.remindAtMillis(t.remindAt) > now) {
                scheduleAlarm(ctx, am, t.id, t.text, t.remindAt);
            }
        }
    }

    /**
     * Moves one locally scheduled reminder (稍后): updates the persisted list and re-arms the
     * alarm. The server-side PATCH is issued by the caller; the next refresh reconciles both.
     */
    static void snooze(Context ctx, String taskId, String text, String newRemindAt) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONArray out = new JSONArray();
        boolean found = false;
        for (Models.Task t : readList(prefs)) {
            try {
                if (t.id.equals(taskId)) {
                    found = true;
                    t.remindAt = newRemindAt;
                }
                JSONObject o = new JSONObject();
                o.put("id", t.id);
                o.put("text", t.text);
                o.put("remindAt", t.remindAt);
                out.put(o);
            } catch (Exception ignored) {}
        }
        if (!found) {
            try {
                JSONObject o = new JSONObject();
                o.put("id", taskId);
                o.put("text", text == null ? "" : text);
                o.put("remindAt", newRemindAt);
                out.put(o);
            } catch (Exception ignored) {}
        }
        prefs.edit().putString(KEY_UPCOMING, out.toString()).apply();

        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        cancelAlarm(ctx, am, taskId);
        if (Models.remindAtMillis(newRemindAt) > System.currentTimeMillis()) {
            scheduleAlarm(ctx, am, taskId, text, newRemindAt);
        }
    }

    private static void scheduleAlarm(Context ctx, AlarmManager am, String id, String text, String remindAt) {
        long at = Models.remindAtMillis(remindAt);
        if (at <= System.currentTimeMillis()) return;
        Intent i = new Intent(ctx, RemindReceiver.class);
        i.setAction(ACTION_REMIND);
        i.putExtra(RemindReceiver.EXTRA_TASK_ID, id);
        i.putExtra(RemindReceiver.EXTRA_TEXT, text == null ? "" : text);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, id.hashCode(), i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (exact) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private static void cancelAlarm(Context ctx, AlarmManager am, String taskId) {
        if (taskId == null) return;
        Intent i = new Intent(ctx, RemindReceiver.class);
        i.setAction(ACTION_REMIND);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, taskId.hashCode(), i,
                PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    /** Reads the persisted upcoming list ({id, text, remindAt} entries) as lightweight tasks. */
    private static List<Models.Task> readList(SharedPreferences prefs) {
        List<Models.Task> out = new ArrayList<>();
        String raw = prefs.getString(KEY_UPCOMING, null);
        if (raw == null || raw.length() == 0) return out;
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                Models.Task t = new Models.Task();
                t.id = o.optString("id");
                t.text = o.optString("text");
                t.remindAt = o.isNull("remindAt") ? null : o.optString("remindAt");
                if (t.id.length() > 0) out.add(t);
            }
        } catch (Exception ignored) {}
        return out;
    }
}
