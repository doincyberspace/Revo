package com.revo.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/** Minimal HTTP client over HttpURLConnection with manual revo_session cookie management. */
class Api {
    interface Callback {
        void onResult(JSONObject res, ApiException err);
    }

    interface RawCallback {
        void onResult(byte[] body, ApiException err);
    }

    private static class Response {
        int status;
        byte[] body = new byte[0];
        Map<String, List<String>> headers;
    }

    private static class Result {
        JSONObject json;
        ApiException err;
    }

    private static class RawResult {
        byte[] body;
        ApiException err;
    }

    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String baseUrl;
    private String token;

    /** Invoked on the UI thread when a request unexpectedly returns 401 (session expired). */
    Runnable onSessionExpired;

    Api(Context ctx) {
        prefs = ctx.getSharedPreferences("revo", Context.MODE_PRIVATE);
        baseUrl = prefs.getString("instance_url", null);
        token = prefs.getString("session_token", null);
    }

    boolean hasSession() {
        return baseUrl != null && token != null && token.length() > 0;
    }

    String getBaseUrl() {
        return baseUrl;
    }

    void setBaseUrl(String url) {
        baseUrl = url;
        prefs.edit().putString("instance_url", url).apply();
    }

    String currentUser() {
        return prefs.getString("username", null);
    }

    void setUsername(String username) {
        prefs.edit().putString("username", username).apply();
    }

    void clearToken() {
        token = null;
        prefs.edit().remove("session_token").apply();
    }

    /** Normalizes a user-entered instance URL; returns null when invalid. */
    static String normalizeUrl(String raw) {
        String url = raw == null ? "" : raw.trim();
        if (url.length() == 0) return null;
        if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        try {
            new URL(url).toURI();
        } catch (Exception e) {
            return null;
        }
        return url;
    }

    // ---------- async entry points ----------

    void call(final String method, final String path, final JSONObject body, final Callback cb) {
        new Thread(new Runnable() {
            @Override public void run() {
                final Result r = exec(method, path, body);
                main.post(new Runnable() {
                    @Override public void run() {
                        cb.onResult(r.json, r.err);
                    }
                });
            }
        }).start();
    }

    void callRaw(final String method, final String path, final RawCallback cb) {
        new Thread(new Runnable() {
            @Override public void run() {
                final RawResult r = execRaw(method, path);
                main.post(new Runnable() {
                    @Override public void run() {
                        cb.onResult(r.body, r.err);
                    }
                });
            }
        }).start();
    }

    // ---------- internals ----------

    private Result exec(String method, String path, JSONObject body) {
        Result r = new Result();
        try {
            Response resp = send(method, path, body);
            String text = new String(resp.body, StandardCharsets.UTF_8);
            JSONObject json = null;
            if (text.length() > 0) {
                try {
                    json = new JSONObject(text);
                } catch (Exception ignored) {
                }
            }
            if (resp.status >= 200 && resp.status < 300) {
                r.json = json != null ? json : new JSONObject();
            } else {
                String serverMsg = json != null ? json.optString("error", null) : null;
                r.err = new ApiException(resp.status, friendly(resp.status, path, serverMsg));
                handleAuthFailure(resp.status, path);
            }
        } catch (Exception e) {
            r.err = new ApiException(0, "网络连接失败，请检查网络与服务器地址");
        }
        return r;
    }

    private RawResult execRaw(String method, String path) {
        RawResult r = new RawResult();
        try {
            Response resp = send(method, path, null);
            if (resp.status >= 200 && resp.status < 300) {
                r.body = resp.body;
            } else {
                r.err = new ApiException(resp.status, friendly(resp.status, path, null));
                handleAuthFailure(resp.status, path);
            }
        } catch (Exception e) {
            r.err = new ApiException(0, "网络连接失败，请检查网络与服务器地址");
        }
        return r;
    }

    private Response send(String method, String path, JSONObject body) throws Exception {
        URL url = new URL(baseUrl + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(20000);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        if (token != null && token.length() > 0) {
            conn.setRequestProperty("Cookie", "revo_session=" + token);
        }
        if (body != null) {
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setDoOutput(true);
            byte[] out = body.toString().getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(out.length);
            OutputStream os = conn.getOutputStream();
            os.write(out);
            os.flush();
            os.close();
        }
        int status = conn.getResponseCode();
        InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        byte[] data = readAll(in);
        Map<String, List<String>> headers = conn.getHeaderFields();
        try {
            conn.disconnect();
        } catch (Exception ignored) {
        }
        Response resp = new Response();
        resp.status = status;
        resp.body = data == null ? new byte[0] : data;
        resp.headers = headers;
        updateCookie(headers);
        return resp;
    }

    private static byte[] readAll(InputStream in) throws Exception {
        if (in == null) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        try {
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {
            }
        }
        return bos.toByteArray();
    }

    /** Extracts revo_session from Set-Cookie headers and persists it. */
    private void updateCookie(Map<String, List<String>> headers) {
        if (headers == null) return;
        String found = null;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            String name = entry.getKey();
            if (name == null || !"set-cookie".equalsIgnoreCase(name)) continue;
            List<String> values = entry.getValue();
            if (values == null) continue;
            for (String v : values) {
                if (v == null) continue;
                String lower = v.toLowerCase();
                int idx = lower.indexOf("revo_session=");
                if (idx >= 0) {
                    found = v.substring(idx + "revo_session=".length());
                    int semi = found.indexOf(';');
                    if (semi >= 0) found = found.substring(0, semi);
                    found = found.trim();
                    boolean expired = lower.contains("max-age=0") || lower.contains("expires=thu, 01 jan 1970");
                    if (found.length() == 0 || expired) found = "";
                    break;
                }
            }
            if (found != null) break;
        }
        if (found == null) return; // no cookie change
        if (found.length() == 0) {
            clearToken();
        } else {
            token = found;
            prefs.edit().putString("session_token", found).apply();
        }
    }

    private void handleAuthFailure(int status, String path) {
        if (status != 401) return;
        if (path.startsWith("/api/login") || path.startsWith("/api/register") || path.startsWith("/api/status")) return;
        clearToken();
        if (onSessionExpired != null) main.post(onSessionExpired);
    }

    private static String friendly(int status, String path, String serverMsg) {
        if (serverMsg != null && serverMsg.length() > 0) return serverMsg;
        if (path.endsWith("/login")) {
            if (status == 401) return "用户名或密码错误";
            if (status == 429) return "尝试过于频繁，请15分钟后再试";
            if (status == 409) return "实例尚未注册，请先注册";
        }
        if (path.endsWith("/register") && status == 409) return "该实例已注册，请直接登录";
        if (status == 401) return "未登录或登录已过期";
        if (status == 403) return "没有权限执行该操作";
        if (status == 404) return "接口不存在，请检查服务器地址";
        if (status == 413) return "数据过大";
        if (status == 429) return "尝试过于频繁，请稍后再试";
        if (status >= 500) return "服务器错误（" + status + "）";
        return "请求失败（" + status + "）";
    }
}
