package com.revo.app;

import android.content.Context;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.View;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/** Login / register page shown before a session exists. */
class LoginView {
    private final Context ctx;
    private final Api api;
    private final Listener listener;

    private EditText serverInput;
    private EditText userInput;
    private EditText passInput;
    private TextView registerButton;

    interface Listener {
        void onLoggedIn(String username);
    }

    LoginView(Context ctx, Api api, Listener listener) {
        this.ctx = ctx;
        this.api = api;
        this.listener = listener;
    }

    View build() {
        FrameLayout root = new FrameLayout(ctx);
        root.setBackgroundColor(Ui.WHITE);

        ScrollView scroll = new ScrollView(ctx);
        scroll.setFillViewport(true);
        root.addView(scroll, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = Ui.dp(ctx, 28);
        box.setPadding(pad, Ui.dp(ctx, 56), pad, Ui.dp(ctx, 28));
        scroll.addView(box, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = Ui.text(ctx, "Revo", 30, Ui.BLACK, Ui.BOLD);
        box.addView(title);
        TextView sub = Ui.text(ctx, "固定 · 单次 · 长期，一个都不落", 13, Ui.TEXT_FAINT, Ui.NORMAL);
        sub.setPadding(0, Ui.dp(ctx, 6), 0, Ui.dp(ctx, 24));
        box.addView(sub);

        serverInput = field("服务器地址（如 https://revo.example.workers.dev）", false);
        box.addView(serverInput);
        userInput = field("用户名", false);
        box.addView(userInput);
        passInput = field("密码", true);
        box.addView(passInput);

        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Ui.dp(ctx, 48));
        bp.topMargin = Ui.dp(ctx, 16);
        TextView loginBtn = Ui.blackButton(ctx, "登录");
        loginBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                authenticate(true);
            }
        });
        box.addView(loginBtn, bp);

        TextView regBtn = Ui.blackButton(ctx, "注册");
        regBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                authenticate(false);
            }
        });
        regBtn.setVisibility(View.GONE);
        box.addView(regBtn, bp);
        registerButton = regBtn;

        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        sp.topMargin = Ui.dp(ctx, 18);
        TextView status = Ui.text(ctx, "", 13, Ui.TEXT_SOFT, Ui.NORMAL);
        status.setGravity(Gravity.CENTER);
        box.addView(status, sp);

        // Show the register button only when the instance is not registered yet.
        api.call("GET", "/api/status", null, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (res != null && !res.optBoolean("registered", true)) showRegister();
            }
        });
        return root;
    }

    private void showRegister() {
        if (registerButton != null) registerButton.setVisibility(View.VISIBLE);
    }

    private EditText field(String hint, boolean password) {
        EditText et = new EditText(ctx);
        et.setHint(hint);
        et.setTextSize(15);
        et.setTextColor(Ui.BLACK);
        et.setHintTextColor(Ui.TEXT_FAINT);
        et.setBackground(Ui.roundedStroke(ctx, Ui.WHITE, Ui.DIVIDER, 12, 1));
        et.setPadding(Ui.dp(ctx, 14), Ui.dp(ctx, 12), Ui.dp(ctx, 14), Ui.dp(ctx, 12));
        et.setSingleLine(true);
        if (password) {
            et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        }
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(ctx, 10);
        et.setLayoutParams(lp);
        return et;
    }

    private void authenticate(final boolean login) {
        final String server = Api.normalizeUrl(serverInput.getText().toString());
        final String user = userInput.getText().toString().trim();
        final String pass = passInput.getText().toString();
        if (server == null) {
            Toast.makeText(ctx, "请填写有效的服务器地址", Toast.LENGTH_SHORT).show();
            return;
        }
        if (user.length() == 0 || pass.length() == 0) {
            Toast.makeText(ctx, "请填写用户名与密码", Toast.LENGTH_SHORT).show();
            return;
        }
        api.setBaseUrl(server);
        JSONObject body = new JSONObject();
        try {
            body.put("username", user);
            body.put("password", pass);
        } catch (Exception ignored) {
        }
        api.call("POST", login ? "/api/login" : "/api/register", body, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) {
                    if (err.status == 409 && login) {
                        Toast.makeText(ctx, "实例尚未注册，请先注册", Toast.LENGTH_LONG).show();
                        showRegister();
                    } else if (err.status == 409) {
                        Toast.makeText(ctx, "该实例已注册，请直接登录", Toast.LENGTH_LONG).show();
                    } else {
                        Toast.makeText(ctx, err.getMessage(), Toast.LENGTH_LONG).show();
                    }
                    return;
                }
                String name = res != null ? res.optString("username", user) : user;
                api.setUsername(name);
                listener.onLoggedIn(name);
            }
        });
    }
}
