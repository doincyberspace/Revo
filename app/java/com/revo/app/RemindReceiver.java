package com.revo.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONObject;

/**
 * Fires the task reminder notification and handles its 完成 / 稍后 actions. Not exported:
 * only the app itself (AlarmManager) and BootReceiver deliver to it.
 */
public class RemindReceiver extends BroadcastReceiver {
    static final String CHANNEL_ID = "remind";
    static final String EXTRA_TASK_ID = "taskId";
    static final String EXTRA_TEXT = "text";

    private static final String ACTION_COMPLETE = "com.revo.app.action.COMPLETE_REMIND";
    private static final String ACTION_SNOOZE = "com.revo.app.action.SNOOZE_REMIND";

    @Override
    public void onReceive(final Context context, Intent intent) {
        String action = intent.getAction();
        final String taskId = intent.getStringExtra(EXTRA_TASK_ID);
        final String text = intent.getStringExtra(EXTRA_TEXT);
        if (taskId == null) return;

        if (ACTION_COMPLETE.equals(action) || ACTION_SNOOZE.equals(action)) {
            cancelNotification(context, taskId);
            final PendingResult pr = goAsync();
            final Context app = context.getApplicationContext();
            final Api api = new Api(app);
            if (ACTION_COMPLETE.equals(action)) {
                JSONObject body = new JSONObject();
                try { body.put("today", Models.localToday()); } catch (Exception ignored) {}
                api.call("POST", "/api/tasks/" + taskId + "/toggle", body, new Api.Callback() {
                    @Override public void onResult(JSONObject res, ApiException err) {
                        pr.finish();
                    }
                });
            } else {
                final String remindAt = Models.localNowPlusMinutes(15);
                JSONObject body = new JSONObject();
                try { body.put("remindAt", remindAt); } catch (Exception ignored) {}
                api.call("PATCH", "/api/tasks/" + taskId, body, new Api.Callback() {
                    @Override public void onResult(JSONObject res, ApiException err) {
                        // reschedule locally even on failure; the next refresh reconciles with the server
                        Reminders.snooze(app, taskId, text, remindAt);
                        pr.finish();
                    }
                });
            }
            return;
        }

        showNotification(context, taskId, text);
    }

    private static void showNotification(Context ctx, String taskId, String text) {
        if (Build.VERSION.SDK_INT >= 33
                && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "任务提醒",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("任务到期提醒");
            nm.createNotificationChannel(ch);
        }

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, taskId.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent complete = new Intent(ctx, RemindReceiver.class);
        complete.setAction(ACTION_COMPLETE);
        complete.putExtra(EXTRA_TASK_ID, taskId);
        complete.putExtra(EXTRA_TEXT, text == null ? "" : text);
        PendingIntent completePi = PendingIntent.getBroadcast(ctx, (taskId + "#done").hashCode(), complete,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent snooze = new Intent(ctx, RemindReceiver.class);
        snooze.setAction(ACTION_SNOOZE);
        snooze.putExtra(EXTRA_TASK_ID, taskId);
        snooze.putExtra(EXTRA_TEXT, text == null ? "" : text);
        PendingIntent snoozePi = PendingIntent.getBroadcast(ctx, (taskId + "#snooze").hashCode(), snooze,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx);
        b.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("任务提醒")
                .setContentText(text == null || text.length() == 0 ? "任务到期" : text)
                .setContentIntent(openPi)
                .setAutoCancel(true)
                .addAction(0, "完成", completePi)
                .addAction(0, "稍后", snoozePi);
        if (Build.VERSION.SDK_INT < 26) {
            b.setPriority(Notification.PRIORITY_HIGH);
            b.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
        }
        nm.notify(taskId.hashCode(), b.build());
    }

    private static void cancelNotification(Context ctx, String taskId) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(taskId.hashCode());
    }
}
