package com.revo.app;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Color;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Archive page: archived tasks grouped by the three sections, with restore / delete. */
class ArchiveView {
    private final Context ctx;
    private final Api api;
    private Models.AppState state;

    private LinearLayout content;
    private TextView loading;

    ArchiveView(Context ctx, Api api) {
        this.ctx = ctx;
        this.api = api;
    }

    View build() {
        ScrollView scroll = new ScrollView(ctx);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Ui.WHITE);

        content = new LinearLayout(ctx);
        content.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 16);
        content.setPadding(pad, pad, pad, Ui.dp(ctx, 28));
        scroll.addView(content, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        loading = Ui.text(ctx, "加载中…", 12, Ui.TEXT_FAINT, Typeface.NORMAL);
        loading.setPadding(0, Ui.dp(ctx, 10), 0, 0);
        loading.setGravity(Gravity.CENTER);
        loading.setVisibility(View.GONE);
        return scroll;
    }

    View loadingView() {
        return loading;
    }

    void refresh() {
        loading.setVisibility(View.VISIBLE);
        api.call("GET", "/api/state?today=" + Models.localToday(), null, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                loading.setVisibility(View.GONE);
                if (err != null) {
                    Toast.makeText(ctx, "刷新失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                    return;
                }
                if (res != null) state = Models.AppState.fromJSON(res);
                render();
            }
        });
    }

    private void render() {
        content.removeAllViews();
        if (state == null) return;

        TextView title = Ui.text(ctx, "归档", 26, Ui.BLACK, Typeface.BOLD);
        content.addView(title);
        TextView sub = Ui.text(ctx, "已完成或手动归档的任务会出现在这里", 12, Ui.TEXT_FAINT, Typeface.NORMAL);
        sub.setPadding(0, Ui.dp(ctx, 2), 0, Ui.dp(ctx, 10));
        content.addView(sub);

        boolean any = false;
        any |= addSection("固定任务", "daily");
        any |= addSection("单次任务", "once");
        any |= addSection("长期任务", "long");
        if (!any) {
            TextView empty = Ui.text(ctx, "暂无已归档任务", 13, Ui.TEXT_FAINT, Typeface.NORMAL);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(0, Ui.dp(ctx, 32), 0, 0);
            content.addView(empty);
        }
    }

    private boolean addSection(String label, String type) {
        List<Models.Task> list = new ArrayList<>();
        for (Models.Task t : state.tasks) {
            if (type.equals(t.type) && t.archived) list.add(t);
        }
        Models.sortTasks(list);

        LinearLayout head = new LinearLayout(ctx);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        hp.topMargin = Ui.dp(ctx, 16);
        hp.bottomMargin = Ui.dp(ctx, 2);
        content.addView(head, hp);
        head.addView(Ui.text(ctx, label, 16, Ui.BLACK, Typeface.BOLD));
        head.addView(Ui.text(ctx, "  " + list.size(), 13, Ui.TEXT_FAINT, Typeface.NORMAL));

        for (Models.Task t : list) addRow(t);
        return !list.isEmpty();
    }

    private void addRow(final Models.Task t) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(Ui.rounded(ctx, Ui.CARD, 14));
        int pad = Ui.dp(ctx, 12);
        row.setPadding(pad, Ui.dp(ctx, 9), pad, Ui.dp(ctx, 9));
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rp.topMargin = Ui.dp(ctx, 8);
        content.addView(row, rp);

        LinearLayout mid = new LinearLayout(ctx);
        mid.setOrientation(LinearLayout.VERTICAL);
        row.addView(mid, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        LinearLayout line = new LinearLayout(ctx);
        line.setOrientation(LinearLayout.HORIZONTAL);
        line.setGravity(Gravity.CENTER_VERTICAL);
        mid.addView(line, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        String marker = Models.periodMarker(t);
        if (marker.length() > 0) {
            line.addView(Ui.text(ctx, marker + " ", 12, Ui.TEXT_SOFT, Typeface.NORMAL));
        }
        TextView tv = Ui.text(ctx, t.text, 15, Ui.BLACK, Typeface.NORMAL);
        tv.setSingleLine(true);
        tv.setEllipsize(android.text.TextUtils.TruncateAt.END);
        line.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView prio = Ui.pill(ctx, Models.prioLabel(t.priority),
                "high".equals(t.priority) ? Color.WHITE : Ui.TEXT_SOFT,
                "high".equals(t.priority) ? Ui.RED : Ui.DIVIDER);
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, Ui.dp(ctx, 22));
        pp.leftMargin = Ui.dp(ctx, 6);
        line.addView(prio, pp);

        TextView restore = Ui.rowButton(ctx, "还原", Ui.ACCENT);
        restore.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                restoreTask(t);
            }
        });
        row.addView(restore);

        TextView del = Ui.rowButton(ctx, "删除", Ui.RED);
        del.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                confirmDelete(t);
            }
        });
        row.addView(del);
    }

    private void restoreTask(Models.Task t) {
        JSONObject body = new JSONObject();
        try {
            body.put("archived", false);
        } catch (Exception ignored) {
        }
        api.call("POST", "/api/tasks/" + t.id + "/archive", body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) {
                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                    return;
                }
                refresh();
            }
        });
    }

    private void confirmDelete(final Models.Task t) {
        new AlertDialog.Builder(ctx)
                .setTitle("删除任务")
                .setMessage("删除该任务及其全部子任务？")
                .setPositiveButton("删除", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        api.call("DELETE", "/api/tasks/" + t.id, null, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                refresh();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }
}
