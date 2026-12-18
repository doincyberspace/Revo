package com.revo.app;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Typeface;
import android.graphics.Bitmap;
import android.graphics.drawable.ColorDrawable;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.DatePicker;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.TimePicker;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;

/** Home page: fixed / once / long sections, create, edit, toggle, archive, delete, long-press drag reorder + nesting. */
class HomeView {
    interface RefreshCallback { void onRefresh(); }
    interface FormValidator { boolean valid(); }

    private static final int INDENT_DP = 22;    // horizontal distance per nesting level
    private static final int MAX_DEPTH = 9;     // nesting depth cap (server limit is 10 levels = depth 9)

    private final Context ctx;
    private final Api api;
    private FrameLayout root;
    private LinearLayout content;
    private Models.AppState state;

    // drag state
    private TaskRow dragRow;
    private ImageView ghost;
    private View indicator;
    private List<TaskRow> dragRows;
    private float dragGrabX, dragGrabY;
    private float ghostBaseX, ghostBaseY;
    private int dragSlot = -1, dragIndent = -1;
    private float dragStartCenterY;

    HomeView(Context ctx, Api api) {
        this.ctx = ctx;
        this.api = api;
    }

    View build() {
        root = new FrameLayout(ctx);
        root.setBackgroundColor(Ui.WHITE);

        PullRefreshScroll scroll = new PullRefreshScroll(ctx, new RefreshCallback() {
            @Override public void onRefresh() { refresh(null); }
        });
        scroll.setFillViewport(true);
        content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 16);
        content.setPadding(pad, pad, pad, Ui.dp(ctx, 28));
        scroll.addView(content, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(scroll, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return root;
    }

    void refresh(final RefreshCallback cb) {
        api.call("GET", "/api/state?today=" + Models.localToday(), null, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) {
                    Toast.makeText(ctx, "加载失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                    if (cb != null) cb.onRefresh();
                    return;
                }
                state = Models.AppState.fromJSON(res);
                render();
                // Re-arm alarm reminders after every successful refresh (this also covers
                // login, since MainActivity triggers a refresh right after login).
                Reminders.rescheduleAll(ctx, state.tasks);
                if (cb != null) cb.onRefresh();
            }
        });
    }

    private void render() {
        content.removeAllViews();
        if (state == null) return;

        TextView title = Ui.text(ctx, "Revo", 26, Ui.BLACK, Ui.BOLD);
        content.addView(title);
        TextView date = Ui.text(ctx, state.today + " · " + state.username, 13, Ui.TEXT_SOFT, Ui.NORMAL);
        ((LinearLayout.LayoutParams) addWithMargin(date, 0, 2)).bottomMargin = Ui.dp(ctx, 10);

        addOverdueBanner();
        addSection("固定任务", "daily");
        addSection("单次任务", "once");
        addSection("长期任务", "long");
    }

    private LinearLayout.LayoutParams addWithMargin(View v, int top, int bottom) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, top);
        lp.bottomMargin = Ui.dp(ctx, bottom);
        content.addView(v, lp);
        return lp;
    }

    private void addSection(String title, final String type) {
        List<Models.Task> tasks = Models.tasksOfType(state, type, false);

        LinearLayout head = new LinearLayout(ctx);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(Ui.label(ctx, title, 17, Ui.BLACK));
        TextView count = Ui.text(ctx, " " + tasks.size(), 13, Ui.TEXT_FAINT, Ui.NORMAL);
        head.addView(count);
        TextView plus = Ui.text(ctx, "＋", 22, Ui.ACCENT, Ui.BOLD);
        plus.setPadding(Ui.dp(ctx, 14), Ui.dp(ctx, 4), Ui.dp(ctx, 4), Ui.dp(ctx, 4));
        plus.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                showCreateDialog(type);
            }
        });
        head.addView(plus, new LinearLayout.LayoutParams(Ui.dp(ctx, 34), Ui.dp(ctx, 30)));
        addWithMargin(head, 8, 4);

        if (tasks.isEmpty()) {
            TextView hint = Ui.text(ctx, "暂无任务", 13, Ui.TEXT_FAINT, Ui.NORMAL);
            hint.setPadding(Ui.dp(ctx, 4), Ui.dp(ctx, 2), 0, 0);
            addWithMargin(hint, 0, 4);
            return;
        }
        if ("long".equals(type)) {
            List<Models.Task> roots = new ArrayList<>();
            for (Models.Task t : tasks) if (t.parentId == null) roots.add(t);
            Models.sortTasks(roots);
            for (Models.Task t : roots) addTree(t, 0, tasks);
        } else {
            Models.sortTasks(tasks);
            for (Models.Task t : tasks) addRow(t, 0);
        }
    }

    private void addTree(Models.Task t, int depth, List<Models.Task> all) {
        addRow(t, depth);
        if (depth >= MAX_DEPTH) return;
        List<Models.Task> children = new ArrayList<>();
        for (Models.Task c : all) if (t.id.equals(c.parentId)) children.add(c);
        Models.sortTasks(children);
        for (Models.Task c : children) addTree(c, depth + 1, all);
    }

    private void addRow(Models.Task t, int depth) {
        TaskRow row = new TaskRow(t, depth);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 8);
        content.addView(row, lp);
    }

    // ---------- actions ----------

    private void toggleTask(Models.Task t) {
        JSONObject body = new JSONObject();
        try { body.put("today", state.today); } catch (Exception ignored) {}
        api.call("POST", "/api/tasks/" + t.id + "/toggle", body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                refresh(null);
            }
        });
    }

    private void cyclePriority(Models.Task t) {
        JSONObject body = new JSONObject();
        try { body.put("priority", Models.prioNext(t.priority)); } catch (Exception ignored) {}
        api.call("PATCH", "/api/tasks/" + t.id, body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                refresh(null);
            }
        });
    }

    private void archiveTask(Models.Task t) {
        JSONObject body = new JSONObject();
        try { body.put("archived", true); } catch (Exception ignored) {}
        api.call("POST", "/api/tasks/" + t.id + "/archive", body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                refresh(null);
            }
        });
    }

    private void deleteTask(final Models.Task t) {
        new AlertDialog.Builder(ctx)
                .setTitle("删除任务")
                .setMessage("删除该任务及其全部子任务？")
                .setPositiveButton("删除", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        api.call("DELETE", "/api/tasks/" + t.id, null, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                                refresh(null);
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------- overdue banner ----------

    /** Card at the top of the list for tasks whose reminder time has passed and are not done. */
    private void addOverdueBanner() {
        if (state == null) return;
        long now = System.currentTimeMillis();
        List<Models.Task> overdue = new ArrayList<>();
        for (Models.Task t : state.tasks) {
            if (t.archived || t.remindAt == null) continue;
            if (Models.isDoneInWindow(t, state.completions, state.today)) continue;
            if (Models.remindAtMillis(t.remindAt) <= now) overdue.add(t);
        }
        if (overdue.isEmpty()) return;

        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.OVERDUE, 14, 1));
        int p = Ui.dp(ctx, 12);
        card.setPadding(p, p, p, p);

        card.addView(Ui.text(ctx, "⏰ 到期提醒", 14, Ui.OVERDUE, Ui.BOLD),
                new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        for (final Models.Task t : overdue) {
            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            int rp = Ui.dp(ctx, 4);
            row.setPadding(0, rp, 0, rp);

            TextView text = Ui.text(ctx, t.text, 14, Ui.OVERDUE, Ui.NORMAL);
            row.addView(text, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            blp.leftMargin = Ui.dp(ctx, 8);
            row.addView(rowButton("完成", Ui.GREEN, new View.OnClickListener() {
                @Override public void onClick(View v) { toggleTask(t); }
            }), blp);
            row.addView(rowButton("稍后", Ui.ACCENT, new View.OnClickListener() {
                @Override public void onClick(View v) { snoozeTask(t); }
            }), blp);
            card.addView(row, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        }

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = Ui.dp(ctx, 12);
        content.addView(card, lp);
    }

    /** 稍后 from the banner: push remindAt to now+15 min, then refresh (re-arms the alarm). */
    private void snoozeTask(final Models.Task t) {
        String remindAt = Models.localNowPlusMinutes(15);
        JSONObject body = new JSONObject();
        try {
            body.put("remindAt", remindAt);
        } catch (Exception ignored) {}
        api.call("PATCH", "/api/tasks/" + t.id, body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) {
                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_SHORT).show();
                    return;
                }
                refresh(null);
            }
        });
    }

    // ---------- reminder picker ----------

    /** Small colored action button with a click handler (wraps Ui.rowButton). */
    private TextView rowButton(String label, int color, final View.OnClickListener onClick) {
        TextView b = Ui.rowButton(ctx, label, color);
        b.setOnClickListener(onClick);
        return b;
    }

    /**
     * Adds a 提醒 row to a task dialog. holder[0] holds the current value (null = 不提醒);
     * the row shows the value button plus a 清除 button once a value is set.
     */
    private void addRemindRow(LinearLayout box, final String[] holder) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.addView(Ui.text(ctx, "提醒", 14, Ui.BLACK, Typeface.NORMAL),
                new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        final TextView valueBtn = new Button(ctx);
        valueBtn.setAllCaps(false);
        valueBtn.setTextSize(13);
        valueBtn.setTextColor(Ui.ACCENT);
        valueBtn.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 8, 1));
        valueBtn.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 6), Ui.dp(ctx, 12), Ui.dp(ctx, 6));
        valueBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { pickRemindDateTime(holder, valueBtn); }
        });
        row.addView(valueBtn, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        final TextView clear = Ui.rowButton(ctx, "清除", Ui.RED);
        clear.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                holder[0] = null;
                updateRemindRow(holder, valueBtn, clear);
            }
        });
        row.addView(clear, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        ((LinearLayout.LayoutParams) clear.getLayoutParams()).leftMargin = Ui.dp(ctx, 8);

        updateRemindRow(holder, valueBtn, clear);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 10);
        box.addView(row, lp);
    }

    private void updateRemindRow(String[] holder, TextView valueBtn, TextView clear) {
        valueBtn.setText(holder[0] == null ? "不提醒" : holder[0]);
        clear.setVisibility(holder[0] == null ? View.GONE : View.VISIBLE);
    }

    /** DatePickerDialog followed by TimePickerDialog; writes 'YYYY-MM-DDTHH:mm' into holder[0]. */
    private void pickRemindDateTime(final String[] holder, final TextView valueBtn) {
        final Calendar init = Calendar.getInstance();
        long current = Models.remindAtMillis(holder[0]);
        if (current > 0) init.setTimeInMillis(current);
        new DatePickerDialog(ctx, new DatePickerDialog.OnDateSetListener() {
            @Override public void onDateSet(final DatePicker view, final int year, final int month, final int day) {
                new TimePickerDialog(ctx, new TimePickerDialog.OnTimeSetListener() {
                    @Override public void onTimeSet(TimePicker tp, int hour, int minute) {
                        holder[0] = String.format(Locale.US, "%04d-%02d-%02dT%02d:%02d",
                                year, month + 1, day, hour, minute);
                        valueBtn.setText(holder[0]);
                    }
                }, init.get(Calendar.HOUR_OF_DAY), init.get(Calendar.MINUTE), true).show();
            }
        }, init.get(Calendar.YEAR), init.get(Calendar.MONTH), init.get(Calendar.DAY_OF_MONTH)).show();
    }

    // ---------- dialog helpers ----------

    private LinearLayout dialogBox() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int p = Ui.dp(ctx, 20);
        box.setPadding(p, Ui.dp(ctx, 8), p, 0);
        return box;
    }

    private EditText textField(LinearLayout box, String hint) {
        EditText e = new EditText(ctx);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 12, 1));
        e.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 8);
        box.addView(e, lp);
        return e;
    }

    private Spinner periodSpinner(LinearLayout box, String selected) {
        ArrayAdapter<String> ad = new ArrayAdapter<>(ctx, android.R.layout.simple_spinner_dropdown_item,
                Models.PERIOD_LABELS);
        Spinner sp = new Spinner(ctx);
        sp.setAdapter(ad);
        sp.setSelection(Models.periodValueToIndex(selected));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 8);
        box.addView(sp, lp);
        return sp;
    }

    /** Shows a dialog whose positive button validates the form, fires the API, then closes. */
    private void showFormDialog(AlertDialog.Builder b, final FormValidator v) {
        final AlertDialog ad = b.create();
        ad.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override public void onShow(DialogInterface d) {
                Button pos = ad.getButton(AlertDialog.BUTTON_POSITIVE);
                pos.setOnClickListener(new View.OnClickListener() {
                    @Override public void onClick(View view) {
                        if (v.valid()) ad.dismiss();
                    }
                });
            }
        });
        ad.show();
    }

    // ---------- create dialog ----------

    private void showCreateDialog(final String type) {
        LinearLayout box = dialogBox();
        final EditText input = textField(box, "任务内容");

        final Spinner periodSpin;
        final EditText daysInput;
        if ("daily".equals(type)) {
            periodSpin = periodSpinner(box, "daily");
            daysInput = new EditText(ctx);
            daysInput.setHint("自定义周期天数");
            daysInput.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            daysInput.setSingleLine(true);
            daysInput.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 12, 1));
            daysInput.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = Ui.dp(ctx, 8);
            box.addView(daysInput, lp);
            daysInput.setVisibility(View.GONE);
            periodSpin.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                @Override public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                    daysInput.setVisibility("custom".equals(Models.periodIndexToValue(pos))
                            ? View.VISIBLE : View.GONE);
                }
                @Override public void onNothingSelected(AdapterView<?> p) {}
            });
        } else {
            periodSpin = null;
            daysInput = null;
        }

        final Spinner parentSpin;
        final List<Models.Task> longTasks;
        if ("long".equals(type)) {
            longTasks = Models.tasksOfType(state, "long", false);
            List<String> names = new ArrayList<>();
            names.add("无（顶级任务）");
            for (Models.Task t : longTasks) names.add(t.text);
            ArrayAdapter<String> ad = new ArrayAdapter<>(ctx,
                    android.R.layout.simple_spinner_dropdown_item, names);
            parentSpin = new Spinner(ctx);
            parentSpin.setAdapter(ad);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = Ui.dp(ctx, 8);
            box.addView(parentSpin, lp);
        } else {
            parentSpin = null;
            longTasks = null;
        }

        final String[] remindAt = { null };
        addRemindRow(box, remindAt);

        String title = "daily".equals(type) ? "新建固定任务"
                : "once".equals(type) ? "新建单次任务" : "新建长期任务";
        AlertDialog.Builder b = new AlertDialog.Builder(ctx)
                .setTitle(title)
                .setView(box)
                .setPositiveButton("创建", null)
                .setNegativeButton("取消", null);
        showFormDialog(b, new FormValidator() {
            @Override public boolean valid() {
                String text = input.getText().toString().trim();
                if (text.length() == 0) {
                    Toast.makeText(ctx, "请输入任务内容", Toast.LENGTH_SHORT).show();
                    return false;
                }
                JSONObject body = new JSONObject();
                try {
                    body.put("type", type);
                    body.put("text", text);
                    if ("daily".equals(type)) {
                        String period = Models.periodIndexToValue(periodSpin.getSelectedItemPosition());
                        body.put("period", period);
                        if ("custom".equals(period)) {
                            int days = 0;
                            try { days = Integer.parseInt(daysInput.getText().toString().trim()); } catch (Exception ignored) {}
                            if (days < 1 || days > 3650) {
                                Toast.makeText(ctx, "自定义周期天数需为 1-3650 的整数", Toast.LENGTH_SHORT).show();
                                return false;
                            }
                            body.put("periodDays", days);
                        }
                    }
                    if ("long".equals(type) && parentSpin != null && parentSpin.getSelectedItemPosition() > 0) {
                        body.put("parentId", longTasks.get(parentSpin.getSelectedItemPosition() - 1).id);
                    }
                    body.put("remindAt", remindAt[0] == null ? JSONObject.NULL : remindAt[0]);
                } catch (Exception ignored) {}
                api.call("POST", "/api/tasks", body, new Api.Callback() {
                    @Override public void onResult(JSONObject res, ApiException err) {
                        if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                        refresh(null);
                    }
                });
                return true;
            }
        });
    }

    // ---------- edit dialog ----------

    private void showEditDialog(final Models.Task t) {
        LinearLayout box = dialogBox();
        final EditText input = textField(box, "任务内容");
        input.setText(t.text);
        input.setSelection(t.text.length());

        final Spinner periodSpin;
        final EditText daysInput;
        if (t.isDaily()) {
            periodSpin = periodSpinner(box, t.period == null ? "daily" : t.period);
            daysInput = new EditText(ctx);
            daysInput.setHint("自定义周期天数");
            daysInput.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            daysInput.setSingleLine(true);
            daysInput.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 12, 1));
            daysInput.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
            if (t.periodDays > 0) daysInput.setText(String.valueOf(t.periodDays));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = Ui.dp(ctx, 8);
            box.addView(daysInput, lp);
            daysInput.setVisibility("custom".equals(t.period) ? View.VISIBLE : View.GONE);
            periodSpin.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                @Override public void onItemSelected(AdapterView<?> p, View v, int pos, long id) {
                    daysInput.setVisibility("custom".equals(Models.periodIndexToValue(pos))
                            ? View.VISIBLE : View.GONE);
                }
                @Override public void onNothingSelected(AdapterView<?> p) {}
            });
        } else {
            periodSpin = null;
            daysInput = null;
        }

        final String[] remindAt = { t.remindAt };
        addRemindRow(box, remindAt);

        AlertDialog.Builder b = new AlertDialog.Builder(ctx)
                .setTitle("编辑任务")
                .setView(box)
                .setPositiveButton("保存", null)
                .setNegativeButton("取消", null);
        showFormDialog(b, new FormValidator() {
            @Override public boolean valid() {
                String text = input.getText().toString().trim();
                if (text.length() == 0) {
                    Toast.makeText(ctx, "请输入任务内容", Toast.LENGTH_SHORT).show();
                    return false;
                }
                JSONObject body = new JSONObject();
                try {
                    body.put("text", text);
                    if (t.isDaily() && periodSpin != null) {
                        String period = Models.periodIndexToValue(periodSpin.getSelectedItemPosition());
                        body.put("period", period);
                        if ("custom".equals(period)) {
                            int days = 0;
                            try { days = Integer.parseInt(daysInput.getText().toString().trim()); } catch (Exception ignored) {}
                            if (days < 1 || days > 3650) {
                                Toast.makeText(ctx, "自定义周期天数需为 1-3650 的整数", Toast.LENGTH_SHORT).show();
                                return false;
                            }
                            body.put("periodDays", days);
                        } else {
                            body.put("periodDays", JSONObject.NULL);
                        }
                    }
                    body.put("remindAt", remindAt[0] == null ? JSONObject.NULL : remindAt[0]);
                } catch (Exception ignored) {}
                api.call("PATCH", "/api/tasks/" + t.id, body, new Api.Callback() {
                    @Override public void onResult(JSONObject res, ApiException err) {
                        if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                        refresh(null);
                    }
                });
                return true;
            }
        });
    }

    // ---------- drag ----------

    void onDragStart(TaskRow row) {
        if (dragRow != null || state == null) return;
        dragRow = row;
        dragRows = new ArrayList<>();
        for (int i = 0; i < content.getChildCount(); i++) {
            View c = content.getChildAt(i);
            if (c instanceof TaskRow) dragRows.add((TaskRow) c);
        }

        row.setDrawingCacheEnabled(true);
        Bitmap cache = row.getDrawingCache();
        Bitmap bmp = cache == null ? null : Bitmap.createBitmap(cache);
        row.setDrawingCacheEnabled(false);
        if (bmp == null) { dragRow = null; dragRows = null; return; }

        ghost = new ImageView(ctx);
        ghost.setImageBitmap(bmp);
        int[] rl = new int[2]; root.getLocationOnScreen(rl);
        int[] l = new int[2]; row.getLocationOnScreen(l);
        ghostBaseX = l[0] - rl[0];
        ghostBaseY = l[1] - rl[1];
        dragStartCenterY = l[1] + row.getHeight() / 2f;
        root.addView(ghost, new FrameLayout.LayoutParams(row.getWidth(), row.getHeight()));
        ghost.setX(ghostBaseX);
        ghost.setY(ghostBaseY);
        ghost.setAlpha(0.92f);
        row.setVisibility(View.INVISIBLE);

        indicator = new View(ctx);
        indicator.setBackground(new ColorDrawable(Ui.ACCENT));
        root.addView(indicator, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(ctx, 3)));
        indicator.setVisibility(View.INVISIBLE);
    }

    void onDragMove(TaskRow row, MotionEvent ev) {
        if (dragRow != row || ghost == null) return;
        float dx = ev.getRawX() - dragGrabX;
        float dy = ev.getRawY() - dragGrabY;
        ghost.setX(ghostBaseX + dx);
        ghost.setY(ghostBaseY + dy);
        float ghostCenter = dragStartCenterY + dy;

        List<TaskRow> others = new ArrayList<>();
        for (TaskRow r : dragRows) if (r != dragRow) others.add(r);
        if (others.isEmpty()) {
            dragSlot = 0;
            dragIndent = 0;
            return;
        }

        int slot = 0;
        for (TaskRow r : others) {
            int[] l = new int[2];
            r.getLocationOnScreen(l);
            float center = l[1] + r.getHeight() / 2f;
            if (center < ghostCenter) slot++;
        }
        slot = Math.max(0, Math.min(slot, others.size()));

        int maxIndent = slot > 0 ? others.get(slot - 1).depth + 1 : 0;
        maxIndent = Math.min(maxIndent, MAX_DEPTH);
        if (!dragRow.task.isLong()) maxIndent = 0;

        int indent = Math.round(dx / Ui.dp(ctx, INDENT_DP));
        indent = Math.max(0, Math.min(indent, maxIndent));

        dragSlot = slot;
        dragIndent = indent;

        // indicator position: gap between others[slot-1] and others[slot]
        float gapY;
        if (slot == 0) {
            int[] l = new int[2];
            others.get(0).getLocationOnScreen(l);
            gapY = l[1] - Ui.dp(ctx, 5);
        } else if (slot == others.size()) {
            TaskRow last = others.get(others.size() - 1);
            int[] l = new int[2];
            last.getLocationOnScreen(l);
            gapY = l[1] + last.getHeight() + Ui.dp(ctx, 1);
        } else {
            int[] a = new int[2];
            others.get(slot - 1).getLocationOnScreen(a);
            int[] b = new int[2];
            others.get(slot).getLocationOnScreen(b);
            gapY = (a[1] + others.get(slot - 1).getHeight() + b[1]) / 2f - Ui.dp(ctx, 1);
        }
        int[] cl = new int[2];
        content.getLocationOnScreen(cl);
        int[] rl = new int[2];
        root.getLocationOnScreen(rl);
        float left = cl[0] + indent * Ui.dp(ctx, INDENT_DP);
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) indicator.getLayoutParams();
        lp.leftMargin = Math.round(left - rl[0]);
        lp.topMargin = Math.round(gapY - rl[1]);
        lp.width = Math.max(Ui.dp(ctx, 40), content.getWidth() - Math.round(left - cl[0]));
        indicator.setLayoutParams(lp);
        indicator.setVisibility(View.VISIBLE);
    }

    void onDragEnd(TaskRow row) {
        if (dragRow != row) return;
        if (ghost != null) root.removeView(ghost);
        if (indicator != null) root.removeView(indicator);
        ghost = null;
        indicator = null;
        row.setVisibility(View.VISIBLE);

        final int slot = dragSlot;
        final int indent = dragIndent;
        dragRow = null;
        dragSlot = -1;
        dragIndent = -1;
        if (slot < 0 || dragRows == null) return;

        List<TaskRow> others = new ArrayList<>();
        for (TaskRow r : dragRows) if (r != row) others.add(r);
        if (others.isEmpty()) return;

        String parentId = null;
        if (indent > 0) {
            for (int i = slot - 1; i >= 0; i--) {
                if (others.get(i).depth == indent - 1) {
                    parentId = others.get(i).task.id;
                    break;
                }
            }
        }
        int index = 0;
        for (int i = 0; i < slot; i++) {
            TaskRow r = others.get(i);
            if (!r.task.type.equals(row.task.type)) continue; // server indexes within same type+parent
            String rp = r.task.parentId == null ? null : r.task.parentId;
            boolean sameParent = rp == null ? parentId == null : rp.equals(parentId);
            if (sameParent) index++;
        }

        boolean sameParentAsNow = parentId == null
                ? row.task.parentId == null
                : parentId.equals(row.task.parentId);
        if (sameParentAsNow) {
            List<Models.Task> sibs = siblingsExcluding(row.task, parentId);
            if (sibs.indexOf(row.task) == index) return; // no change
        }
        JSONObject body = new JSONObject();
        try {
            body.put("parentId", parentId == null ? JSONObject.NULL : parentId);
            body.put("index", index);
        } catch (Exception ignored) {}
        api.call("POST", "/api/tasks/" + row.task.id + "/move", body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                refresh(null);
            }
        });
    }

    private List<Models.Task> siblingsExcluding(Models.Task self, String parentId) {
        List<Models.Task> out = new ArrayList<>();
        for (Models.Task t : state.tasks) {
            if (!t.type.equals(self.type) || t.archived || t.id.equals(self.id)) continue;
            String tp = t.parentId == null ? null : t.parentId;
            boolean match = tp == null ? parentId == null : tp.equals(parentId);
            if (match) out.add(t);
        }
        Models.sortTasks(out);
        return out;
    }

    // ---------- task row ----------

    private class TaskRow extends LinearLayout {
        final Models.Task task;
        final int depth;
        float downRawX, downRawY;

        TaskRow(Models.Task t, int depth) {
            super(ctx);
            this.task = t;
            this.depth = depth;
            setOrientation(LinearLayout.HORIZONTAL);
            setGravity(Gravity.CENTER_VERTICAL);
            setBackground(Ui.rounded(ctx, Ui.CARD, 16));
            int pad = Ui.dp(ctx, 10);
            int left = pad + depth * Ui.dp(ctx, INDENT_DP);
            setPadding(left, pad, pad, pad);
            setClickable(true);
            setLongClickable(true);

            final boolean done = t.isDaily()
                    ? Models.isDoneInWindow(t, state.completions, state.today)
                    : t.done;

            CheckBox cb = new CheckBox(ctx);
            cb.setChecked(done);
            cb.setClickable(true);
            cb.setFocusable(false);
            cb.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    toggleTask(task);
                }
            });
            addView(cb, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            boolean overdue = !done && t.remindAt != null
                    && Models.remindAtMillis(t.remindAt) < System.currentTimeMillis();
            if (overdue) {
                TextView clock = Ui.text(ctx, "⏰", 12, Ui.OVERDUE, Ui.NORMAL);
                clock.setClickable(false);
                addView(clock, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
            String label = Models.periodMarker(t) + " " + t.text;
            TextView text = Ui.text(ctx, label, 15,
                    overdue ? Ui.OVERDUE : done ? Ui.TEXT_FAINT : Ui.BLACK, Ui.NORMAL);
            if (done) text.setPaintFlags(text.getPaintFlags() | android.graphics.Paint.STRIKE_THRU_TEXT_FLAG);
            text.setClickable(false);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            tlp.leftMargin = Ui.dp(ctx, 4);
            addView(text, tlp);

            TextView prio = Ui.pill(ctx, Models.prioLabel(t.priority),
                    "high".equals(t.priority) ? Ui.RED : "low".equals(t.priority) ? Ui.TEXT_FAINT : Ui.TEXT_SOFT,
                    "high".equals(t.priority) ? Ui.RED : Ui.TEXT_SOFT);
            prio.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    cyclePriority(task);
                }
            });
            addView(prio, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            TextView archive = Ui.rowButton(ctx, "📦", Ui.BLACK);
            archive.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    archiveTask(task);
                }
            });
            addView(archive, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            TextView del = Ui.rowButton(ctx, "🗑", Ui.RED);
            del.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    deleteTask(task);
                }
            });
            addView(del, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    showEditDialog(task);
                }
            });
        }

        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            if (dragRow == this) {
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_MOVE:
                        onDragMove(this, ev);
                        return true;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        onDragEnd(this);
                        return true;
                    default:
                        return true;
                }
            }
            if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
                downRawX = ev.getRawX();
                downRawY = ev.getRawY();
            }
            return super.onTouchEvent(ev);
        }

        @Override
        public boolean performLongClick() {
            if (dragRow != null) return true;
            dragGrabX = downRawX;
            dragGrabY = downRawY;
            // keep the ScrollView from stealing the touch stream while we drag
            ViewParent p = getParent();
            if (p != null) p.requestDisallowInterceptTouchEvent(true);
            onDragStart(this);
            return true;
        }
    }

    // ---------- pull to refresh ----------

    private class PullRefreshScroll extends ScrollView {

        private final RefreshCallback cb;
        private float downY;
        private boolean pulling;

        PullRefreshScroll(Context c, RefreshCallback cb) {
            super(c);
            this.cb = cb;
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent ev) {
            if (dragRow != null) return super.dispatchTouchEvent(ev); // never steal from an active row drag
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downY = ev.getY();
                    pulling = false;
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (!pulling && !canScrollVertically(-1)
                            && ev.getY() - downY > ViewConfiguration.get(ctx).getScaledTouchSlop()) {
                        pulling = true;
                        // cancel the child touch target so rows/buttons do not act on the pull
                        MotionEvent cancel = MotionEvent.obtain(ev);
                        cancel.setAction(MotionEvent.ACTION_CANCEL);
                        super.dispatchTouchEvent(cancel);
                        cancel.recycle();
                    }
                    break;
                default:
                    break;
            }
            if (pulling) {
                switch (ev.getActionMasked()) {
                    case MotionEvent.ACTION_MOVE:
                        float dy = ev.getY() - downY;
                        if (dy > 0) content.setTranslationY(dy / 2f);
                        return true;
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL:
                        float dy2 = ev.getY() - downY;
                        content.setTranslationY(0);
                        pulling = false;
                        if (dy2 > Ui.dp(ctx, DROP_SLOP_DP)) cb.onRefresh();
                        return true;
                    default:
                        return true;
                }
            }
            return super.dispatchTouchEvent(ev);
        }
    }

    private static final int DROP_SLOP_DP = 64;
}
