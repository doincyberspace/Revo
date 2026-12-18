package com.revo.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/** Single activity hosting login / home / archive / settings with a bottom nav bar. */
public class MainActivity extends Activity implements SettingsView.Host {
    private Api api;
    private FrameLayout container;
    private LinearLayout bottomNav;
    private TextView[] navButtons;

    private LoginView loginView;
    private HomeView homeView;
    private ArchiveView archiveView;
    private SettingsView settingsView;
    private View homeRoot, archiveRoot, settingsRoot;
    private boolean loggedIn = false;
    private int currentTab = -1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        api = new Api(this);
        api.onSessionExpired = new Runnable() {
            @Override public void run() {
                if (loggedIn) {
                    Toast.makeText(MainActivity.this, "登录已过期，请重新登录", Toast.LENGTH_LONG).show();
                }
                showLogin();
            }
        };

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.WHITE);

        container = new FrameLayout(this);
        root.addView(container, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        bottomNav = buildBottomNav();
        root.addView(bottomNav, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 56)));
        setContentView(root);

        if (api.hasSession()) {
            verifySession();
        } else {
            showLogin();
        }
    }

    private void verifySession() {
        container.removeAllViews();
        TextView loading = Ui.text(this, "正在验证登录…", 14, Ui.TEXT_FAINT, Typeface.NORMAL);
        loading.setGravity(Gravity.CENTER);
        container.addView(loading, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        api.call("GET", "/api/state?today=" + Models.localToday(), null, new Api.Callback() {
            @Override public void onResult(JSONObject res, ApiException err) {
                if (err != null) {
                    // 401 already cleared the token through Api; other errors also fall back to login
                    showLogin();
                    if (err.status != 401) {
                        Toast.makeText(MainActivity.this,
                                "连接失败：" + err.getMessage(), Toast.LENGTH_LONG).show();
                    }
                    return;
                }
                enterMain();
                // refresh() calls Reminders.rescheduleAll on success, which also
                // arms the alarm reminders right after login.
                homeView.refresh(null);
            }
        });
    }

    private void showLogin() {
        loggedIn = false;
        currentTab = -1;
        bottomNav.setVisibility(View.GONE);
        container.removeAllViews();
        loginView = new LoginView(this, api, new LoginView.Listener() {
            @Override public void onLoggedIn(String username) {
                enterMain();
                // refresh() calls Reminders.rescheduleAll on success, which also
                // arms the alarm reminders right after login.
                homeView.refresh(null);
            }
        });
        container.addView(loginView.build(), new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void enterMain() {
        if (!loggedIn) {
            loggedIn = true;
            if (homeView == null) {
                homeView = new HomeView(this, api);
                homeRoot = homeView.build();
                archiveView = new ArchiveView(this, api);
                archiveRoot = archiveView.build();
                settingsView = new SettingsView(this, api, this);
                settingsRoot = settingsView.build();
            }
            bottomNav.setVisibility(View.VISIBLE);
        }
        switchTab(0);
    }

    private LinearLayout buildBottomNav() {
        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.VERTICAL);
        nav.setBackgroundColor(Ui.WHITE);

        View divider = new View(this);
        divider.setBackgroundColor(Ui.DIVIDER);
        nav.addView(divider, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 1)));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        nav.addView(row, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        String[] labels = {"主页", "归档", "设置"};
        navButtons = new TextView[3];
        for (int i = 0; i < 3; i++) {
            final int index = i;
            TextView b = Ui.text(this, labels[i], 13, Ui.TEXT_FAINT, Typeface.NORMAL);
            b.setGravity(Gravity.CENTER);
            b.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    switchTab(index);
                }
            });
            row.addView(b, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
            navButtons[i] = b;
        }
        nav.setVisibility(View.GONE);
        return nav;
    }

    private void switchTab(int tab) {
        if (!loggedIn) return;
        if (tab == currentTab) {
            if (tab == 0) homeView.refresh(null);
            return;
        }
        currentTab = tab;
        for (int i = 0; i < navButtons.length; i++) {
            boolean active = i == tab;
            navButtons[i].setTextColor(active ? Ui.BLACK : Ui.TEXT_FAINT);
            navButtons[i].setTypeface(null, active ? Typeface.BOLD : Typeface.NORMAL);
        }
        container.removeAllViews();
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        switch (tab) {
            case 0:
                container.addView(homeRoot, lp);
                homeView.refresh(null);
                break;
            case 1:
                container.addView(archiveRoot, lp);
                archiveView.refresh();
                break;
            case 2:
                container.addView(settingsRoot, lp);
                settingsView.refreshLabels();
                break;
        }
    }

    @Override
    public void onBackPressed() {
        if (loggedIn && currentTab != 0) {
            switchTab(0);
        } else {
            super.onBackPressed();
        }
    }

    // ---------- SettingsView.Host ----------

    @Override
    public void startIntent(Intent intent, int requestCode) {
        startActivityForResult(intent, requestCode);
    }

    @Override
    public Activity activity() {
        return this;
    }

    @Override
    public void onLoggedOut() {
        showLogin();
    }

    @Override
    public void onSessionInvalid() {
        api.clearToken();
        showLogin();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == SettingsView.REQ_EXACT) {
            // returning from the exact-alarm system settings; re-read the permission state
            if (settingsView != null) settingsView.refreshPermissionRows();
            return;
        }
        if (resultCode != RESULT_OK || data == null) return;
        Uri uri = data.getData();
        if (uri == null) return;
        if (requestCode == SettingsView.REQ_EXPORT || requestCode == SettingsView.REQ_IMPORT) {
            settingsView.onActivityResult(requestCode, uri);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == SettingsView.REQ_NOTIF && settingsView != null) {
            settingsView.refreshPermissionRows();
        }
    }
}
