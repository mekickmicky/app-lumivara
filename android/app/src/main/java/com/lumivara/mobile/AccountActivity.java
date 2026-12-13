package com.lumivara.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.graphics.Color;
import android.os.Message;

import androidx.webkit.ProfileStore;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;
import org.json.JSONArray;
import org.json.JSONTokener;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class AccountActivity extends Activity {
    private static final String GAME_URL = "https://lumivaraonline.com/";
    private static final long POLL_MS = 3_000L;
    private static final long ARRIVAL_TIMEOUT_MS = 180_000L;
    private static final String UPDATE_PREFS = "app_update";
    private static final Pattern RELEASE_VERSION = Pattern.compile("^v?(\\d+)\\.(\\d+)\\.(\\d+)$");

    private final android.os.Handler handler = new android.os.Handler();
    private final Map<Integer, WebView> accountViews = new HashMap<>();
    private final Map<Integer, Button> accountButtons = new HashMap<>();
    private final Map<Integer, LinearLayout> accountRows = new HashMap<>();
    private final Map<Integer, LinearLayout> accountInfoViews = new HashMap<>();
    private final Map<Integer, Button> accountRemoveButtons = new HashMap<>();
    private final Map<Integer, TextView> accountNames = new HashMap<>();
    private final Map<Integer, TextView> accountDetails = new HashMap<>();
    private final Map<Integer, ImageView> accountAvatars = new HashMap<>();
    private final Map<Integer, TextView> accountClasses = new HashMap<>();
    private final Map<Integer, String> avatarSources = new HashMap<>();
    private final Map<Integer, ProgressBar[]> accountVitals = new HashMap<>();
    private final Map<Integer, FrameLayout> accountHpTracks = new HashMap<>();
    private final Map<Integer, View> accountHpShields = new HashMap<>();
    private final Map<Integer, TextView> accountHpValues = new HashMap<>();
    private final ArrayList<Integer> accountIds = new ArrayList<>();
    private final Map<Integer, FollowState> followStates = new HashMap<>();
    private final Map<Integer, DwellState> dwellStates = new HashMap<>();
    private final Map<Integer, PriestState> priestStates = new HashMap<>();
    private final Map<Integer, Integer> priestRequestGenerations = new HashMap<>();
    private final Set<Integer> priestCaptures = new HashSet<>();
    private final Set<Integer> deathLatched = new HashSet<>();
    private final Map<Integer, JSONObject> dashboardData = new HashMap<>();
    private final Set<Integer> loadStarted = new HashSet<>();
    private final Set<Integer> loadQueueAdvanced = new HashSet<>();
    private final Set<WebView> popupViews = new HashSet<>();
    private final Set<WebView> googleAuthViews = new HashSet<>();
    private final Set<WebView> completedGoogleAuthViews = new HashSet<>();
    private final Map<WebView, Integer> popupOwners = new HashMap<>();

    private FrameLayout gameContainer;
    private LinearLayout dashboardContainer;
    private LinearLayout dashboardRows;
    private TextView dashboardTotals;
    private boolean dashboardVisible = true;
    private ScrollView actionsPanel;
    private LinearLayout accountList;
    private LinearLayout sidebar;
    private TextView sidebarTitle;
    private TextView sidebarCount;
    private Button sidebarToggle;
    private Button addAccountButton;
    private boolean sidebarCollapsed;
    private TextView activeTitle;
    private Button backgroundButton;
    private Button closeAuthButton;
    private Button updateButton;
    private boolean updateCheckInProgress;
    private int updateRequestGeneration;
    private TextView pageState;
    private TextView farmState;
    private TextView status;
    private Button priestToggleButton;
    private Button priestDwellButton;
    private TextView priestFarmMapView;
    private TextView priestModeStatusView;
    private WebView web;
    private int account;
    private boolean activityVisible = true;
    private int selectionEpoch;
    private final Runnable backgroundStatePoll = new Runnable() {
        @Override public void run() {
            if (activityVisible) updateBackgroundButton();
            handler.postDelayed(this, POLL_MS);
        }
    };

    private static final class FollowState {
        WebView target;
        final Runnable poll;
        boolean enabled = true;

        FollowState(WebView target, Runnable poll) {
            this.target = target;
            this.poll = poll;
        }
    }

    private static final class DwellState {
        WebView target;
        final Runnable poll;
        final long durationMs;
        boolean active = true;
        boolean inTown;
        boolean returning;
        long deadline;

        DwellState(WebView target, long durationMs, Runnable poll) {
            this.target = target;
            this.durationMs = durationMs;
            this.poll = poll;
        }
    }

    private static final class PriestState {
        WebView target;
        final Runnable poll;
        boolean enabled = true;
        int generation = 1;
        String farmMapKey;
        String farmMapName;
        String phase = "Reading map";
        String status = "Starting";
        int dwellMinutes;
        long citySince;
        String currentMapKey = "";
        String currentMapName = "";
        boolean currentIsTown;
        boolean cityFollowTriggered;
        long followAfterAutoAt;
        boolean followAfterAutoPending = true;
        boolean autoClickPending;
        boolean followClickPending;
        String autoStatus = "unknown";
        String followStatus = "unknown";

        PriestState(WebView target, int dwellMinutes, Runnable poll) {
            this.target = target;
            this.dwellMinutes = dwellMinutes;
            this.poll = poll;
        }
    }

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(0xff0d1017);
        getWindow().setNavigationBarColor(0xff0d1017);
        WebView.setWebContentsDebuggingEnabled(false);

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            showUnsupported();
            return;
        }
        buildInterface();
    }

    private void buildInterface() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.HORIZONTAL);
        root.setBackgroundColor(0xff0d1017);

        sidebar = new LinearLayout(this);
        sidebar.setOrientation(LinearLayout.VERTICAL);
        sidebar.setPadding(dp(5), dp(4), dp(5), dp(4));
        sidebar.setBackgroundColor(0xff0e141c);
        root.addView(sidebar, new LinearLayout.LayoutParams(dp(196), -1));

        LinearLayout sidebarHeading = new LinearLayout(this);
        sidebarHeading.setGravity(Gravity.CENTER_VERTICAL);
        sidebar.addView(sidebarHeading, new LinearLayout.LayoutParams(-1, dp(42)));

        sidebarTitle = new TextView(this);
        sidebarTitle.setText("LUMIVARA\nบัญชีเกม");
        sidebarTitle.setTextColor(0xffa9caff);
        sidebarTitle.setTextSize(13);
        sidebarTitle.setGravity(Gravity.CENTER_VERTICAL);
        sidebarHeading.addView(sidebarTitle, new LinearLayout.LayoutParams(0, -1, 1));
        sidebarToggle = button("‹");
        sidebarToggle.setTextSize(18);
        sidebarToggle.setMinWidth(0);
        sidebarToggle.setMinimumWidth(0);
        sidebarToggle.setContentDescription("ย่อแถบบัญชี");
        sidebarToggle.setOnClickListener(view -> setSidebarCollapsed(!sidebarCollapsed));
        sidebarHeading.addView(sidebarToggle, new LinearLayout.LayoutParams(dp(34), dp(34)));

        sidebarCount = new TextView(this);
        sidebarCount.setTextColor(0xff93a2b5);
        sidebarCount.setTextSize(10);
        sidebar.addView(sidebarCount, new LinearLayout.LayoutParams(-1, dp(20)));

        ScrollView accountScroll = new ScrollView(this);
        accountScroll.setFillViewport(false);
        accountScroll.setVerticalScrollBarEnabled(false);
        accountList = new LinearLayout(this);
        accountList.setOrientation(LinearLayout.VERTICAL);
        accountScroll.addView(accountList);
        sidebar.addView(accountScroll, new LinearLayout.LayoutParams(-1, 0, 1));

        addAccountButton = button("+ เพิ่มบัญชี");
        addAccountButton.setMinWidth(0);
        addAccountButton.setMinimumWidth(0);
        addAccountButton.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff2468c4));
        addAccountButton.setOnClickListener(view -> addAccount());
        sidebar.addView(addAccountButton, new LinearLayout.LayoutParams(-1, dp(40)));

        LinearLayout main = new LinearLayout(this);
        main.setOrientation(LinearLayout.VERTICAL);
        root.addView(main, new LinearLayout.LayoutParams(0, -1, 1));

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(8), 0, dp(4), 0);
        header.setBackgroundColor(0xff161d28);
        activeTitle = new TextView(this);
        activeTitle.setText("บัญชีที่เลือก");
        activeTitle.setTextColor(Color.WHITE);
        activeTitle.setTextSize(13);
        activeTitle.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(activeTitle, new LinearLayout.LayoutParams(0, dp(38), 1));
        Button reload = button("โหลดใหม่");
        reload.setTextSize(10);
        reload.setOnClickListener(view -> {
            if (web != null) web.reload();
        });
        header.addView(reload, new LinearLayout.LayoutParams(-2, dp(38)));
        closeAuthButton = button("ปิดล็อกอิน");
        closeAuthButton.setTextSize(10);
        closeAuthButton.setVisibility(View.GONE);
        closeAuthButton.setOnClickListener(view -> {
            for (WebView popup : new ArrayList<>(popupViews)) {
                if (Integer.valueOf(account).equals(popupOwners.get(popup))) closeAuthPopup(popup);
            }
        });
        header.addView(closeAuthButton, new LinearLayout.LayoutParams(-2, dp(38)));
        backgroundButton = button("BG: ปิด");
        backgroundButton.setTextSize(10);
        backgroundButton.setOnClickListener(view -> setBackgroundEnabled(!backgroundEnabled()));
        header.addView(backgroundButton, new LinearLayout.LayoutParams(-2, dp(38)));
        Button tools = button("เครื่องมือ");
        tools.setTextSize(10);
        tools.setOnClickListener(view -> actionsPanel.setVisibility(
                actionsPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));
        header.addView(tools, new LinearLayout.LayoutParams(-2, dp(38)));
        Button dashboardButton = button("Dashboard");
        dashboardButton.setTextSize(10);
        dashboardButton.setOnClickListener(view -> showDashboard(true));
        header.addView(dashboardButton, new LinearLayout.LayoutParams(-2, dp(38)));
        updateButton = button("อัปเดต");
        updateButton.setTextSize(10);
        updateButton.setMinWidth(0);
        updateButton.setMinimumWidth(0);
        updateButton.setPadding(dp(5), 0, dp(5), 0);
        updateButton.setOnClickListener(view -> checkForUpdate());
        updateButton.setOnLongClickListener(view -> {
            showUpdateRepositoryDialog();
            return true;
        });
        header.addView(updateButton, new LinearLayout.LayoutParams(-2, dp(38)));
        Button gameButton = button("เกม");
        gameButton.setTextSize(10);
        gameButton.setOnClickListener(view -> showDashboard(false));
        header.addView(gameButton, new LinearLayout.LayoutParams(-2, dp(38)));
        main.addView(header);

        pageState = new TextView(this);
        farmState = new TextView(this);

        status = new TextView(this);
        status.setText("กด + ด้านซ้ายเพื่อเพิ่มบัญชีเกม");
        status.setTextColor(0xff9aa7ba);
        status.setTextSize(10);
        status.setMaxLines(4);
        status.setPadding(dp(5), dp(4), dp(5), dp(8));

        FrameLayout stage = new FrameLayout(this);
        main.addView(stage, new LinearLayout.LayoutParams(-1, 0, 1));
        gameContainer = new FrameLayout(this);
        stage.addView(gameContainer, new FrameLayout.LayoutParams(-1, -1));
        ScrollView dashboardScroll = new ScrollView(this);
        dashboardContainer = new LinearLayout(this);
        dashboardContainer.setOrientation(LinearLayout.VERTICAL);
        dashboardContainer.setPadding(dp(10), dp(8), dp(10), dp(8));
        dashboardTotals = new TextView(this);
        dashboardTotals.setTextColor(0xffe7edf6);
        dashboardTotals.setTextSize(16);
        dashboardContainer.addView(dashboardTotals, new LinearLayout.LayoutParams(-1, -2));
        TextView unknownNote = new TextView(this);
        unknownNote.setText("ค่าสรุปจากหน้าบัญชีที่โหลดแล้ว · — หมายถึงยังไม่มีข้อมูลจากเกม");
        unknownNote.setTextColor(0xff93a2b5);
        unknownNote.setTextSize(11);
        dashboardContainer.addView(unknownNote, new LinearLayout.LayoutParams(-1, -2));
        dashboardRows = new LinearLayout(this);
        dashboardRows.setOrientation(LinearLayout.VERTICAL);
        dashboardContainer.addView(dashboardRows, new LinearLayout.LayoutParams(-1, -2));
        dashboardScroll.addView(dashboardContainer);
        stage.addView(dashboardScroll, new FrameLayout.LayoutParams(-1, -1));
        dashboardScroll.setTag("dashboard-scroll");

        actionsPanel = new ScrollView(this);
        actionsPanel.setBackgroundColor(0xee161d28);
        actionsPanel.setVisibility(View.GONE);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        actions.setPadding(dp(4), dp(4), dp(4), dp(4));
        actionsPanel.addView(actions);
        actions.addView(status, new LinearLayout.LayoutParams(-1, -2));
        String[][] actionLabels = {
                {"SAVE POINT", "save"}, {"RETURN", "return"},
                {"DWELL", "dwell"}, {"FOLLOW PARTY", "follow"},
                {"LOW RESOURCE", "low"}, {"CANVAS", "canvas"}
        };
        for (String[] entry : actionLabels) {
            Button action = button(entry[0]);
            action.setTextSize(10);
            action.setOnClickListener(view -> runAction(entry[1]));
            actions.addView(action, new LinearLayout.LayoutParams(-1, dp(44)));
        }
        TextView priestTitle = new TextView(this);
        priestTitle.setText("PRIEST MODE");
        priestTitle.setTextColor(0xffa9caff);
        priestTitle.setTextSize(12);
        priestTitle.setPadding(dp(4), dp(10), dp(4), dp(4));
        actions.addView(priestTitle);
        priestFarmMapView = new TextView(this);
        priestFarmMapView.setTextColor(0xffc6d1df);
        priestFarmMapView.setTextSize(10);
        priestFarmMapView.setPadding(dp(4), dp(3), dp(4), dp(3));
        actions.addView(priestFarmMapView);
        priestModeStatusView = new TextView(this);
        priestModeStatusView.setTextColor(0xff9aa7ba);
        priestModeStatusView.setTextSize(10);
        priestModeStatusView.setPadding(dp(4), dp(3), dp(4), dp(6));
        actions.addView(priestModeStatusView);
        priestToggleButton = button("Enable Priest");
        priestToggleButton.setTextSize(10);
        priestToggleButton.setText("ปิดชั่วคราว");
        priestToggleButton.setEnabled(false);
        actions.addView(priestToggleButton, new LinearLayout.LayoutParams(-1, dp(40)));
        priestDwellButton = button("City dwell · 5 min");
        priestDwellButton.setTextSize(10);
        priestDwellButton.setEnabled(false);
        actions.addView(priestDwellButton, new LinearLayout.LayoutParams(-1, dp(40)));
        FrameLayout.LayoutParams panelLayout = new FrameLayout.LayoutParams(dp(172), -1, Gravity.RIGHT);
        stage.addView(actionsPanel, panelLayout);
        setContentView(root);

        restoreAccounts();
        setSidebarCollapsed(getSharedPreferences("accounts", MODE_PRIVATE)
                .getBoolean("sidebar_collapsed", false));
        if (!accountIds.isEmpty() && backgroundEnabled()) startBackgroundService();
        updateBackgroundButton();
        handler.postDelayed(this::pollAccountInfo, 7_000L);
        handler.postDelayed(this::pollDashboard, 2_000L);
    }

    private boolean backgroundEnabled() {
        return getSharedPreferences("background", MODE_PRIVATE).getBoolean("enabled", true);
    }

    private boolean backgroundServiceRunning() {
        return GameSessionService.isRunning();
    }

    private void setBackgroundEnabled(boolean enabled) {
        getSharedPreferences("background", MODE_PRIVATE).edit().putBoolean("enabled", enabled).apply();
        if (enabled && !accountIds.isEmpty()) startBackgroundService();
        else stopService(new Intent(this, GameSessionService.class));
        updateBackgroundButton();
    }

    private void startBackgroundService() {
        try {
            startForegroundService(new Intent(this, GameSessionService.class));
        } catch (RuntimeException error) {
            getSharedPreferences("background", MODE_PRIVATE).edit()
                    .putBoolean("enabled", false).apply();
            status.setText("เริ่มโหมด BG ไม่สำเร็จ: " + error.getClass().getSimpleName());
            updateBackgroundButton();
        }
    }

    private void updateBackgroundButton() {
        if (backgroundButton == null) return;
        backgroundButton.setText(backgroundEnabled()
                ? (backgroundServiceRunning() ? "BG: ทำงาน" : "BG: กำลังเริ่ม")
                : "BG: ปิด");
        backgroundButton.setBackgroundTintList(android.content.res.ColorStateList.valueOf(
                backgroundEnabled() && backgroundServiceRunning() ? 0xff2468c4 : 0xff263244));
    }

    private void checkForUpdate() {
        if (updateCheckInProgress) return;
        android.content.SharedPreferences prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE);
        String owner = prefs.getString("owner", "").trim();
        String repository = prefs.getString("repository", "").trim();
        if (owner.isEmpty() || repository.isEmpty()) {
            showUpdateRepositoryDialog();
            return;
        }
        updateCheckInProgress = true;
        final int request = ++updateRequestGeneration;
        updateButton.setEnabled(false);
        updateButton.setText("กำลังตรวจ...");
        new Thread(() -> {
            UpdateResult result;
            try {
                result = fetchLatestRelease(owner, repository);
            } catch (Exception error) {
                result = new UpdateResult("ตรวจสอบไม่สำเร็จ: " + updateErrorMessage(error), null, null);
            }
            final UpdateResult completed = result;
            runOnUiThread(() -> {
                if (request != updateRequestGeneration || isFinishing() || isDestroyed()) return;
                updateCheckInProgress = false;
                updateButton.setEnabled(true);
                updateButton.setText("อัปเดต");
                if (activityVisible) showUpdateResult(completed);
            });
        }, "lumivara-update-check").start();
    }

    private void showUpdateRepositoryDialog() {
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(dp(20), dp(4), dp(20), 0);
        TextView help = new TextView(this);
        help.setText("ใส่ owner และชื่อ repository ที่เผยแพร่ Release แบบสาธารณะ\nเช่น owner / repository (ไม่ต้องใช้ token)");
        form.addView(help);
        EditText ownerField = new EditText(this);
        ownerField.setSingleLine(true);
        ownerField.setHint("GitHub owner");
        ownerField.setText(getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE).getString("owner", ""));
        form.addView(ownerField);
        EditText repositoryField = new EditText(this);
        repositoryField.setSingleLine(true);
        repositoryField.setHint("Repository");
        repositoryField.setText(getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE).getString("repository", ""));
        form.addView(repositoryField);
        new AlertDialog.Builder(this).setTitle("ตั้งค่าแหล่งอัปเดต")
                .setView(form)
                .setNegativeButton("ยกเลิก", null)
                .setNeutralButton("บันทึก", (dialog, which) -> {
                    String owner = ownerField.getText().toString().trim();
                    String repository = repositoryField.getText().toString().trim();
                    if (!owner.matches("[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?")
                            || !repository.matches("[A-Za-z0-9._-]{1,100}")) {
                        new AlertDialog.Builder(this).setMessage("รูปแบบ owner หรือ repository ไม่ถูกต้อง")
                                .setPositiveButton("ตกลง", null).show();
                        return;
                    }
                    getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE).edit()
                            .putString("owner", owner).putString("repository", repository).apply();
                    checkForUpdate();
                }).show();
    }

    private static final class UpdateResult {
        final String message;
        final String downloadUrl;
        final String releaseTitle;
        UpdateResult(String message, String downloadUrl, String releaseTitle) {
            this.message = message;
            this.downloadUrl = downloadUrl;
            this.releaseTitle = releaseTitle;
        }
    }

    private UpdateResult fetchLatestRelease(String owner, String repository) throws Exception {
        HttpURLConnection connection = null;
        try {
            URL url = new URL("https://api.github.com/repos/" + owner + "/" + repository + "/releases/latest");
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(8_000);
            connection.setReadTimeout(8_000);
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setRequestProperty("User-Agent", "Lumivara-Android");
            int code = connection.getResponseCode();
            if (code == 404) return new UpdateResult("ไม่พบ repository หรือ Published Release (ตรวจสอบชื่อและสิทธิ์สาธารณะ)", null, null);
            if (code == 403 || code == 429) return new UpdateResult("GitHub จำกัดคำขอชั่วคราว กรุณาลองใหม่ภายหลัง", null, null);
            if (code < 200 || code >= 300) return new UpdateResult("GitHub ตอบกลับ HTTP " + code, null, null);
            byte[] body;
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int total = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > 512 * 1024) throw new java.io.IOException("ข้อมูล Release ใหญ่เกินกำหนด");
                    output.write(buffer, 0, count);
                }
                body = output.toByteArray();
            }
            JSONObject release = new JSONObject(new String(body, java.nio.charset.StandardCharsets.UTF_8));
            if (release.optBoolean("draft", false)) return new UpdateResult("ไม่พบ Published Release", null, null);
            String tag = release.optString("tag_name", "");
            Matcher latest = RELEASE_VERSION.matcher(tag);
            if (!latest.matches()) return new UpdateResult("อ่านเวอร์ชัน Release ไม่ได้ ต้องใช้รูปแบบ v0.2.4", null, null);
            String installedName = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            Matcher installed = RELEASE_VERSION.matcher(installedName == null ? "" : installedName);
            if (!installed.matches()) return new UpdateResult("อ่านเวอร์ชันที่ติดตั้งไม่ได้: " + installedName, null, null);
            JSONArray assets = release.optJSONArray("assets");
            String apkUrl = null;
            if (assets != null) for (int i = 0; i < assets.length(); i++) {
                JSONObject asset = assets.optJSONObject(i);
                if (asset == null || !asset.optString("name", "").toLowerCase(java.util.Locale.ROOT).endsWith(".apk")) continue;
                String candidate = asset.optString("browser_download_url", "");
                URL assetUrl = new URL(candidate);
                if ("https".equalsIgnoreCase(assetUrl.getProtocol()) && "github.com".equalsIgnoreCase(assetUrl.getHost())) {
                    apkUrl = candidate;
                    break;
                }
            }
            if (apkUrl == null) return new UpdateResult("พบ Release " + tag + " แต่ไม่มีไฟล์ APK ที่ดาวน์โหลดจาก github.com", null, null);
            String notes = release.optString("body", "").trim();
            if (notes.length() > 1_200) notes = notes.substring(0, 1_200) + "…";
            int comparison = compareVersions(latest, installed);
            String title = release.optString("name", tag);
            if (comparison <= 0) return new UpdateResult("ติดตั้งอยู่ " + installedName + " · ล่าสุด " + tag
                    + (comparison == 0 ? "\nแอปเป็นเวอร์ชันล่าสุดแล้ว" : "\nRelease ล่าสุดเก่ากว่าเวอร์ชันที่ติดตั้ง")
                    + (notes.isEmpty() ? "" : "\n\nบันทึก Release:\n" + notes), null, title);
            return new UpdateResult("มีเวอร์ชันใหม่: " + tag + " (ติดตั้งอยู่ " + installedName + ")"
                    + (notes.isEmpty() ? "" : "\n\nบันทึก Release:\n" + notes), apkUrl, title);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private int compareVersions(Matcher first, Matcher second) {
        for (int i = 1; i <= 3; i++) {
            int comparison = new java.math.BigInteger(first.group(i)).compareTo(new java.math.BigInteger(second.group(i)));
            if (comparison != 0) return comparison;
        }
        return 0;
    }

    private String updateErrorMessage(Exception error) {
        if (error instanceof java.net.UnknownHostException || error instanceof java.net.SocketTimeoutException)
            return "ไม่มีอินเทอร์เน็ตหรือการเชื่อมต่อหมดเวลา";
        String detail = error.getMessage();
        return detail == null || detail.isEmpty() ? "เกิดข้อผิดพลาดเครือข่าย" : detail;
    }

    private void showUpdateResult(UpdateResult result) {
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("ตรวจสอบอัปเดต")
                .setMessage(result.message).setPositiveButton("ปิด", null);
        if (result.downloadUrl != null) dialog.setNeutralButton("ดาวน์โหลด APK", (ignored, which) -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(result.downloadUrl));
                startActivity(intent);
            } catch (Exception error) {
                new AlertDialog.Builder(this).setMessage("เปิดลิงก์ดาวน์โหลดไม่ได้")
                        .setPositiveButton("ตกลง", null).show();
            }
        });
        dialog.show();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateBackgroundButton();
        handler.removeCallbacks(backgroundStatePoll);
        handler.post(backgroundStatePoll);
    }

    @Override
    protected void onStart() {
        super.onStart();
        activityVisible = true;
        if (updateButton != null && !updateCheckInProgress) {
            updateButton.setEnabled(true);
            updateButton.setText("อัปเดต");
        }
        if (account != 0) applyAccountVisibilityMode(account);
    }

    @Override
    protected void onStop() {
        activityVisible = false;
        handler.removeCallbacks(backgroundStatePoll);
        // Save Mode removes game rendering surfaces. Do not apply it as a lifecycle
        // side effect while the user has asked to keep the game session running.
        if (!backgroundEnabled()) {
            for (int id : new ArrayList<>(accountIds)) applyAccountVisibilityMode(id);
        }
        super.onStop();
    }

    private void showUnsupported() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(24, 32, 24, 24);
        root.setBackgroundColor(0xff0d1017);

        TextView message = new TextView(this);
        message.setText("MULTI-PROFILE WEBVIEW REQUIRED\n\n"
                + "This device's installed Android System WebView does not report multi-profile support. "
                + "Lumivara will not create account sessions because cookies and logins could be shared. "
                + "Update Android System WebView and try again.");
        message.setTextColor(Color.WHITE);
        message.setTextSize(18);
        root.addView(message);
        setContentView(root);
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextColor(Color.WHITE);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff263244));
        return button;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void setSidebarCollapsed(boolean collapsed) {
        sidebarCollapsed = collapsed;
        ViewGroup.LayoutParams width = sidebar.getLayoutParams();
        width.width = dp(collapsed ? 52 : 196);
        sidebar.setLayoutParams(width);
        sidebarTitle.setVisibility(collapsed ? View.GONE : View.VISIBLE);
        sidebarCount.setVisibility(collapsed ? View.GONE : View.VISIBLE);
        sidebarToggle.setText(collapsed ? "›" : "‹");
        sidebarToggle.setContentDescription(collapsed ? "ขยายแถบบัญชี" : "ย่อแถบบัญชี");
        addAccountButton.setText(collapsed ? "+" : "+ เพิ่มบัญชี");
        addAccountButton.setContentDescription("เพิ่มบัญชีเกม");
        for (int id : accountIds) applyAccountRowMode(id);
        getSharedPreferences("accounts", MODE_PRIVATE).edit()
                .putBoolean("sidebar_collapsed", collapsed).apply();
    }

    private void applyAccountRowMode(int id) {
        LinearLayout row = accountRows.get(id);
        LinearLayout info = accountInfoViews.get(id);
        Button remove = accountRemoveButtons.get(id);
        if (row == null || info == null || remove == null) return;
        info.setVisibility(sidebarCollapsed ? View.GONE : View.VISIBLE);
        remove.setVisibility(sidebarCollapsed ? View.GONE : View.VISIBLE);
        ViewGroup.LayoutParams size = row.getLayoutParams();
        size.height = dp(sidebarCollapsed ? 42 : 72);
        row.setLayoutParams(size);
    }

    private void restoreAccounts() {
        android.content.SharedPreferences preferences = getSharedPreferences("accounts", MODE_PRIVATE);
        String saved = preferences.getString("ids", null);
        if (saved == null) {
            addAccount();
            return;
        }
        try {
            JSONArray ids = new JSONArray(saved);
            for (int index = 0; index < ids.length(); index++) {
                int id = ids.getInt(index);
                if (id > 0 && !accountIds.contains(id)) registerAccount(id);
            }
        } catch (Exception error) {
            status.setText("อ่านรายการบัญชีที่บันทึกไว้ไม่ได้");
        }
        if (!accountIds.isEmpty()) {
            int selected = preferences.getInt("selected", accountIds.get(0));
            selectAccount(accountIds.contains(selected) ? selected : accountIds.get(0));
            loadNextAccount();
        }
        updateAccountCount();
    }

    private void persistAccounts() {
        JSONArray ids = new JSONArray();
        for (int id : accountIds) ids.put(id);
        getSharedPreferences("accounts", MODE_PRIVATE).edit()
                .putString("ids", ids.toString()).putInt("selected", account).apply();
        updateAccountCount();
    }

    private void updateAccountCount() {
        sidebarCount.setText(accountIds.size() + " บัญชี");
    }

    private void addAccount() {
        android.content.SharedPreferences preferences = getSharedPreferences("accounts", MODE_PRIVATE);
        int id = Math.max(1, preferences.getInt("next_id", 1));
        while (accountIds.contains(id)) id++;
        preferences.edit().putInt("next_id", id + 1).apply();
        boolean queueIdle = loadStarted.size() == loadQueueAdvanced.size();
        registerAccount(id);
        selectAccount(id);
        persistAccounts();
        if (backgroundEnabled()) startBackgroundService();
        if (queueIdle) loadNextAccount();
    }

    private void registerAccount(int id) {
        accountIds.add(id);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(3), dp(3), dp(2), dp(3));
        row.setBackgroundColor(0xff172231);
        row.setFocusable(true);
        row.setContentDescription("เลือกบัญชี " + id);
        accountRows.put(id, row);

        FrameLayout portrait = new FrameLayout(this);
        row.addView(portrait, new LinearLayout.LayoutParams(dp(34), dp(34)));
        ImageView avatar = new ImageView(this);
        avatar.setBackgroundColor(0xff25374b);
        avatar.setContentDescription("ตัวละครบัญชี " + id);
        portrait.addView(avatar, new FrameLayout.LayoutParams(-1, -1));
        accountAvatars.put(id, avatar);
        TextView classIcon = new TextView(this);
        classIcon.setText("◈");
        classIcon.setTextSize(13);
        classIcon.setTextColor(Color.WHITE);
        classIcon.setBackgroundColor(0xff182633);
        classIcon.setGravity(Gravity.CENTER);
        portrait.addView(classIcon, new FrameLayout.LayoutParams(dp(17), dp(17), Gravity.RIGHT | Gravity.BOTTOM));
        accountClasses.put(id, classIcon);

        LinearLayout info = new LinearLayout(this);
        info.setOrientation(LinearLayout.VERTICAL);
        info.setPadding(dp(4), 0, 0, 0);
        row.addView(info, new LinearLayout.LayoutParams(0, -1, 1));
        accountInfoViews.put(id, info);
        Button tab = button("บัญชี " + id);
        tab.setGravity(Gravity.LEFT | Gravity.CENTER_VERTICAL);
        tab.setPadding(dp(4), 0, 0, 0);
        tab.setTextSize(11);
        tab.setMinWidth(0);
        tab.setMinimumWidth(0);
        tab.setMinHeight(0);
        tab.setMinimumHeight(0);
        tab.setOnClickListener(view -> selectAccount(id));
        info.addView(tab, new LinearLayout.LayoutParams(-1, dp(28)));
        accountButtons.put(id, tab);
        accountNames.put(id, tab);

        TextView details = new TextView(this);
        details.setText("Lv. —  ·  Silver —");
        details.setTextColor(0xfff0cb75);
        details.setTextSize(9);
        details.setSingleLine(true);
        details.setEllipsize(android.text.TextUtils.TruncateAt.END);
        info.addView(details, new LinearLayout.LayoutParams(-1, dp(15)));
        accountDetails.put(id, details);

        TextView hpValue = new TextView(this);
        hpValue.setTextSize(8);
        hpValue.setTextColor(0xffcbd5e1);
        hpValue.setSingleLine(true);
        hpValue.setEllipsize(android.text.TextUtils.TruncateAt.END);
        info.addView(hpValue, new LinearLayout.LayoutParams(-1, dp(11)));
        accountHpValues.put(id, hpValue);
        FrameLayout hpTrack = new FrameLayout(this);
        ProgressBar hp = vitalBar(0xffe96775);
        hpTrack.addView(hp, new FrameLayout.LayoutParams(-1, -1));
        View shield = new View(this);
        shield.setBackgroundColor(0xffc8a6ff);
        hpTrack.addView(shield, new FrameLayout.LayoutParams(0, -1));
        accountHpTracks.put(id, hpTrack);
        accountHpShields.put(id, shield);
        ProgressBar sp = vitalBar(0xff6fa7f5);
        info.addView(hpTrack, new LinearLayout.LayoutParams(-1, dp(5)));
        info.addView(sp, new LinearLayout.LayoutParams(-1, dp(5)));
        accountVitals.put(id, new ProgressBar[]{hp, sp});
        row.setOnClickListener(view -> selectAccount(id));

        Button remove = button("×");
        remove.setTextSize(16);
        remove.setMinWidth(0);
        remove.setMinimumWidth(0);
        remove.setOnClickListener(view -> confirmRemoveAccount(id));
        row.addView(remove, new LinearLayout.LayoutParams(dp(26), dp(32)));
        accountRemoveButtons.put(id, remove);
        LinearLayout.LayoutParams rowLayout = new LinearLayout.LayoutParams(-1, dp(82));
        rowLayout.bottomMargin = dp(3);
        accountList.addView(row, rowLayout);
        tab.setTag(row);
        createAccount(id);
        applyAccountRowMode(id);
        updateAccountCount();
    }

    private ProgressBar vitalBar(int color) {
        ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setProgress(0);
        bar.setProgressTintList(android.content.res.ColorStateList.valueOf(color));
        bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff283648));
        return bar;
    }

    private void confirmRemoveAccount(int id) {
        new android.app.AlertDialog.Builder(this)
                .setTitle("ลบบัญชี " + id + " จากรายการ?")
                .setMessage("แอปจะปิดหน้าเกมของบัญชีนี้ ข้อมูลล็อกอินเดิมยังอยู่ในเครื่อง")
                .setNegativeButton("ยกเลิก", null)
                .setPositiveButton("ลบ", (dialog, which) -> removeAccount(id))
                .show();
    }

    private void removeAccount(int id) {
        FollowState follow = followStates.remove(id);
        if (follow != null) { follow.enabled = false; handler.removeCallbacks(follow.poll); }
        DwellState dwell = dwellStates.remove(id);
        if (dwell != null) { dwell.active = false; handler.removeCallbacks(dwell.poll); }
        cancelPriestMode(id, "Disabled · account removed");
        for (WebView popup : new ArrayList<>(popupViews)) {
            if (Integer.valueOf(id).equals(popupOwners.get(popup))) {
                popupViews.remove(popup);
                popupOwners.remove(popup);
                googleAuthViews.remove(popup);
                completedGoogleAuthViews.remove(popup);
                gameContainer.removeView(popup);
                popup.destroy();
            }
        }
        WebView removed = accountViews.remove(id);
        if (removed != null) {
            gameContainer.removeView(removed);
            removed.stopLoading();
            removed.destroy();
        }
        Button tab = accountButtons.remove(id);
        if (tab != null) accountList.removeView((View) tab.getTag());
        accountRows.remove(id);
        accountInfoViews.remove(id);
        accountRemoveButtons.remove(id);
        accountNames.remove(id);
        accountDetails.remove(id);
        accountAvatars.remove(id);
        accountClasses.remove(id);
        avatarSources.remove(id);
        accountVitals.remove(id);
        accountHpTracks.remove(id);
        accountHpShields.remove(id);
        accountHpValues.remove(id);
        accountIds.remove(Integer.valueOf(id));
        loadStarted.remove(id);
        loadQueueAdvanced.remove(id);
        if (account == id) {
            account = 0;
            web = null;
            if (accountIds.isEmpty()) {
                activeTitle.setText("บัญชีที่เลือก");
                status.setText("กด + ด้านซ้ายเพื่อเพิ่มบัญชีเกม");
                pageState.setText("หน้าเกม · ไม่มีบัญชี");
                farmState.setText("จุดฟาร์ม · ยังไม่กำหนด");
            } else selectAccount(accountIds.get(0));
        }
        persistAccounts();
        if (accountIds.isEmpty()) setBackgroundEnabled(false);
        if (loadStarted.size() == loadQueueAdvanced.size()) loadNextAccount();
    }

    private void pollAccountInfo() {
        if (isFinishing()) return;
        for (int id : new ArrayList<>(accountIds)) {
            WebView view = accountViews.get(id);
            if (view != null && loadStarted.contains(id)) updateAccountInfo(id, view);
        }
        handler.postDelayed(this::pollAccountInfo, 10_000L);
    }

    private void updateAccountInfo(int id, WebView view) {
        if (!isGameOrigin(view.getUrl())) return;
        String script = "(() => {"
                + "const card=document.getElementById('mm-profile-card');if(!card)return null;"
                + "const text=id=>card.querySelector('#'+id)?.textContent?.trim()||'';"
                + "const silver=card.querySelector('#mm-player-silver');"
                + "return {characterName:text('mm-player-name'),className:text('mm-player-class'),"
                + "avatar:card.querySelector('#mm-avatar')?.getAttribute('src')||'',"
                + "level:text('mm-player-level'),silver:silver?.textContent?.trim()||'',"
                + "hp:text('mm-val-hp'),sp:text('mm-val-sp'),"
                + "farmPoint:localStorage.getItem('lumivara.android.point')||''};})()";
        view.evaluateJavascript(script, result -> {
            if (accountViews.get(id) != view || result == null || "null".equals(result)) return;
            try {
                JSONObject info = new JSONObject(result);
                String name = info.optString("characterName", "").trim();
                TextView label = accountNames.get(id);
                if (label != null && !name.isEmpty() && !"-".equals(name)) {
                    label.setText(name.length() > 32 ? name.substring(0, 32) : name);
                    LinearLayout row = accountRows.get(id);
                    if (row != null) row.setContentDescription("เลือกบัญชี " + label.getText());
                    if (account == id) {
                        activeTitle.setText("บัญชีที่เลือก · " + label.getText());
                        pageState.setText("หน้าเกม · พบตัวละคร");
                    }
                }
                TextView details = accountDetails.get(id);
                if (details != null) {
                    String level = info.optString("level", "").trim();
                    String silver = info.optString("silver", "").trim();
                    details.setText((level.isEmpty() ? "Lv. —" : level) + "  ·  Silver "
                            + (silver.isEmpty() ? "—" : silver));
                    details.setContentDescription("เลเวล " + level + " Silver " + silver
                            + " HP " + info.optString("hp") + " SP " + info.optString("sp"));
                }
                String point = info.optString("farmPoint", "");
                if (account == id) {
                    try {
                        JSONObject saved = new JSONObject(point);
                        farmState.setText("จุดฟาร์ม · " + saved.optString("mapName", "บันทึกแล้ว"));
                    } catch (Exception ignored) {
                        farmState.setText("จุดฟาร์ม · ยังไม่กำหนด");
                    }
                }
                ProgressBar[] bars = accountVitals.get(id);
                if (bars != null) {
                    bars[0].setProgress(vitalPercent(info.optString("hp")));
                    bars[1].setProgress(vitalPercent(info.optString("sp")));
                }
                double[] hpParts = hpParts(info.optString("hp"));
                TextView hpValue = accountHpValues.get(id);
                if (hpValue != null) hpValue.setText(hpParts == null ? "" : hpDisplay(info.optString("hp")));
                FrameLayout hpTrack = accountHpTracks.get(id);
                View hpShield = accountHpShields.get(id);
                if (hpTrack != null && hpShield != null) {
                    hpTrack.post(() -> {
                        int width = hpTrack.getWidth();
                        if (hpParts == null || width <= 0) {
                            hpShield.setVisibility(View.GONE);
                            return;
                        }
                        int left = (int) (width * Math.max(0, Math.min(100, hpParts[2])) / 100);
                        int shieldWidth = (int) (width * Math.max(0,
                                Math.min(100 - hpParts[2], hpParts[3])) / 100);
                        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(shieldWidth, -1);
                        params.leftMargin = left;
                        hpShield.setLayoutParams(params);
                        hpShield.setVisibility(shieldWidth > 0 ? View.VISIBLE : View.GONE);
                    });
                }
                ImageView avatar = accountAvatars.get(id);
                TextView classIcon = accountClasses.get(id);
                if (classIcon != null) {
                    String className = info.optString("className", "").trim();
                    classIcon.setText(classSymbol(className));
                    classIcon.setContentDescription("อาชีพ " + className);
                }
                String source = info.optString("avatar", "");
                if (avatar != null && !source.equals(avatarSources.get(id)) && source.length() < 150_000
                        && source.matches("^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$")) {
                    int separator = source.indexOf(',');
                    byte[] bytes = android.util.Base64.decode(source.substring(separator + 1), android.util.Base64.DEFAULT);
                    avatar.setImageBitmap(android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length));
                    avatarSources.put(id, source);
                }
            } catch (Exception ignored) {
                // Keep the last readable account data while the game navigates.
            }
        });
    }

    private int vitalPercent(String value) {
        double[] values = hpParts(value);
        return values == null ? 0 : (int) values[2];
    }

    private double[] hpParts(String value) {
        String[] shieldSplit = value.replace(",", "").trim().split("\\+");
        String[] values = shieldSplit[0].trim().split("/");
        if (values.length != 2) return null;
        try {
            double current = Double.parseDouble(values[0].trim());
            double maximum = Double.parseDouble(values[1].trim());
            double shield = shieldSplit.length > 1 ? Double.parseDouble(shieldSplit[1].trim()) : 0;
            if (maximum <= 0 || current < 0 || shield < 0) return null;
            double combinedMaximum = maximum + shield;
            return new double[]{current, maximum, Math.max(0, Math.min(100, 100 * current / combinedMaximum)),
                    Math.max(0, Math.min(100, 100 * shield / combinedMaximum))};
        } catch (NumberFormatException ignored) {
            return null;
        }
    }

    private String hpDisplay(String value) {
        String[] parts = value.trim().split("\\+");
        String[] values = parts[0].trim().split("/");
        if (values.length != 2) return "";
        String result = values[0].trim() + " / " + values[1].trim();
        return parts.length > 1 ? result + " +" + parts[1].trim() : result;
    }

    private String classSymbol(String name) {
        switch (name.toLowerCase(java.util.Locale.ROOT).replace(" ", "")) {
            case "sword": case "kensei": return "⚔";
            case "mage": return "✦";
            case "archer": return "➶";
            case "cleric": return "✚";
            case "merchant": return "⚒";
            case "thief": return "◆";
            default: return "◈";
        }
    }

    private void createAccount(int id) {
        String profileName = profileName(id);
        ProfileStore.getInstance().getOrCreateProfile(profileName);
        WebView accountWebView = createWebView(profileName, id, false);
        accountViews.put(id, accountWebView);
        accountWebView.setVisibility(View.GONE);
        gameContainer.addView(accountWebView, new FrameLayout.LayoutParams(-1, -1));
    }

    private void loadNextAccount() {
        for (int id : accountIds) {
            if (loadStarted.contains(id)) continue;
            loadStarted.add(id);
            final int accountId = id;
            WebView next = accountViews.get(id);
            if (next != null) {
                next.loadUrl(GAME_URL);
                handler.postDelayed(() -> advanceLoadQueue(accountId), 45_000L);
            }
            return;
        }
    }

    private void selectAccount(int id) {
        if (!accountIds.contains(id)) return;
        int previous = account;
        selectionEpoch++;
        account = id;
        web = accountViews.get(id);
        for (Map.Entry<Integer, Button> entry : accountButtons.entrySet()) {
            entry.getValue().setBackgroundTintList(android.content.res.ColorStateList.valueOf(
                    entry.getKey() == id ? 0xff2468c4 : 0xff263244));
            LinearLayout row = accountRows.get(entry.getKey());
            if (row != null) row.setBackgroundColor(entry.getKey() == id ? 0xff193454 : 0xff172231);
        }
        for (Map.Entry<Integer, WebView> entry : accountViews.entrySet()) {
            entry.getValue().setVisibility(!dashboardVisible && entry.getKey() == id ? View.VISIBLE : View.GONE);
        }
        for (WebView popup : popupViews) {
            popup.setVisibility(Integer.valueOf(id).equals(popupOwners.get(popup)) ? View.VISIBLE : View.GONE);
        }
        updateAuthCloseButton();
        activeTitle.setText("บัญชีที่เลือก · " + accountButtons.get(id).getText());
        pageState.setText("หน้าเกม · " + (loadStarted.contains(id) ? "กำลังโหลด" : "รอโหลด"));
        farmState.setText("จุดฟาร์ม · ยังไม่กำหนด");
        status.setText("ACCOUNT " + String.format("%02d", id)
                + " · page load does not confirm game readiness");
        updatePriestUi(id);
        persistAccounts();
        if (previous != 0 && previous != id) applyAccountVisibilityMode(previous);
        applyAccountVisibilityMode(id);
    }

    private void showDashboard(boolean show) {
        dashboardVisible = show;
        if (dashboardContainer != null && dashboardContainer.getParent() instanceof View) {
            ((View) dashboardContainer.getParent()).setVisibility(show ? View.VISIBLE : View.GONE);
        }
        for (Map.Entry<Integer, WebView> entry : accountViews.entrySet()) {
            entry.getValue().setVisibility(!show && entry.getKey() == account ? View.VISIBLE : View.GONE);
        }
        for (WebView popup : popupViews) {
            popup.setVisibility(!show && Integer.valueOf(account).equals(popupOwners.get(popup)) ? View.VISIBLE : View.GONE);
        }
    }

    private void pollDashboard() {
        if (isFinishing()) return;
        final String script = "(() => {const read=(id)=>document.getElementById(id)?.textContent?.trim()||'';"
                + "const storage=read('storage-count').match(/([\\d,]+)\\s*\\/\\s*([\\d,]+)/);"
                + "const wt=read('menu-premium-weight').match(/(\\d+(?:\\.\\d+)?)\\s*%/);"
                + "const hp=read('mm-val-hp').match(/^([\\d,]+(?:\\.\\d+)?)\\s*\\//);const hpValue=hp?Number(hp[1].replace(/,/g,'')):null;"
                + "const revive=document.getElementById('revive-here-button');const rect=revive?.getBoundingClientRect();"
                + "const visible=!!(revive&&!revive.hidden&&revive.getAttribute('aria-hidden')!=='true'&&rect&&rect.width>0&&rect.height>0&&getComputedStyle(revive).display!=='none'&&getComputedStyle(revive).visibility!=='hidden');"
                + "return JSON.stringify({storage:storage?Number(storage[1].replace(/,/g,'')):null,storageMax:storage?Number(storage[2].replace(/,/g,'')):null,"
                + "weight:wt?Number(wt[1]):null,bagCount:(()=>{const grid=document.querySelector('.bag-grid');return grid?[...grid.querySelectorAll('button.bag-slot')].filter(b=>!!(b.querySelector('.bag-name')?.textContent?.trim()||b.querySelector('img')?.alt?.trim())).length:null})(),"
                + "dead:!!(hpValue===0&&visible),hp:hpValue,reviveVisible:visible});})()";
        for (Map.Entry<Integer, WebView> entry : accountViews.entrySet()) {
            int id = entry.getKey();
            WebView target = entry.getValue();
            if (!isGameOrigin(target.getUrl())) continue;
            target.evaluateJavascript(script, raw -> {
                try {
                    String decoded = raw == null ? "" : raw;
                    if (decoded.startsWith("\"") && decoded.endsWith("\"")) decoded = (String) new JSONTokener(decoded).nextValue();
                    JSONObject data = new JSONObject(decoded);
                    if (isFinishing() || !accountIds.contains(id) || accountViews.get(id) != target) return;
                    dashboardData.put(id, data);
                    boolean dead = data.optBoolean("dead", false);
                    android.content.SharedPreferences prefs = getSharedPreferences(profileName(id), MODE_PRIVATE);
                    if (dead || data.optInt("hp", -1) > 0) prefs.edit().putBoolean("dashboard_death_observed", true).apply();
                    boolean persistedDeathLatch = prefs.getBoolean("dashboard_death_latched", false);
                    if (dead && !persistedDeathLatch) {
                        deathLatched.add(id);
                        int count = prefs.getInt("dashboard_death_count", 0) + 1;
                        String log = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.getDefault()).format(new java.util.Date());
                        String oldLog = prefs.getString("dashboard_death_log", "");
                        String nextLog = log + " · ตาย " + count + (oldLog.isEmpty() ? "" : "\n" + oldLog);
                        prefs.edit().putInt("dashboard_death_count", count).putString("dashboard_death_log", nextLog)
                                .putBoolean("dashboard_death_latched", true).apply();
                    } else if (dead) deathLatched.add(id);
                    else if (data.optInt("hp", -1) > 0) {
                        deathLatched.remove(id);
                        prefs.edit().putBoolean("dashboard_death_latched", false).apply();
                    }
                    renderDashboard();
                } catch (Exception ignored) { }
            });
        }
        handler.postDelayed(this::pollDashboard, POLL_MS);
    }

    private void renderDashboard() {
        if (dashboardRows == null || dashboardTotals == null) return;
        dashboardRows.removeAllViews();
        int storage = 0, bag = 0, totalDeaths = 0, storageAccounts = 0, bagAccounts = 0, deathAccounts = 0;
        boolean hasStorage = false, hasBag = false;
        for (int id : accountIds) {
            JSONObject data = dashboardData.get(id);
            android.content.SharedPreferences prefs = getSharedPreferences(profileName(id), MODE_PRIVATE);
            int deaths = prefs.getInt("dashboard_death_count", 0);
            if (prefs.getBoolean("dashboard_death_observed", false)) { totalDeaths += deaths; deathAccounts++; }
            if (data != null && !data.isNull("storage")) { storage += data.optInt("storage"); hasStorage = true; storageAccounts++; }
            if (data != null && !data.isNull("bagCount")) { bag += data.optInt("bagCount"); hasBag = true; bagAccounts++; }
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(10), dp(8), dp(10), dp(8));
            card.setBackgroundColor(0xff172231);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.setMargins(0, dp(8), 0, 0);
            dashboardRows.addView(card, lp);
            TextView title = new TextView(this);
            title.setText("บัญชี " + id + " · " + (accountButtons.containsKey(id) ? accountButtons.get(id).getText() : ""));
            title.setTextColor(0xffa9caff); title.setTextSize(14);
            card.addView(title);
            TextView values = new TextView(this);
            String storageValue = data != null && !data.isNull("storage") && !data.isNull("storageMax") ? data.optInt("storage") + " / " + data.optInt("storageMax") : "—";
            String weightValue = data != null && !data.isNull("weight") ? data.optDouble("weight") + "%" : "—";
            String bagValue = data != null && !data.isNull("bagCount") ? data.optInt("bagCount") + " ช่อง" : "—";
            String deathValue = prefs.getBoolean("dashboard_death_observed", false) ? deaths + " ครั้ง" : "—";
            values.setText("คลัง: " + storageValue + "   น้ำหนัก: " + weightValue + "   ของในตัว: " + bagValue + "\nตาย: " + deathValue);
            values.setTextColor(0xffd8e2ee); values.setTextSize(12); card.addView(values);
            TextView log = new TextView(this);
            String deathLog = prefs.getString("dashboard_death_log", "");
            log.setText("บันทึกตาย: " + (deathLog.isEmpty() ? "—" : deathLog));
            log.setTextColor(0xff93a2b5); log.setTextSize(11); card.addView(log);
        }
        dashboardTotals.setText("ข้อมูลรวมเฉพาะบัญชีที่อ่านได้ (" + accountIds.size() + " บัญชีทั้งหมด)\n"
                + "จำนวนในคลัง (" + storageAccounts + " บัญชี): " + (hasStorage ? storage : "—")
                + "   ช่องของในตัว (" + bagAccounts + " บัญชี): " + (hasBag ? bag : "—")
                + "   ตาย (" + deathAccounts + " บัญชี): " + (deathAccounts > 0 ? totalDeaths + " ครั้ง" : "—"));
    }

    private void applyAccountVisibilityMode(int id) {
        WebView target = accountViews.get(id);
        if (target == null || !isGameOrigin(target.getUrl())) return;
        // A hidden WebView is not guaranteed to stay connected, but removing its
        // canvases or activating the game's saver makes continued play less likely.
        if (!activityVisible && backgroundEnabled()) return;
        if (activityVisible && id == account) {
            int epoch = selectionEpoch;
            setCanvasReduction(target, false, ignored -> handler.postDelayed(() -> {
                if (epoch == selectionEpoch && activityVisible && accountViews.get(id) == target
                        && id == account) unlockSaveMode(id, target, epoch, 0);
            }, 200L));
        } else {
            String save = "(() => {"
                    + "window.__lumivaraUnlockToken=(window.__lumivaraUnlockToken||0)+1;"
                    + "const overlay=document.getElementById('battery-saver');"
                    + "if(overlay&&!overlay.hasAttribute('hidden'))return 'already-saved';"
                    + "if(Date.now()-(window.__lumivaraSaveRequestedAt||0)<3000)"
                    + "return 'save-pending';"
                    + "const button=document.getElementById('hud-battery-saver');"
                    + "if(!button||button.disabled||button.getAttribute('aria-disabled')==='true')"
                    + "return 'save-control-unavailable';"
                    + "const options={bubbles:true,cancelable:true,view:window};"
                    + "if(typeof PointerEvent==='function')button.dispatchEvent(new PointerEvent('pointerdown',options));"
                    + "button.dispatchEvent(new MouseEvent('mousedown',options));"
                    + "if(typeof PointerEvent==='function')button.dispatchEvent(new PointerEvent('pointerup',options));"
                    + "button.dispatchEvent(new MouseEvent('mouseup',options));"
                    + "button.dispatchEvent(new MouseEvent('click',options));"
                    + "window.__lumivaraSaveRequestedAt=Date.now();"
                    + "return 'save-requested';})()";
            target.evaluateJavascript(save, result -> {
                handler.postDelayed(() -> {
                    if (accountViews.get(id) != target || (activityVisible && id == account)
                            || !isGameOrigin(target.getUrl())) return;
                    target.evaluateJavascript("(() => {const saver=document.getElementById('battery-saver');"
                            + "return !!saver&&!saver.hasAttribute('hidden');})()", saved -> {
                        if (accountViews.get(id) != target || (activityVisible && id == account)) return;
                        if (!"true".equals(saved)) {
                            android.util.Log.w("Lumivara", "Save Mode not confirmed for account " + id
                                    + ": " + decodeJavaScriptResult(result));
                            if (id == account) status.setText("บัญชี " + id + " ยังไม่ยืนยัน Save Mode");
                        }
                        setCanvasReduction(target, true, ignored -> { });
                    });
                }, 500L);
            });
        }
    }

    private void setCanvasReduction(WebView target, boolean enabled,
                                    java.util.function.Consumer<String> callback) {
        if (!isGameOrigin(target.getUrl())) {
            callback.accept("page-not-ready");
            return;
        }
        String script = "(() => {"
                + "const originals=window.__lumivaraCanvasOriginals="
                + "window.__lumivaraCanvasOriginals||new Map();"
                + "if(" + enabled + "){"
                + "if(window.__lumivaraCanvasDisabled)return 'already-reduced';"
                + "window.__lumivaraCanvasDisabled=true;"
                + "const remove=canvas=>{if(originals.has(canvas))return;"
                + "const placeholder=document.createComment('lumivara-canvas-placeholder');"
                + "originals.set(canvas,placeholder);canvas.replaceWith(placeholder);};"
                + "document.querySelectorAll('canvas').forEach(remove);"
                + "window.__lumivaraCanvasObserver=new MutationObserver(records=>{"
                + "for(const record of records)for(const node of record.addedNodes){"
                + "if(node.nodeType!==1)continue;"
                + "if(node.localName==='canvas')remove(node);"
                + "else node.querySelectorAll?.('canvas').forEach(remove);}});"
                + "window.__lumivaraCanvasObserver.observe(document.documentElement,"
                + "{childList:true,subtree:true});return 'reduced';}"
                + "window.__lumivaraCanvasObserver?.disconnect();"
                + "window.__lumivaraCanvasObserver=null;"
                + "for(const [canvas,placeholder] of originals)"
                + "if(placeholder.parentNode)placeholder.replaceWith(canvas);"
                + "originals.clear();window.__lumivaraCanvasDisabled=false;return 'restored';})()";
        target.evaluateJavascript(script, result -> callback.accept(decodeJavaScriptResult(result)));
    }

    private void unlockSaveMode(int id, WebView target, int epoch, int attempt) {
        if (accountViews.get(id) != target || id != account || !activityVisible
                || epoch != selectionEpoch || !isGameOrigin(target.getUrl())) return;
        String drag = "(() => {"
                + "const overlay=document.getElementById('battery-saver');"
                + "if(!overlay||overlay.hasAttribute('hidden')){"
                + "window.__lumivaraSaveRequestedAt=0;return 'already-unlocked';}"
                + "const slider=document.querySelector('.bs-unlock');"
                + "if(!slider)return 'unlock-control-unavailable';"
                + "const knob=slider.querySelector('.bs-unlock-knob')||slider;"
                + "const a=slider.getBoundingClientRect(),b=knob.getBoundingClientRect();"
                + "if(a.width<=0||a.height<=0)return 'unlock-not-laid-out';"
                + "const y=a.top+a.height/2,start=Math.max(a.left,b.left+b.width/2);"
                + "const end=a.right-Math.max(b.width/2,1);"
                + "const token=(window.__lumivaraUnlockToken||0)+1;window.__lumivaraUnlockToken=token;"
                + "window.__lumivaraSaveRequestedAt=0;"
                + "const dispatch=(type,x)=>{const options={bubbles:true,cancelable:true,view:window,"
                + "clientX:x,clientY:y,button:0,buttons:type.endsWith('up')?0:1,"
                + "pointerId:1,pointerType:'mouse'};"
                + "if(type.startsWith('pointer')){if(typeof PointerEvent==='function')"
                + "knob.dispatchEvent(new PointerEvent(type,options));}"
                + "else knob.dispatchEvent(new MouseEvent(type,options));};"
                + "const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));"
                + "(async()=>{dispatch('pointerdown',start);dispatch('mousedown',start);"
                + "await sleep(150);for(let step=1;step<=8;step++){"
                + "if(window.__lumivaraUnlockToken!==token)return;"
                + "const x=start+(end-start)*step/8;dispatch('pointermove',x);"
                + "dispatch('mousemove',x);await sleep(50);}await sleep(200);"
                + "if(window.__lumivaraUnlockToken!==token)return;"
                + "dispatch('pointerup',end);dispatch('mouseup',end);})();"
                + "return 'unlock-requested';})()";
        target.evaluateJavascript(drag, result -> {
            if (accountViews.get(id) != target || id != account || epoch != selectionEpoch) return;
            String outcome = decodeJavaScriptResult(result);
            if ("unlock-not-laid-out".equals(outcome) && attempt < 2) {
                handler.postDelayed(() -> unlockSaveMode(id, target, epoch, attempt + 1), 300L);
            } else if ("unlock-requested".equals(outcome)) {
                handler.postDelayed(() -> verifySaveModeUnlocked(id, target, epoch), 1_200L);
            } else if (!"already-unlocked".equals(outcome)) {
                status.setText("ปลด Save Mode ไม่สำเร็จ: " + outcome);
            }
        });
    }

    private void verifySaveModeUnlocked(int id, WebView target, int epoch) {
        if (accountViews.get(id) != target || id != account || epoch != selectionEpoch
                || !activityVisible || !isGameOrigin(target.getUrl())) return;
        target.evaluateJavascript("(() => {const saver=document.getElementById('battery-saver');"
                + "return !saver||saver.hasAttribute('hidden');})()", result -> {
            if (accountViews.get(id) == target && id == account && epoch == selectionEpoch
                    && !"true".equals(result)) status.setText("ลากปลด Save Mode แล้ว แต่ยังไม่พบสถานะปลดล็อก");
        });
    }

    private String profileName(int id) {
        return "lumivara-account-" + id;
    }

    private WebView createWebView(String profile, int ownerId, boolean popup) {
        WebView view = new WebView(this);
        WebViewCompat.setProfile(view, profile);

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportZoom(false);
        settings.setLoadsImagesAutomatically(true);
        settings.setBlockNetworkImage(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDefaultTextEncodingName("UTF-8");
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView source, boolean dialog, boolean userGesture, Message result) {
                if (!userGesture && !googleAuthViews.contains(source)) return false;
                if (!isGameOrigin(source.getUrl()) && !googleAuthViews.contains(source)) return false;
                WebView auth = createWebView(profileName(ownerId), ownerId, true);
                popupViews.add(auth);
                popupOwners.put(auth, ownerId);
                auth.setVisibility(ownerId == account ? View.VISIBLE : View.GONE);
                gameContainer.addView(auth, new FrameLayout.LayoutParams(-1, -1));
                updateAuthCloseButton();
                WebView.WebViewTransport transport = (WebView.WebViewTransport) result.obj;
                transport.setWebView(auth);
                result.sendToTarget();
                return true;
            }

            @Override
            public void onCloseWindow(WebView window) {
                closeAuthPopup(window);
            }
        });
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView target, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                return blockExternalNavigation(target, ownerId, request.getUrl().toString(), request.hasGesture());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView target, String url) {
                return blockExternalNavigation(target, ownerId, url, true);
            }

            @Override
            public void onPageStarted(WebView target, String url, android.graphics.Bitmap favicon) {
                if (!popup && isGameOrigin(url) && priestCaptures.remove(ownerId)) {
                    priestRequestGenerations.put(ownerId,
                            priestRequestGenerations.getOrDefault(ownerId, 0) + 1);
                    updatePriestUi(ownerId);
                    setPriestPanelStatus(ownerId, "Map capture cancelled by page navigation");
                }
                if (isGameOrigin(url)) {
                    if (googleAuthViews.remove(target) && popup) completedGoogleAuthViews.add(target);
                } else if (isGoogleAuthUrl(url)
                        && (googleAuthViews.contains(target) || isGoogleAuthEntry(url))) {
                    googleAuthViews.add(target);
                } else if (popup && "about:blank".equals(url)) {
                    return;
                } else {
                    target.stopLoading();
                    if (ownerId == account) status.setText("บล็อกเว็บภายนอก: " + url);
                    if (popup) closeAuthPopup(target);
                    else if (target.canGoBack()) target.goBack();
                    else target.loadUrl(GAME_URL);
                    return;
                }
                super.onPageStarted(target, url, favicon);
            }

            @Override
            public void onPageFinished(WebView finished, String url) {
                if (popup) {
                    if (isGameOrigin(url) && completedGoogleAuthViews.contains(finished)
                            && popupViews.contains(finished)) {
                        handler.postDelayed(() -> {
                            if (!popupViews.contains(finished)) return;
                            closeAuthPopup(finished);
                            WebView game = accountViews.get(ownerId);
                            if (game != null && isGameOrigin(game.getUrl())) game.reload();
                        }, 1_000L);
                    }
                    return;
                }
                if (!isGameOrigin(url)) return;
                if (!popup && finished == web) {
                    status.setText("Page loaded · game readiness not confirmed");
                    pageState.setText("หน้าเกม · โหลดแล้ว");
                }
                if (!popup) updateAccountInfo(ownerId, finished);
                if (!popup) applyAccountVisibilityMode(ownerId);
                if (!popup) {
                    resumePriestAfterPageReady(ownerId, finished);
                    advanceLoadQueue(ownerId);
                }
            }

            @Override
            public void onReceivedError(WebView failed, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(failed, request, error);
                if (!popup && request.isForMainFrame()) {
                    TextView details = accountDetails.get(ownerId);
                    if (details != null) details.setText("โหลดหน้าเกมไม่สำเร็จ");
                    if (failed == web) {
                        pageState.setText("หน้าเกม · เชื่อมต่อไม่สำเร็จ (" + error.getErrorCode() + ")");
                        status.setText("Game connection failed · error " + error.getErrorCode());
                    }
                    advanceLoadQueue(ownerId);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView failed, RenderProcessGoneDetail detail) {
                recoverRenderer(failed, detail, ownerId, popup);
                return true;
            }
        });
        return view;
    }

    private boolean blockExternalNavigation(WebView target, int ownerId, String url, boolean userGesture) {
        if (isGameOrigin(url)) return false;
        if (isGoogleAuthUrl(url) && (googleAuthViews.contains(target) || isGoogleAuthEntry(url))) {
            googleAuthViews.add(target);
            return false;
        }
        if (ownerId == account) {
            status.setText("บล็อกเว็บภายนอก: " + url);
            if (userGesture) android.widget.Toast.makeText(this,
                    "เปิดได้เฉพาะหน้าเกม", android.widget.Toast.LENGTH_SHORT).show();
        }
        if (popupViews.contains(target)) closeAuthPopup(target);
        return true;
    }

    private void closeAuthPopup(WebView popup) {
        if (!popupViews.remove(popup)) return;
        popupOwners.remove(popup);
        googleAuthViews.remove(popup);
        completedGoogleAuthViews.remove(popup);
        popup.stopLoading();
        if (popup.getParent() instanceof ViewGroup) {
            ((ViewGroup) popup.getParent()).removeView(popup);
        }
        popup.destroy();
        updateAuthCloseButton();
    }

    private void updateAuthCloseButton() {
        if (closeAuthButton == null) return;
        boolean visible = false;
        for (WebView popup : popupViews) {
            if (Integer.valueOf(account).equals(popupOwners.get(popup))) {
                visible = true;
                break;
            }
        }
        closeAuthButton.setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    private boolean isGoogleAuthEntry(String url) {
        try {
            android.net.Uri uri = android.net.Uri.parse(url);
            return "https".equalsIgnoreCase(uri.getScheme())
                    && "accounts.google.com".equalsIgnoreCase(uri.getHost());
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isGoogleAuthUrl(String url) {
        try {
            android.net.Uri uri = android.net.Uri.parse(url);
            String host = uri.getHost();
            return "https".equalsIgnoreCase(uri.getScheme()) && host != null
                    && ("google.com".equalsIgnoreCase(host)
                    || host.toLowerCase(java.util.Locale.ROOT).endsWith(".google.com"));
        } catch (Exception ignored) {
            return false;
        }
    }

    private void advanceLoadQueue(int finishedId) {
        if (!accountIds.contains(finishedId)) return;
        if (!loadQueueAdvanced.add(finishedId)) return;
        handler.postDelayed(() -> {
            if (loadStarted.size() < accountIds.size()) loadNextAccount();
        }, 1_500L);
    }

    private void recoverRenderer(WebView failed, RenderProcessGoneDetail detail,
                                 int ownerId, boolean popup) {
        int id = ownerId;
        if (popup) {
            popupViews.remove(failed);
            popupOwners.remove(failed);
            googleAuthViews.remove(failed);
            completedGoogleAuthViews.remove(failed);
            if (failed.getParent() instanceof ViewGroup) {
                ((ViewGroup) failed.getParent()).removeView(failed);
            }
            failed.destroy();
            updateAuthCloseButton();
            if (id == account) status.setText("Sign-in popup renderer exited; reopen sign-in if needed");
            return;
        }
        if (priestCaptures.remove(id)) {
            priestRequestGenerations.put(id, priestRequestGenerations.getOrDefault(id, 0) + 1);
            updatePriestUi(id);
        }
        TextView details = accountDetails.get(id);
        if (details != null) details.setText("หน้าเกมหยุดทำงาน · กำลังกู้คืน");
        if (!popup && id == account) {
            status.setText("Account renderer exited · crash=" + detail.didCrash()
                    + " · recreating isolated WebView");
        }

        ViewGroup parent = (ViewGroup) failed.getParent();
        int index = parent == null ? 0 : parent.indexOfChild(failed);
        ViewGroup.LayoutParams params = failed.getLayoutParams();
        if (parent != null) parent.removeView(failed);
        failed.destroy();

        WebView replacement = createWebView(profileName(id), id, popup);
        if (popup) {
            popupViews.remove(failed);
            popupOwners.remove(failed);
            popupViews.add(replacement);
            popupOwners.put(replacement, id);
        } else {
            accountViews.put(id, replacement);
        }
        if (parent != null) parent.addView(replacement, index, params);
        if (!popup && id == account) web = replacement;
        replacement.setVisibility(id == account ? View.VISIBLE : View.GONE);
        if (!popup) {
            FollowState follow = followStates.get(id);
            if (follow != null && follow.enabled) follow.target = replacement;
            DwellState dwell = dwellStates.get(id);
            if (dwell != null && dwell.active) dwell.target = replacement;
            PriestState priest = priestStates.get(id);
            if (priest != null && priest.enabled) {
                handler.removeCallbacks(priest.poll);
                priest.generation++;
                priest.target = replacement;
                priest.autoClickPending = false;
                priest.followClickPending = false;
                priest.phase = "Waiting for page after renderer recovery";
                updatePriestUi(id);
            }
        }
        replacement.loadUrl(GAME_URL);
    }

    private int accountFor(WebView target) {
        Integer popupOwner = popupOwners.get(target);
        if (popupOwner != null) return popupOwner;
        for (Map.Entry<Integer, WebView> entry : accountViews.entrySet()) {
            if (entry.getValue() == target) return entry.getKey();
        }
        return account;
    }

    private void evaluate(WebView target, String script, java.util.function.Consumer<String> callback) {
        if (target == null) {
            callback.accept("No account WebView is selected");
            return;
        }
        if (!isGameOrigin(target.getUrl())) {
            String message = "Game automation paused outside Lumivara origin";
            setStatusFor(target, message);
            callback.accept(message);
            return;
        }
        target.evaluateJavascript(script, result -> {
            String value = decodeJavaScriptResult(result);
            runOnUiThread(() -> {
                if (target == web) status.setText(value);
                callback.accept(value);
            });
        });
    }

    private boolean isGameOrigin(String url) {
        if (url == null) return false;
        try {
            android.net.Uri uri = android.net.Uri.parse(url);
            String host = uri.getHost();
            return "https".equalsIgnoreCase(uri.getScheme())
                    && host != null
                    && ("lumivaraonline.com".equalsIgnoreCase(host)
                    || host.toLowerCase(java.util.Locale.ROOT).endsWith(".lumivaraonline.com"));
        } catch (Exception ignored) {
            return false;
        }
    }

    private String decodeJavaScriptResult(String result) {
        if (result == null || "null".equals(result)) return "No result from game page";
        try {
            Object decoded = new JSONTokener(result).nextValue();
            return String.valueOf(decoded);
        } catch (Exception ignored) {
            return result;
        }
    }

    private void runAction(String action) {
        if ("save".equals(action)) savePoint(web);
        else if ("return".equals(action)) requestReturn(web, account, null);
        else if ("dwell".equals(action)) askDwellDuration();
        else if ("follow".equals(action)) {
            if (priestStates.containsKey(account)) {
                status.setText("Priest mode manages Follow for this account");
            } else toggleFollow(account, web);
        }
        else if ("low".equals(action)) applyLowResource(web);
        else if ("canvas".equals(action)) toggleCanvas(web);
    }

    private void togglePriestMode(int id, WebView target) {
        PriestState active = priestStates.get(id);
        if (active != null && active.enabled) {
            cancelPriestMode(id, "Priest mode disabled");
            return;
        }
        if (priestCaptures.contains(id)) {
            priestCaptures.remove(id);
            priestRequestGenerations.put(id, priestRequestGenerations.getOrDefault(id, 0) + 1);
            updatePriestUi(id);
            setPriestPanelStatus(id, "Priest setup cancelled");
            return;
        }
        if (target == null || accountViews.get(id) != target || !isGameOrigin(target.getUrl())) {
            setPriestPanelStatus(id, "Waiting for the Lumivara game page");
            return;
        }

        FollowState genericFollow = followStates.remove(id);
        if (genericFollow != null) {
            genericFollow.enabled = false;
            handler.removeCallbacks(genericFollow.poll);
        }

        int requestGeneration = priestRequestGenerations.getOrDefault(id, 0) + 1;
        priestRequestGenerations.put(id, requestGeneration);
        priestCaptures.add(id);
        updatePriestUi(id);
        setPriestPanelStatus(id, "Reading current map");
        readPriestMap(target, map -> {
            if (!accountIds.contains(id)
                    || accountViews.get(id) != target
                    || priestRequestGenerations.getOrDefault(id, 0) != requestGeneration) return;
            priestCaptures.remove(id);
            updatePriestUi(id);
            if (map == null || map.mapKey.isEmpty() || map.mapName.isEmpty()) {
                setPriestPanelStatus(id, "Map unavailable · Priest mode was not enabled");
                return;
            }
            if (map.isTown) {
                setPriestPanelStatus(id, "Current map is a city · choose a farm map first");
                return;
            }

            android.content.SharedPreferences preferences =
                    getSharedPreferences(profileName(id), MODE_PRIVATE);
            int minutes = preferences.getInt("priest_city_dwell_minutes", 5);
            persistPriestFarmMap(id, map.mapKey, map.mapName);
            final PriestState[] holder = new PriestState[1];
            Runnable poll = () -> pollPriestMode(id, holder[0]);
            PriestState state = new PriestState(target, minutes, poll);
            state.farmMapKey = map.mapKey;
            state.farmMapName = map.mapName;
            state.phase = "Ensuring Auto";
            state.status = "Auto on/readback pending";
            holder[0] = state;
            priestStates.put(id, state);
            updatePriestUi(id);
            handler.post(state.poll);
        });
    }

    private void editPriestDwell(int id) {
        android.content.SharedPreferences preferences =
                getSharedPreferences(profileName(id), MODE_PRIVATE);
        EditText input = new EditText(this);
        input.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        input.setText(String.valueOf(preferences.getInt("priest_city_dwell_minutes", 5)));
        new android.app.AlertDialog.Builder(this)
                .setTitle("Priest city dwell (minutes)")
                .setMessage("Follow starts after this continuous dwell in a city. Leaving the city resets the timer.")
                .setView(input)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Save", (dialog, which) -> {
                    try {
                        int minutes = Math.max(1, Math.min(1_440,
                                Integer.parseInt(input.getText().toString())));
                        preferences.edit().putInt("priest_city_dwell_minutes", minutes).apply();
                        PriestState state = priestStates.get(id);
                        if (state != null && state.enabled) state.dwellMinutes = minutes;
                        updatePriestUi(id);
                    } catch (NumberFormatException error) {
                        setPriestPanelStatus(id, "Enter a dwell from 1 to 1440 minutes");
                    }
                })
                .show();
    }

    private void cancelPriestMode(int id, String reason) {
        int generation = priestRequestGenerations.getOrDefault(id, 0) + 1;
        priestRequestGenerations.put(id, generation);
        priestCaptures.remove(id);
        PriestState state = priestStates.remove(id);
        if (state != null) {
            state.enabled = false;
            state.generation++;
            handler.removeCallbacks(state.poll);
        }
        setPriestPanelStatus(id, reason);
    }

    private void persistPriestFarmMap(int id, String mapKey, String mapName) {
        getSharedPreferences(profileName(id), MODE_PRIVATE).edit()
                .putString("priest_farm_map_key", mapKey)
                .putString("priest_farm_map_name", mapName)
                .apply();
    }

    private void updatePriestUi(int id) {
        if (id != account || priestFarmMapView == null) return;
        android.content.SharedPreferences preferences =
                getSharedPreferences(profileName(id), MODE_PRIVATE);
        String mapName = preferences.getString("priest_farm_map_name", "");
        String mapKey = preferences.getString("priest_farm_map_key", "");
        priestFarmMapView.setText(mapName.isEmpty() ? "Farm map · not saved"
                : "Farm map · " + mapName + " (" + mapKey + ")");
        priestDwellButton.setText("City dwell · "
                + preferences.getInt("priest_city_dwell_minutes", 5) + " min");
        PriestState state = priestStates.get(id);
        boolean active = state != null && state.enabled;
        boolean capturing = priestCaptures.contains(id);
        priestToggleButton.setText("ปิดชั่วคราว");
        priestToggleButton.setEnabled(false);
        priestDwellButton.setEnabled(false);
        priestToggleButton.setBackgroundTintList(android.content.res.ColorStateList.valueOf(
                active ? 0xffa93636 : 0xff2468c4));
        priestModeStatusView.setText(active ? state.status : capturing
                ? "Reading the current map" : "Priest mode off · map is saved separately from Farm Point");
    }

    private void setPriestPanelStatus(int id, String message) {
        if (id != account || priestModeStatusView == null) return;
        priestModeStatusView.setText(message);
    }

    private interface PriestMapCallback {
        void onMap(PriestMap map);
    }

    private static final class PriestMap {
        final String mapKey;
        final String mapName;
        final boolean isTown;

        PriestMap(String mapKey, String mapName, boolean isTown) {
            this.mapKey = mapKey;
            this.mapName = mapName;
            this.isTown = isTown;
        }
    }

    private void readPriestMap(WebView target, PriestMapCallback callback) {
        if (!isGameOrigin(target.getUrl())) {
            callback.onMap(null);
            return;
        }
        String script = "(() => {"
                + "const map=document.querySelector('.minimap-name');"
                + "const saveMap=document.querySelector('.bs-map');"
                + "if(!map&&!saveMap)return null;"
                + "const mapName=map?.textContent?.trim()||saveMap?.textContent?.trim()||'-';"
                + "const mapTip=map?.getAttribute('data-tip')||saveMap?.getAttribute('data-area')||'-';"
                + "const mapKey=map?.getAttribute('data-area')||saveMap?.getAttribute('data-area')||mapTip;"
                + "const isTown=/เมือง|town|city|capital|village|colonnade/.test((mapName+' '+mapTip).toLocaleLowerCase());"
                + "return {mapName,mapTip,mapKey,isTown};})()";
        target.evaluateJavascript(script, result -> {
            PriestMap map = null;
            if (result != null && !"null".equals(result)) {
                try {
                    JSONObject value = new JSONObject(result);
                    String name = value.optString("mapName", "").trim();
                    String key = value.optString("mapKey", "").trim();
                    if (!name.isEmpty() && !"-".equals(name) && !key.isEmpty() && !"-".equals(key)) {
                        map = new PriestMap(key, name, value.optBoolean("isTown"));
                    }
                } catch (Exception ignored) {
                    // Treat malformed page output as an unreadable map.
                }
            }
            callback.onMap(map);
        });
    }

    private boolean isCurrentPriest(int id, PriestState state, int generation, WebView target) {
        return accountIds.contains(id)
                && priestStates.get(id) == state
                && state.enabled
                && state.generation == generation
                && state.target == target
                && accountViews.get(id) == target;
    }

    private void resumePriestAfterPageReady(int id, WebView target) {
        PriestState state = priestStates.get(id);
        if (state == null || !state.enabled || accountViews.get(id) != target) return;
        handler.removeCallbacks(state.poll);
        state.generation++;
        state.target = target;
        state.autoClickPending = false;
        state.followClickPending = false;
        state.followAfterAutoPending = true;
        state.followAfterAutoAt = 0;
        state.phase = "Reading map after page load";
        state.status = "Restoring Auto and Follow after page load";
        updatePriestUi(id);
        schedulePriestPoll(id, state, POLL_MS);
    }

    private void pollPriestMode(int id, PriestState state) {
        if (state == null || !state.enabled || isFinishing()) return;
        final int generation = state.generation;
        final WebView target = state.target;
        if (!isCurrentPriest(id, state, generation, target)) return;
        if (!isGameOrigin(target.getUrl())) {
            setPriestStatus(id, state, "Waiting for Lumivara game page");
            schedulePriestPoll(id, state, POLL_MS);
            return;
        }

        readPriestMap(target, map -> {
            if (!isCurrentPriest(id, state, generation, target)) return;
            if (map == null) {
                state.phase = "Map unavailable";
                setPriestStatus(id, state, "Map reading unavailable · retrying");
                schedulePriestPoll(id, state, POLL_MS);
                return;
            }

            state.currentMapKey = map.mapKey;
            state.currentMapName = map.mapName;
            state.currentIsTown = map.isTown;
            boolean atFarmMap = state.farmMapKey.equals(map.mapKey);
            if (atFarmMap || !map.isTown) {
                state.citySince = 0;
                state.cityFollowTriggered = false;
            }

            if (map.isTown && !atFarmMap) {
                if (state.citySince == 0) state.citySince = SystemClock.elapsedRealtime();
                long dwellMs = state.dwellMinutes * 60_000L;
                if (SystemClock.elapsedRealtime() - state.citySince >= dwellMs
                        && !state.cityFollowTriggered) {
                    state.cityFollowTriggered = true;
                    state.followAfterAutoPending = true;
                    state.followAfterAutoAt = 0;
                    state.phase = "City dwell elapsed · ensuring Auto";
                }
            }

            if (state.cityFollowTriggered) {
                long elapsed = SystemClock.elapsedRealtime() - state.citySince;
                long remaining = Math.max(0, state.dwellMinutes * 60_000L - elapsed);
                setPriestStatus(id, state, remaining > 0
                        ? "City dwell · " + formatDuration(remaining) + " remaining"
                        : "City dwell complete · maintaining Auto and Follow");
            } else if (atFarmMap) {
                setPriestStatus(id, state, "Saved farm map · city timer reset");
            } else if (map.isTown) {
                long elapsed = SystemClock.elapsedRealtime() - state.citySince;
                long remaining = Math.max(0, state.dwellMinutes * 60_000L - elapsed);
                setPriestStatus(id, state, "City dwell · " + formatDuration(remaining) + " remaining");
            } else {
                setPriestStatus(id, state, "Other map · waiting for city or saved farm map");
            }
            ensurePriestAuto(id, state, generation, target);
        });
    }

    private String formatDuration(long durationMs) {
        long seconds = Math.max(0, durationMs / 1_000L);
        return String.format(java.util.Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60);
    }

    private void ensurePriestAuto(int id, PriestState state, int generation, WebView target) {
        if (!isCurrentPriest(id, state, generation, target) || state.autoClickPending) return;
        state.phase = "Reading Auto state";
        String read = "(() => {const button=document.getElementById('auto-play');"
                + "return button?.getAttribute('aria-pressed')||'unavailable';})()";
        evaluate(target, read, result -> {
            if (!isCurrentPriest(id, state, generation, target)) return;
            if ("true".equals(result)) {
                state.autoStatus = "on";
                afterPriestAutoConfirmed(id, state, generation, target);
            } else if ("false".equals(result)) {
                state.phase = "Turning Auto on";
                state.autoClickPending = true;
                setPriestStatus(id, state, "Auto off · requesting Auto on");
                String click = "(() => {const button=document.getElementById('auto-play');"
                        + "if(!button)return 'unavailable';"
                        + "if(button.getAttribute('aria-pressed')==='true')return 'already-on';"
                        + "const options={bubbles:true,cancelable:true,view:window};"
                        + "if(typeof PointerEvent==='function')button.dispatchEvent(new PointerEvent('pointerdown',options));"
                        + "button.dispatchEvent(new MouseEvent('mousedown',options));"
                        + "if(typeof PointerEvent==='function')button.dispatchEvent(new PointerEvent('pointerup',options));"
                        + "button.dispatchEvent(new MouseEvent('mouseup',options));"
                        + "button.dispatchEvent(new MouseEvent('click',options));return 'click-requested';})()";
                evaluate(target, click, clicked -> {
                    if (!isCurrentPriest(id, state, generation, target)) return;
                    if ("click-requested".equals(clicked) || "already-on".equals(clicked)) {
                        verifyPriestAuto(id, state, generation, target,
                                SystemClock.elapsedRealtime() + 10_000L);
                    } else {
                        state.autoClickPending = false;
                        state.autoStatus = "unavailable";
                        setPriestStatus(id, state, "Auto control unavailable · retrying");
                        schedulePriestPoll(id, state, POLL_MS);
                    }
                });
            } else {
                state.autoStatus = "unavailable";
                setPriestStatus(id, state, "Auto state unavailable · retrying");
                schedulePriestPoll(id, state, POLL_MS);
            }
        });
    }

    private void verifyPriestAuto(int id, PriestState state, int generation,
                                  WebView target, long deadline) {
        if (!isCurrentPriest(id, state, generation, target)) return;
        target.evaluateJavascript("document.getElementById('auto-play')?.getAttribute('aria-pressed')||'unavailable'",
                result -> {
                    if (!isCurrentPriest(id, state, generation, target)) return;
                    if ("\"true\"".equals(result)) {
                        state.autoClickPending = false;
                        state.autoStatus = "on";
                        state.followAfterAutoPending = true;
                        state.followAfterAutoAt = SystemClock.elapsedRealtime() + POLL_MS;
                        afterPriestAutoConfirmed(id, state, generation, target);
                    } else if (SystemClock.elapsedRealtime() < deadline) {
                        handler.postDelayed(() -> verifyPriestAuto(id, state, generation, target, deadline), 250L);
                    } else {
                        state.autoClickPending = false;
                        state.autoStatus = "readback-timeout";
                        setPriestStatus(id, state, "Auto readback timed out · retrying");
                        schedulePriestPoll(id, state, POLL_MS);
                    }
                });
    }

    private void afterPriestAutoConfirmed(int id, PriestState state, int generation, WebView target) {
        if (!isCurrentPriest(id, state, generation, target)) return;
        if (!state.followAfterAutoPending) {
            ensurePriestFollow(id, state, generation, target);
            return;
        }
        if (state.followAfterAutoAt == 0) {
            state.followAfterAutoAt = SystemClock.elapsedRealtime() + POLL_MS;
        }
        long remaining = state.followAfterAutoAt - SystemClock.elapsedRealtime();
        if (remaining > 0) {
            state.phase = "Waiting 3 seconds before Follow";
            setPriestStatus(id, state, "Auto on · Follow pending 3s");
            schedulePriestPoll(id, state, remaining);
            return;
        }
        state.followAfterAutoPending = false;
        state.followAfterAutoAt = 0;
        ensurePriestFollow(id, state, generation, target);
    }

    private void ensurePriestFollow(int id, PriestState state, int generation, WebView target) {
        if (!isCurrentPriest(id, state, generation, target) || state.followClickPending) return;
        String read = "(() => {const member=[...document.querySelectorAll('#party-panel li.party-member')]"
                + ".find(row=>!row.classList.contains('self'));"
                + "if(!member)return 'party-unavailable';"
                + "const button=member.querySelector('button.party-follow[data-follow]');"
                + "if(!button)return 'follow-control-unavailable';"
                + "return button.getAttribute('aria-pressed')==='true'?'true':'false';})()";
        evaluate(target, read, result -> {
            if (!isCurrentPriest(id, state, generation, target)) return;
            if ("true".equals(result)) {
                state.followStatus = "active";
                state.phase = "Follow active";
                setPriestStatus(id, state, "Auto on · Follow active");
                schedulePriestPoll(id, state, POLL_MS);
            } else if ("false".equals(result)) {
                state.followClickPending = true;
                state.phase = "Requesting Follow";
                String click = "(() => {const member=[...document.querySelectorAll('#party-panel li.party-member')]"
                        + ".find(row=>!row.classList.contains('self'));"
                        + "const button=member?.querySelector('button.party-follow[data-follow]');"
                        + "if(!button)return 'party-unavailable';"
                        + "if(button.getAttribute('aria-pressed')==='true')return 'already-active';"
                        + "button.click();return 'click-requested';})()";
                evaluate(target, click, clicked -> {
                    if (!isCurrentPriest(id, state, generation, target)) return;
                    if ("click-requested".equals(clicked) || "already-active".equals(clicked)) {
                        verifyPriestFollow(id, state, generation, target,
                                SystemClock.elapsedRealtime() + 10_000L);
                    } else {
                        state.followClickPending = false;
                        state.followStatus = clicked;
                        state.phase = "Party unavailable";
                        setPriestStatus(id, state, "Party unavailable · Follow will retry");
                        schedulePriestPoll(id, state, POLL_MS);
                    }
                });
            } else {
                state.followStatus = result;
                state.phase = "Party unavailable";
                setPriestStatus(id, state, "Party unavailable · Follow will retry");
                schedulePriestPoll(id, state, POLL_MS);
            }
        });
    }

    private void verifyPriestFollow(int id, PriestState state, int generation,
                                    WebView target, long deadline) {
        if (!isCurrentPriest(id, state, generation, target)) return;
        String script = "(() => {const member=[...document.querySelectorAll('#party-panel li.party-member')]"
                + ".find(row=>!row.classList.contains('self'));"
                + "return member?.querySelector('button.party-follow[data-follow]')"
                + "?.getAttribute('aria-pressed')||'unavailable';})()";
        target.evaluateJavascript(script, result -> {
            if (!isCurrentPriest(id, state, generation, target)) return;
            if ("\"true\"".equals(result)) {
                state.followClickPending = false;
                state.followStatus = "active";
                state.phase = "Follow active";
                setPriestStatus(id, state, "Auto on · Follow active");
                schedulePriestPoll(id, state, POLL_MS);
            } else if (SystemClock.elapsedRealtime() < deadline) {
                handler.postDelayed(() -> verifyPriestFollow(id, state, generation, target, deadline), 250L);
            } else {
                state.followClickPending = false;
                state.followStatus = "readback-timeout";
                state.phase = "Follow readback pending";
                setPriestStatus(id, state, "Follow readback timed out · retrying");
                schedulePriestPoll(id, state, POLL_MS);
            }
        });
    }

    private void setPriestStatus(int id, PriestState state, String operation) {
        String place;
        if (state.currentMapName.isEmpty()) {
            place = "Map reading";
        } else if (state.currentIsTown && state.citySince > 0 && !state.cityFollowTriggered) {
            long remaining = Math.max(0, state.dwellMinutes * 60_000L
                    - (SystemClock.elapsedRealtime() - state.citySince));
            place = "City timer " + formatDuration(remaining);
        } else if (state.farmMapKey.equals(state.currentMapKey)) {
            place = "Farm map";
        } else {
            place = state.currentMapName;
        }
        state.status = place + " · " + operation;
        updatePriestUi(id);
    }

    private void schedulePriestPoll(int id, PriestState state, long delayMs) {
        if (state == null || !state.enabled || priestStates.get(id) != state) return;
        handler.removeCallbacks(state.poll);
        handler.postDelayed(state.poll, Math.max(0, delayMs));
    }

    private void savePoint(WebView target) {
        String script = "(() => {"
                + "const map=document.querySelector('.minimap-name');"
                + "const saveMap=document.querySelector('.bs-map');"
                + "if(!map&&!saveMap)return 'Farm point unavailable: map is not readable';"
                + "const mapName=map?.textContent?.trim()||saveMap?.textContent?.trim()||'-';"
                + "const mapTip=map?.getAttribute('data-tip')||saveMap?.getAttribute('data-area')||'-';"
                + "const rawKey=map?.getAttribute('data-area')||saveMap?.getAttribute('data-area')||mapTip;"
                + "const mapKey=rawKey&&rawKey!=='-'?rawKey:mapName;"
                + "const text=document.querySelector('.minimap-coords')?.textContent?.trim()||'';"
                + "const match=text.match(/^\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*$/);"
                + "if(!match)return 'Farm point unavailable: coordinates are not readable';"
                + "const x=Number(match[1]),y=Number(match[2]);"
                + "if(![x,y].every(n=>Number.isFinite(n)&&n>=0&&n<=100))return 'Farm point coordinates are invalid';"
                + "localStorage.setItem('lumivara.android.point',JSON.stringify({mapName,mapTip,mapKey,x,y}));"
                + "return 'Farm point saved: '+mapName+' ('+mapKey+') · '+x+','+y;"
                + "})()";
        evaluate(target, script, ignored -> { });
    }

    private void askDwellDuration() {
        int id = account;
        WebView target = web;
        android.content.SharedPreferences preferences =
                getSharedPreferences(profileName(id), MODE_PRIVATE);
        EditText input = new EditText(this);
        input.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        input.setText(String.valueOf(preferences.getInt("dwell_minutes", 5)));

        new android.app.AlertDialog.Builder(this)
                .setTitle("Dwell in town (minutes)")
                .setMessage("Wait until this account is in town. Leaving town resets the dwell timer.")
                .setView(input)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Start", (dialog, which) -> {
                    try {
                        int minutes = Math.max(1, Math.min(1_440,
                                Integer.parseInt(input.getText().toString())));
                        preferences.edit().putInt("dwell_minutes", minutes).apply();
                        startTownDwell(id, target, minutes);
                    } catch (NumberFormatException error) {
                        if (target == web) status.setText("Enter a dwell time from 1 to 1440 minutes");
                    }
                })
                .show();
    }

    private void startTownDwell(int id, WebView target, int minutes) {
        DwellState previous = dwellStates.remove(id);
        if (previous != null) handler.removeCallbacks(previous.poll);

        final DwellState[] holder = new DwellState[1];
        Runnable poll = () -> pollTownDwell(id, holder[0]);
        DwellState state = new DwellState(target, minutes * 60_000L, poll);
        holder[0] = state;
        dwellStates.put(id, state);
        if (target == web) status.setText("Account " + id + " · waiting to enter town");
        handler.post(state.poll);
    }

    private void pollTownDwell(int id, DwellState state) {
        if (state == null || !state.active || isFinishing()) return;
        String townCheck = "(() => {"
                + "const map=document.querySelector('.minimap-name');"
                + "const saveMap=document.querySelector('.bs-map');"
                + "if(!map&&!saveMap)return null;"
                + "const text=[map?.textContent,map?.getAttribute('data-tip'),saveMap?.textContent,"
                + "saveMap?.getAttribute('data-area')].filter(Boolean).join(' ').toLocaleLowerCase();"
                + "return /เมือง|town|city|capital|village|colonnade/.test(text);"
                + "})()";

        state.target.evaluateJavascript(townCheck, result -> {
            if (!state.active) return;
            if (result == null || "null".equals(result)) {
                handler.postDelayed(state.poll, POLL_MS);
                return;
            }

            boolean isTown = "true".equals(result);
            if (!isTown) {
                if (state.inTown) {
                    state.inTown = false;
                    state.deadline = 0;
                    setStatusFor(state.target, "Town dwell reset · waiting to enter town");
                }
                handler.postDelayed(state.poll, POLL_MS);
                return;
            }

            if (!state.inTown && !state.returning) {
                state.inTown = true;
                state.deadline = SystemClock.elapsedRealtime() + state.durationMs;
                setStatusFor(state.target, "Town confirmed · dwell timer started");
            }

            if (state.returning) return;
            long remaining = state.deadline - SystemClock.elapsedRealtime();
            if (remaining <= 0) {
                state.returning = true;
                requestReturn(state.target, id, state);
            } else {
                long minutes = (remaining + 59_999L) / 60_000L;
                setStatusFor(state.target, "Town dwell · return in " + minutes + " min");
                handler.postDelayed(state.poll, POLL_MS);
            }
        });
    }

    private void requestReturn(WebView target, int id, DwellState dwell) {
        String script = "(() => {"
                + "const point=JSON.parse(localStorage.getItem('lumivara.android.point')||'null');"
                + "if(!point)return 'No saved farm point';"
                + "const game=window[Symbol.for('lumivara.controller.visualLabGame')]?.();"
                + "const scene=game?.scene?.getScenes?.(true)?.find(row=>row.player);"
                + "const navigation=window[Symbol.for('lumivara.controller.navigation')];"
                + "if(!scene)return 'Game scene unavailable';"
                + "if(String(scene.area||'')===point.mapKey){"
                + "if(typeof navigation?.run!=='function')return 'Scene navigation unavailable';"
                + "navigation.run('move',{x:point.x/100,y:point.y/100,resumeAuto:false});"
                + "return 'Move requested · checking arrival';}"
                + "const trip=scene.townTrip;"
                + "if(typeof trip?.comeBack!=='function'||typeof scene.tripHost!=='function'||!Number.isFinite(scene.time?.now))"
                + "return 'Town trip unavailable';"
                + "trip.comeBack(scene.tripHost(),{area:point.mapKey,x:point.x,y:point.y},scene.time.now,'farm');"
                + "return 'Town trip requested · checking arrival';"
                + "})()";

        evaluate(target, script, result -> {
            if (!result.endsWith("checking arrival")) {
                if (dwell != null && dwell.active) {
                    dwell.returning = false;
                    dwell.inTown = false;
                    handler.postDelayed(dwell.poll, POLL_MS);
                }
                return;
            }
            pollReturnArrival(id, dwell, 0, SystemClock.elapsedRealtime() + ARRIVAL_TIMEOUT_MS);
        });
    }

    private void pollReturnArrival(int id, DwellState dwell, int attempt, long deadline) {
        WebView target = accountViews.get(id);
        if (target == null || isFinishing()) return;
        if (SystemClock.elapsedRealtime() >= deadline) {
            setStatusFor(target, "Return was requested · saved point arrival not observed");
            if (dwell != null) {
                dwell.returning = false;
                dwell.inTown = false;
                handler.post(dwell.poll);
            }
            return;
        }

        String readback = "(() => {"
                + "const point=JSON.parse(localStorage.getItem('lumivara.android.point')||'null');"
                + "const map=document.querySelector('.minimap-name');"
                + "const saveMap=document.querySelector('.bs-map');"
                + "const mapTip=map?.getAttribute('data-tip')||saveMap?.getAttribute('data-area')||'-';"
                + "const rawKey=map?.getAttribute('data-area')||saveMap?.getAttribute('data-area')||mapTip;"
                + "const mapName=map?.textContent?.trim()||saveMap?.textContent?.trim()||'-';"
                + "const mapKey=rawKey&&rawKey!=='-'?rawKey:mapName;"
                + "const text=document.querySelector('.minimap-coords')?.textContent?.trim()||'';"
                + "const match=text.match(/^\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*$/);"
                + "if(!point||!match)return false;"
                + "const x=Number(match[1]),y=Number(match[2]);"
                + "return mapKey===point.mapKey&&Math.abs(x-point.x)<=3&&Math.abs(y-point.y)<=3;"
                + "})()";
        target.evaluateJavascript(readback, result -> {
            if ("true".equals(result)) {
                setStatusFor(target, "Saved farm point arrival observed");
                if (dwell != null) {
                    dwell.returning = false;
                    dwell.inTown = false;
                    handler.postDelayed(dwell.poll, POLL_MS);
                }
            } else {
                handler.postDelayed(() -> pollReturnArrival(id, dwell, attempt + 1, deadline), POLL_MS);
            }
        });
    }

    private void toggleFollow(int id, WebView target) {
        FollowState active = followStates.get(id);
        if (active != null && active.enabled) {
            active.enabled = false;
            handler.removeCallbacks(active.poll);
            followStates.remove(id);
            String stop = "(() => {"
                    + "const member=[...document.querySelectorAll('#party-panel li.party-member')]"
                    + ".find(row=>!row.classList.contains('self'));"
                    + "const button=member?.querySelector('button.party-follow[data-follow]');"
                    + "if(!button)return 'party-follow-control-unavailable';"
                    + "if(button.getAttribute('aria-pressed')==='true'){button.click();return 'follow-stop-click-requested';}"
                    + "return 'first-party-follow-already-stopped';})()";
            evaluate(target, stop, ignored -> { });
            return;
        }

        final FollowState[] holder = new FollowState[1];
        Runnable poll = () -> pollFollow(id, holder[0]);
        FollowState state = new FollowState(target, poll);
        holder[0] = state;
        followStates.put(id, state);
        handler.post(state.poll);
    }

    private void pollFollow(int id, FollowState state) {
        if (state == null || !state.enabled || isFinishing()) return;
        String script = "(() => {"
                + "const member=[...document.querySelectorAll('#party-panel li.party-member')]"
                + ".find(row=>!row.classList.contains('self'));"
                + "if(!member)return 'first-party-unavailable';"
                + "const button=member.querySelector('button.party-follow[data-follow]');"
                + "if(!button)return 'party-follow-control-unavailable';"
                + "if(button.getAttribute('aria-pressed')!=='true'){button.click();return 'first-party-follow-click-requested';}"
                + "return 'first-party-follow-control-active';})()";
        evaluate(state.target, script, result -> {
            if (state.enabled) {
                setStatusFor(state.target, result);
                handler.postDelayed(state.poll, POLL_MS);
            }
        });
    }

    private void applyLowResource(WebView target) {
        String script = "(() => {"
                + "if(!document.querySelector('[data-settings-section=graphics]')"
                + "||!document.getElementById('visual-quality')||!document.getElementById('fps-limit'))"
                + "return 'Open game Settings → Graphics first';"
                + "let changed=0;"
                + "for(const id of ['music-enabled','audio-mix','sound-enabled','show-megaphone','day-night',"
                + "'screen-shake','always-names','show-joystick','show-profile-card','show-target-frame',"
                + "'show-farm-meter','show-mob-marks','show-loot-notices','show-pk-feed','show-exp-gain','show-card-cheer']){"
                + "const element=document.getElementById(id);"
                + "if(element?.type==='checkbox'&&element.checked){element.checked=false;"
                + "element.dispatchEvent(new Event('input',{bubbles:true}));"
                + "element.dispatchEvent(new Event('change',{bubbles:true}));changed++;}}"
                + "for(const [id,value] of [['music-volume','0'],['sound-volume','0'],['chat-peek-lines','0'],"
                + "['whisper-popup','0'],['visual-quality','low'],['fps-limit','30'],['effect-level','off'],"
                + "['player-display','hidden'],['other-frames','hidden'],['damage-numbers','off']]){"
                + "const element=document.getElementById(id);if(element){element.value=value;"
                + "element.dispatchEvent(new Event('input',{bubbles:true}));"
                + "element.dispatchEvent(new Event('change',{bubbles:true}));changed++;}}"
                + "return 'Applied '+changed+' low-resource settings';})()";
        evaluate(target, script, ignored -> { });
    }

    private void toggleCanvas(WebView target) {
        if (target == null || !isGameOrigin(target.getUrl())) return;
        target.evaluateJavascript("Boolean(window.__lumivaraCanvasDisabled)", result ->
                setCanvasReduction(target, !"true".equals(result), outcome ->
                        setStatusFor(target, "Canvas: " + outcome)));
    }

    private void setStatusFor(WebView target, String message) {
        if (target == web) status.setText(message);
    }

    @Override
    public void onBackPressed() {
        for (WebView popup : new ArrayList<>(popupViews)) {
            if (Integer.valueOf(account).equals(popupOwners.get(popup))) {
                closeAuthPopup(popup);
                return;
            }
        }
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        updateRequestGeneration++;
        if (!isChangingConfigurations()) stopService(new Intent(this, GameSessionService.class));
        handler.removeCallbacksAndMessages(null);
        for (WebView view : accountViews.values()) {
            view.stopLoading();
            view.destroy();
        }
        for (WebView view : popupViews) {
            view.stopLoading();
            view.destroy();
        }
        accountViews.clear();
        popupViews.clear();
        popupOwners.clear();
        googleAuthViews.clear();
        completedGoogleAuthViews.clear();
        super.onDestroy();
    }
}
