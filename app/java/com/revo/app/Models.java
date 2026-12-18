package com.revo.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/** Data models parsed from the server JSON contract. */
final class Models {
    static final String[] PERIOD_VALUES = {"daily", "weekly", "semimonthly", "monthly", "halfyearly", "custom"};
    static final String[] PERIOD_LABELS = {"每日", "每周", "每半月", "每月", "每半年", "自定义"};

    private Models() {}

    static class Task {
        String id;
        String type;          // daily | once | long
        String period;        // daily only: daily|weekly|semimonthly|monthly|halfyearly|custom
        int periodDays = -1;  // daily only, when period == custom
        String parentId;
        String text;
        String priority;      // high | mid | low
        long createdAt;
        int order;
        boolean done;
        long doneAt;          // 0 = null
        boolean archived;
        String remindAt;      // 'YYYY-MM-DDTHH:mm' local datetime, or null

        static Task fromJSON(JSONObject o) {
            Task t = new Task();
            t.id = o.optString("id");
            t.type = o.optString("type");
            t.period = o.has("period") && !o.isNull("period") ? o.optString("period") : null;
            t.periodDays = o.has("periodDays") && !o.isNull("periodDays") ? o.optInt("periodDays", -1) : -1;
            t.parentId = o.isNull("parentId") ? null : o.optString("parentId");
            t.text = o.optString("text");
            t.priority = o.optString("priority", "mid");
            t.createdAt = o.optLong("createdAt", 0);
            t.order = o.optInt("order", 0);
            t.done = o.optBoolean("done", false);
            t.doneAt = o.isNull("doneAt") ? 0 : o.optLong("doneAt", 0);
            t.archived = o.optBoolean("archived", false);
            t.remindAt = o.has("remindAt") && !o.isNull("remindAt") ? o.optString("remindAt") : null;
            return t;
        }

        boolean isDaily() { return "daily".equals(type); }
        boolean isLong() { return "long".equals(type); }
    }

    static class Completion {
        String id;
        String taskId;
        String date; // YYYY-MM-DD
        long at;

        static Completion fromJSON(JSONObject o) {
            Completion c = new Completion();
            c.id = o.optString("id");
            c.taskId = o.optString("taskId");
            c.date = o.optString("date");
            c.at = o.optLong("at", 0);
            return c;
        }
    }

    static class AppState {
        String username;
        String today;
        long serverTime;
        List<Task> tasks = new ArrayList<>();
        List<Completion> completions = new ArrayList<>();

        static AppState fromJSON(JSONObject o) {
            AppState s = new AppState();
            s.username = o.optString("username", null);
            s.today = o.optString("today", localToday());
            s.serverTime = o.optLong("serverTime", 0);
            JSONArray ta = o.optJSONArray("tasks");
            if (ta != null) for (int i = 0; i < ta.length(); i++) {
                JSONObject to = ta.optJSONObject(i);
                if (to != null) s.tasks.add(Task.fromJSON(to));
            }
            JSONArray ca = o.optJSONArray("completions");
            if (ca != null) for (int i = 0; i < ca.length(); i++) {
                JSONObject co = ca.optJSONObject(i);
                if (co != null) s.completions.add(Completion.fromJSON(co));
            }
            return s;
        }
    }

    static int prioWeight(String p) {
        if ("high".equals(p)) return 0;
        if ("low".equals(p)) return 2;
        return 1;
    }

    static String prioNext(String p) {
        if ("high".equals(p)) return "mid";
        if ("mid".equals(p)) return "low";
        return "high";
    }

    static String prioLabel(String p) {
        if ("high".equals(p)) return "高";
        if ("low".equals(p)) return "低";
        return "中";
    }

    static void sortTasks(List<Task> list) {
        Collections.sort(list, new Comparator<Task>() {
            @Override public int compare(Task a, Task b) {
                return Integer.compare(a.order, b.order);
            }
        });
    }

    static String localToday() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    /** Parses a local 'YYYY-MM-DDTHH:mm' string to epoch millis; 0 when null or invalid. */
    static long remindAtMillis(String remindAt) {
        if (remindAt == null || remindAt.length() == 0) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US);
            Date d = f.parse(remindAt);
            return d == null ? 0 : d.getTime();
        } catch (Exception e) {
            return 0;
        }
    }

    /** Local 'YYYY-MM-DDTHH:mm' for now plus the given minutes (used by 稍后). */
    static String localNowPlusMinutes(int minutes) {
        Calendar c = Calendar.getInstance();
        c.add(Calendar.MINUTE, minutes);
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US).format(c.getTime());
    }

    // ---------- period helpers (fixed tasks) ----------

    static String periodIndexToValue(int idx) {
        if (idx < 0 || idx >= PERIOD_VALUES.length) return "daily";
        return PERIOD_VALUES[idx];
    }

    static int periodValueToIndex(String p) {
        if (p == null) return 0;
        for (int i = 0; i < PERIOD_VALUES.length; i++) if (PERIOD_VALUES[i].equals(p)) return i;
        return 0;
    }

    /** Marker shown before the text of a fixed task, e.g. [每日] / [每3天]. */
    static String periodMarker(Task t) {
        if (!t.isDaily()) return "";
        String p = t.period == null ? "daily" : t.period;
        switch (p) {
            case "weekly": return "[每周]";
            case "semimonthly": return "[每半月]";
            case "monthly": return "[每月]";
            case "halfyearly": return "[每半年]";
            case "custom": return "[每" + (t.periodDays > 0 ? t.periodDays : 3) + "天]";
            default: return "[每日]";
        }
    }

    /** Start date (inclusive, YYYY-MM-DD) of the current period window ending at today. */
    static String periodWindowStart(String period, int periodDays, String today) {
        String p = period == null ? "daily" : period;
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        TimeZone utc = TimeZone.getTimeZone("GMT");
        f.setTimeZone(utc);
        Calendar c = Calendar.getInstance(utc);
        try {
            java.util.Date d = f.parse(today);
            if (d != null) c.setTime(d);
        } catch (Exception ignored) {
            return today;
        }
        switch (p) {
            case "weekly": {
                int dow = c.get(Calendar.DAY_OF_WEEK); // SUNDAY=1 .. SATURDAY=7
                int back = (dow + 5) % 7;               // Monday -> 0, Sunday -> 6
                c.add(Calendar.DAY_OF_MONTH, -back);
                break;
            }
            case "semimonthly": {
                int dom = c.get(Calendar.DAY_OF_MONTH);
                c.set(Calendar.DAY_OF_MONTH, dom <= 15 ? 1 : 16);
                break;
            }
            case "monthly": {
                c.set(Calendar.DAY_OF_MONTH, 1);
                break;
            }
            case "halfyearly": {
                int m = c.get(Calendar.MONTH); // 0-based
                c.set(Calendar.DAY_OF_MONTH, 1);
                c.set(Calendar.MONTH, m < 6 ? Calendar.JANUARY : Calendar.JULY);
                break;
            }
            case "custom": {
                int n = periodDays > 0 ? periodDays : 1;
                c.add(Calendar.DAY_OF_MONTH, -(n - 1));
                break;
            }
            default:
                return today; // daily
        }
        return f.format(c.getTime());
    }

    /** Fixed-task done rule: any completion inside the current window ending today. */
    static boolean isDoneInWindow(Task t, List<Completion> comps, String today) {
        if (!t.isDaily()) return t.done;
        String start = periodWindowStart(t.period, t.periodDays, today);
        for (Completion c : comps) {
            if (c.taskId.equals(t.id) && c.date != null
                    && c.date.compareTo(start) >= 0 && c.date.compareTo(today) <= 0) return true;
        }
        return false;
    }

    /** Latest completion of the task inside the current window, or null. */
    static Completion latestInWindow(Task t, List<Completion> comps, String today) {
        if (!t.isDaily()) return null;
        String start = periodWindowStart(t.period, t.periodDays, today);
        Completion best = null;
        for (Completion c : comps) {
            if (!c.taskId.equals(t.id) || c.date == null) continue;
            if (c.date.compareTo(start) < 0 || c.date.compareTo(today) > 0) continue;
            if (best == null || c.date.compareTo(best.date) >= 0) best = c;
        }
        return best;
    }

    static List<Task> tasksOfType(AppState s, String type, boolean archived) {
        List<Task> out = new ArrayList<>();
        for (Task t : s.tasks) if (type.equals(t.type) && t.archived == archived) out.add(t);
        return out;
    }
}
