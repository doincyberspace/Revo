package com.revo.app;

import android.app.Activity;
import android.app.AlarmManager;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Settings page: server address, account, data (export/import/clear), logout, version. */
class SettingsView {
    static final int REQ_EXPORT = 41;
    static final int REQ_IMPORT = 42;
    static final int REQ_NOTIF = 43;
    static final int REQ_EXACT = 44;

    interface Host {
        void startIntent(Intent intent, int requestCode);

        Activity activity();

        void onLoggedOut();

        void onSessionInvalid();
    }

    private final Context ctx;
    private final Api api;
    private final Host host;

    private TextView serverValue;
    private TextView userValue;
    private TextView notifValue;
    private View notifRow;
    private TextView exactValue;
    private View exactRow;
    private boolean busy;

    SettingsView(Context ctx, Api api, Host host) {
        this.ctx = ctx;
        this.api = api;
        this.host = host;
    }

    View build() {
        ScrollView scroll = new ScrollView(ctx);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Ui.WHITE);

        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 16);
        box.setPadding(pad, pad, pad, Ui.dp(ctx, 28));
        scroll.addView(box, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = Ui.text(ctx, "设置", 26, Ui.BLACK, Typeface.BOLD);
        box.addView(title);
        TextView sub = Ui.text(ctx, "账户、服务器与数据管理", 12, Ui.TEXT_FAINT, Typeface.NORMAL);
        sub.setPadding(0, Ui.dp(ctx, 2), 0, Ui.dp(ctx, 12));
        box.addView(sub);

        // server
        LinearLayout serverCard = card(box);
        serverCard.addView(cardLabel("服务器地址"));
        serverValue = Ui.text(ctx, api.getBaseUrl() == null ? "未设置" : api.getBaseUrl(), 13, Ui.BLACK,
                Typeface.NORMAL);
        serverValue.setPadding(0, Ui.dp(ctx, 2), 0, Ui.dp(ctx, 8));
        serverCard.addView(serverValue);
        TextView editServer = Ui.blackButton(ctx, "修改服务器地址");
        editServer.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                showChangeServer();
            }
        });
        serverCard.addView(editServer);

        // account
        LinearLayout accountCard = card(box);
        accountCard.addView(cardLabel("账户"));
        userValue = Ui.text(ctx, "当前用户：" + api.currentUser(), 13, Ui.BLACK, Typeface.NORMAL);
        userValue.setPadding(0, Ui.dp(ctx, 2), 0, Ui.dp(ctx, 8));
        accountCard.addView(userValue);
        LinearLayout accRow = new LinearLayout(ctx);
        accRow.setOrientation(LinearLayout.HORIZONTAL);
        accountCard.addView(accRow);
        TextView rename = Ui.blackButton(ctx, "改用户名");
        rename.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                showChangeUsername();
            }
        });
        accRow.addView(rename, rowHalf());
        TextView repass = Ui.blackButton(ctx, "改密码");
        repass.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                showChangePassword();
            }
        });
        LinearLayout.LayoutParams hp = rowHalf();
        hp.leftMargin = Ui.dp(ctx, 8);
        accRow.addView(repass, hp);

        // reminders (notifications + exact alarms)
        LinearLayout remCard = card(box);
        remCard.addView(cardLabel("提醒"));
        if (Build.VERSION.SDK_INT >= 33) {
            LinearLayout nRow = new LinearLayout(ctx);
            nRow.setOrientation(LinearLayout.HORIZONTAL);
            nRow.setGravity(Gravity.CENTER_VERTICAL);
            nRow.setClickable(true);
            int np = Ui.dp(ctx, 4);
            nRow.setPadding(np, np, np, np);
            nRow.addView(Ui.text(ctx, "通知权限", 14, Ui.BLACK, Typeface.NORMAL),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            notifValue = Ui.text(ctx, "", 13, Ui.TEXT_FAINT, Typeface.NORMAL);
            nRow.addView(notifValue, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            nRow.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    host.activity().requestPermissions(
                            new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
                }
            });
            notifRow = nRow;
            LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            nlp.topMargin = Ui.dp(ctx, 8);
            remCard.addView(nRow, nlp);
        }
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= 31 && am != null && !am.canScheduleExactAlarms()) {
            LinearLayout eRow = new LinearLayout(ctx);
            eRow.setOrientation(LinearLayout.HORIZONTAL);
            eRow.setGravity(Gravity.CENTER_VERTICAL);
            eRow.setClickable(true);
            int ep = Ui.dp(ctx, 4);
            eRow.setPadding(ep, ep, ep, ep);
            eRow.addView(Ui.text(ctx, "精确闹钟", 14, Ui.BLACK, Typeface.NORMAL),
                    new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            exactValue = Ui.text(ctx, "", 13, Ui.TEXT_FAINT, Typeface.NORMAL);
            eRow.addView(exactValue, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            eRow.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    host.startIntent(new Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:" + ctx.getPackageName())), REQ_EXACT);
                }
            });
            exactRow = eRow;
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            elp.topMargin = Ui.dp(ctx, 8);
            remCard.addView(eRow, elp);
        }

        // data
        LinearLayout dataCard = card(box);
        dataCard.addView(cardLabel("数据"));
        TextView export = Ui.blackButton(ctx, "导出数据（JSON）");
        export.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                startExport();
            }
        });
        dataCard.addView(export);
        TextView importBtn = Ui.blackButton(ctx, "导入数据（JSON）");
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(ctx, 44));
        ip.topMargin = Ui.dp(ctx, 8);
        importBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                startImport();
            }
        });
        dataCard.addView(importBtn, ip);
        TextView clear = Ui.blackButton(ctx, "清空数据（注销账户）");
        clear.setBackground(Ui.rounded(ctx, Ui.RED, 12));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(ctx, 44));
        cp.topMargin = Ui.dp(ctx, 8);
        clear.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                showClear();
            }
        });
        dataCard.addView(clear, cp);

        // logout
        TextView logout = Ui.blackButton(ctx, "退出登录");
        logout.setBackground(Ui.rounded(ctx, Ui.RED, 12));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(ctx, 44));
        lp.topMargin = Ui.dp(ctx, 24);
        logout.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                logout();
            }
        });
        box.addView(logout, lp);

        TextView version = Ui.text(ctx, "Revo v0.1.0", 12, Ui.TEXT_FAINT, Typeface.NORMAL);
        version.setGravity(Gravity.CENTER);
        version.setPadding(0, Ui.dp(ctx, 24), 0, 0);
        box.addView(version);

        refreshLabels();
        return scroll;
    }

    void refreshLabels() {
        if (serverValue != null) {
            serverValue.setText(api.getBaseUrl() == null ? "未设置" : api.getBaseUrl());
        }
        if (userValue != null) {
            userValue.setText("当前用户：" + api.currentUser());
        }
        refreshPermissionRows();
    }

    /** Re-reads notification / exact-alarm permission state into the settings rows. */
    void refreshPermissionRows() {
        if (notifValue != null) {
            boolean granted = ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
            notifValue.setText(granted ? "已授予" : "未授予");
            notifValue.setTextColor(granted ? Ui.GREEN : Ui.RED);
        }
        if (exactValue != null) {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            boolean can = am != null && am.canScheduleExactAlarms();
            exactValue.setText(can ? "已授予" : "未授予");
            exactValue.setTextColor(can ? Ui.GREEN : Ui.RED);
            if (exactRow != null) exactRow.setVisibility(can ? View.GONE : View.VISIBLE);
        }
    }

    private LinearLayout card(LinearLayout parent) {
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(Ui.rounded(ctx, Ui.CARD, 14));
        int p = Ui.dp(ctx, 14);
        card.setPadding(p, p, p, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 12);
        parent.addView(card, lp);
        return card;
    }

    private TextView cardLabel(String s) {
        return Ui.text(ctx, s, 14, Ui.BLACK, Typeface.BOLD);
    }

    private LinearLayout.LayoutParams rowHalf() {
        return new LinearLayout.LayoutParams(0, Ui.dp(ctx, 44), 1f);
    }

    // ---------- server address ----------

    private void showChangeServer() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 20);
        box.setPadding(pad, Ui.dp(ctx, 8), pad, 0);
        final EditText input = new EditText(ctx);
        input.setText(api.getBaseUrl());
        input.setTextSize(14);
        input.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 10, 1));
        input.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
        box.addView(input);

        new AlertDialog.Builder(ctx)
                .setTitle("修改服务器地址")
                .setMessage("修改后将重新验证登录状态")
                .setView(box)
                .setPositiveButton("保存", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        String url = Api.normalizeUrl(input.getText().toString());
                        if (url == null) {
                            Toast.makeText(ctx, "服务器地址无效", Toast.LENGTH_LONG).show();
                            return;
                        }
                        api.setBaseUrl(url);
                        refreshLabels();
                        api.call("GET", "/api/state?today=" + Models.localToday(), null, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, "验证失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                Toast.makeText(ctx, "服务器地址已更新", Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------- account ----------

    private void showChangeUsername() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 20);
        box.setPadding(pad, Ui.dp(ctx, 8), pad, 0);
        final EditText input = new EditText(ctx);
        input.setHint("新用户名");
        input.setTextSize(14);
        input.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 10, 1));
        input.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
        box.addView(input);

        new AlertDialog.Builder(ctx)
                .setTitle("修改用户名")
                .setView(box)
                .setPositiveButton("保存", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        String name = input.getText().toString().trim();
                        if (name.length() == 0) {
                            Toast.makeText(ctx, "请输入新用户名", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        JSONObject body = new JSONObject();
                        try {
                            body.put("username", name);
                        } catch (Exception ignored) {
                        }
                        api.call("POST", "/api/account/username", body, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                Toast.makeText(ctx, "用户名已修改", Toast.LENGTH_SHORT).show();
                                refreshLabels();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void showChangePassword() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 20);
        box.setPadding(pad, Ui.dp(ctx, 8), pad, 0);
        final EditText cur = field(box, "当前密码");
        final EditText next = field(box, "新密码");

        new AlertDialog.Builder(ctx)
                .setTitle("修改密码")
                .setView(box)
                .setPositiveButton("保存", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        String c = cur.getText().toString();
                        String n = next.getText().toString();
                        if (c.length() == 0 || n.length() == 0) {
                            Toast.makeText(ctx, "请填写当前密码与新密码", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        JSONObject body = new JSONObject();
                        try {
                            body.put("currentPassword", c);
                            body.put("newPassword", n);
                        } catch (Exception ignored) {
                        }
                        api.call("POST", "/api/account/password", body, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                Toast.makeText(ctx, "密码已修改", Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private EditText field(LinearLayout box, String hint) {
        return field(box, hint, true);
    }

    private EditText field(LinearLayout box, String hint, boolean password) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setTextSize(14);
        if (password) {
            et.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                    | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        }
        et.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 10, 1));
        int p = Ui.dp(ctx, 10);
        et.setPadding(p + Ui.dp(ctx, 2), p, p + Ui.dp(ctx, 2), p);
        box.addView(et, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return et;
    }

    // ---------- export / import ----------

    private void startExport() {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, "revo-export-" + Models.localToday() + ".json");
        host.startIntent(intent, REQ_EXPORT);
    }

    private void startImport() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        host.startIntent(intent, REQ_IMPORT);
    }

    /** Called by MainActivity with the Uri picked in the system document picker. */
    void onActivityResult(int requestCode, Uri uri) {
        if (uri == null) return;
        if (requestCode == REQ_EXPORT) {
            exportTo(uri);
        } else if (requestCode == REQ_IMPORT) {
            confirmImport(uri);
        }
    }

    private void exportTo(final Uri uri) {
        if (busy) return;
        busy = true;
        Toast.makeText(ctx, "正在导出…", Toast.LENGTH_SHORT).show();
        api.callRaw("GET", "/api/export?today=" + Models.localToday(), new Api.RawCallback() {
            @Override public void onResult(byte[] body, ApiException err) {
                busy = false;
                if (err != null) {
                    Toast.makeText(ctx, "导出失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                    return;
                }
                new Thread(new Runnable() {
                    @Override public void run() {
                        OutputStream os = null;
                        boolean ok = false;
                        String errMsg = null;
                        try {
                            os = host.activity().getContentResolver().openOutputStream(uri, "w");
                            os.write(body);
                            os.flush();
                            ok = true;
                        } catch (Exception e) {
                            errMsg = e.getMessage();
                        } finally {
                            if (os != null) {
                                try {
                                    os.close();
                                } catch (Exception ignored) {
                                }
                            }
                        }
                        final boolean success = ok;
                        final String error = errMsg;
                        host.activity().runOnUiThread(new Runnable() {
                            @Override public void run() {
                                if (success) {
                                    Toast.makeText(ctx, "导出成功", Toast.LENGTH_SHORT).show();
                                } else {
                                    Toast.makeText(ctx, "写入文件失败：" + error, Toast.LENGTH_LONG).show();
                                }
                            }
                        });
                    }
                }).start();
            }
        });
    }

    private void confirmImport(final Uri uri) {
        // Read and validate the picked file off the UI thread; the dialog is shown on the UI thread.
        new Thread(new Runnable() {
            @Override public void run() {
                byte[] data;
                try {
                    InputStream in = host.activity().getContentResolver().openInputStream(uri);
                    java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    in.close();
                    data = bos.toByteArray();
                } catch (Exception e) {
                    postToast("读取文件失败：" + e.getMessage());
                    return;
                }
                if (data.length > 2 * 1024 * 1024) {
                    postToast("文件超过 2MB 限制");
                    return;
                }
                JSONObject parsed;
                try {
                    parsed = new JSONObject(new String(data, StandardCharsets.UTF_8));
                } catch (Exception e) {
                    postToast("不是有效的 JSON 文件");
                    return;
                }
                if (!parsed.has("tasks") || !parsed.has("completions")) {
                    postToast("文件缺少 tasks 或 completions 字段");
                    return;
                }
                // Normalize: send exactly {tasks:[],completions:[]}
                JSONObject body = new JSONObject();
                try {
                    body.put("tasks", parsed.optJSONArray("tasks") == null ? new JSONArray() : parsed.optJSONArray("tasks"));
                    body.put("completions", parsed.optJSONArray("completions") == null
                            ? new JSONArray() : parsed.optJSONArray("completions"));
                } catch (Exception ignored) {
                }
                final JSONObject payload = body;
                host.activity().runOnUiThread(new Runnable() {
                    @Override public void run() {
                        askImportConfirm(payload);
                    }
                });
            }
        }).start();
    }

    private void postToast(final String msg) {
        host.activity().runOnUiThread(new Runnable() {
            @Override public void run() {
                Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void askImportConfirm(final JSONObject payload) {
        new AlertDialog.Builder(ctx)
                .setTitle("导入数据")
                .setMessage("导入将覆盖服务器上的全部任务与完成记录，确定继续？")
                .setPositiveButton("导入", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        api.call("POST", "/api/import", payload, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, "导入失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                Toast.makeText(ctx, "导入成功", Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------- clear / logout ----------

    private void showClear() {
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(ctx, 20);
        box.setPadding(pad, Ui.dp(ctx, 8), pad, 0);
        final EditText user = field(box, "用户名", false);
        final EditText pass = field(box, "密码");

        new AlertDialog.Builder(ctx)
                .setTitle("清空数据")
                .setMessage("将清空实例上的全部数据并注销账户，且无法恢复。请输入用户名与密码确认。")
                .setView(box)
                .setPositiveButton("确认清空", new DialogInterface.OnClickListener() {
                    @Override public void onClick(DialogInterface d, int which) {
                        String u = user.getText().toString().trim();
                        String p = pass.getText().toString();
                        if (u.length() == 0 || p.length() == 0) {
                            Toast.makeText(ctx, "请输入用户名与密码", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        JSONObject body = new JSONObject();
                        try {
                            body.put("username", u);
                            body.put("password", p);
                        } catch (Exception ignored) {
                        }
                        api.call("POST", "/api/clear", body, new Api.Callback() {
                            @Override public void onResult(JSONObject res, ApiException err) {
                                if (err != null) {
                                    Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                                    return;
                                }
                                api.clearToken();
                                host.onLoggedOut();
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void logout() {
        api.call("POST", "/api/logout", null, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                api.clearToken();
                host.onLoggedOut();
                if (err != null) {
                    Toast.makeText(ctx, "已在本机退出登录", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }
}
