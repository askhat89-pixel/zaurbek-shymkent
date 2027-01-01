package kz.zaurbek.seller;

import android.Manifest;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.pm.PackageManager;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    private WebView printWebView;
    private long lastBackPressMs = 0L;
    private static final long DOUBLE_BACK_WINDOW_MS = 2500L;

    private static final Set<String> EXTERNAL_HOSTS = new HashSet<>(Arrays.asList(
            "pay.kaspi.kz", "kaspi.kz", "www.kaspi.kz",
            "epay.homebank.kz", "epay-api.homebank.kz",
            "epayment.kz", "test-epay.epayment.kz",
            "api.freedompay.money", "freedompay.kz", "paybox.kz",
            "wa.me", "api.whatsapp.com", "t.me", "2gis.kz"
    ));

    private static final Set<String> EXTERNAL_SCHEMES = new HashSet<>(Arrays.asList(
            "kaspi", "halyk", "homebank", "freedom", "whatsapp", "tg", "tel", "mailto", "intent"
    ));

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Request Android 13+ notification permission so new-order alerts appear reliably
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        1013
                );
            }
        }
        // Keep WebView safely inside system status bar, 3-button / gesture navigation bar, and keyboard
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        boolean isDark = (getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int barColor = Color.parseColor(isDark ? "#111827" : "#FFFFFF");
        getWindow().setStatusBarColor(barColor);
        getWindow().setNavigationBarColor(barColor);
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }

        View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(barColor);
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            // Expose native Android A4 Print / Save as PDF bridge to JS
            getBridge().getWebView().addJavascriptInterface(new AndroidPrintBridge(), "AndroidPrint");
            getBridge().getWebView().addJavascriptInterface(new AndroidBiometricBridge(), "ZaurbekBiometric");

            // Route external bank/WhatsApp/tel links to native phone apps
            getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri uri = request != null ? request.getUrl() : null;
                    if (uri != null && tryOpenExternalApp(uri)) {
                        return true;
                    }
                    return super.shouldOverrideUrlLoading(view, request);
                }

                @Override
                @SuppressWarnings("deprecation")
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    if (url != null && tryOpenExternalApp(Uri.parse(url))) {
                        return true;
                    }
                    return super.shouldOverrideUrlLoading(view, url);
                }
            });
        }

        // Double-back + confirmation dialog so users never exit accidentally
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = (getBridge() != null) ? getBridge().getWebView() : null;
                if (wv != null) {
                    wv.evaluateJavascript(
                            "(function(){return window.__zbCloseTopModal ? !!window.__zbCloseTopModal() : false;})()",
                            res -> {
                                if ("true".equals(res)) {
                                    lastBackPressMs = 0L;
                                    return;
                                }
                                handleRootBackPress();
                            }
                    );
                } else {
                    handleRootBackPress();
                }
            }
        });
    }

    private void handleRootBackPress() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressMs <= DOUBLE_BACK_WINDOW_MS) {
            lastBackPressMs = 0L;
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Қосымшадан шығу")
                    .setMessage("Қосымшадан шыққыңыз келе ме?")
                    .setPositiveButton("Иә, шығу", (d, w) -> finish())
                    .setNegativeButton("Жоқ", (d, w) -> d.dismiss())
                    .setCancelable(true)
                    .show();
        } else {
            lastBackPressMs = now;
            Toast.makeText(
                    MainActivity.this,
                    "Шығу үшін «Артқа» батырмасын тағы бір рет басыңыз",
                    Toast.LENGTH_SHORT
            ).show();
        }
    }

    private boolean tryOpenExternalApp(Uri uri) {
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
        boolean isExternalScheme = EXTERNAL_SCHEMES.contains(scheme);
        boolean isExternalHost = EXTERNAL_HOSTS.contains(host)
                || host.endsWith(".kaspi.kz")
                || host.endsWith(".epayment.kz")
                || host.endsWith(".homebank.kz")
                || host.endsWith(".freedompay.kz");
        if (!isExternalScheme && !isExternalHost) {
            return false;
        }
        try {
            Intent intent;
            if ("intent".equals(scheme)) {
                intent = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
            } else {
                intent = new Intent(Intent.ACTION_VIEW, uri);
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            return true;
        } catch (Exception e) {
            if ("intent".equals(scheme)) {
                try {
                    Intent parsed = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
                    String fallback = parsed.getStringExtra("browser_fallback_url");
                    if (fallback != null && !fallback.isEmpty()) {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(fallback)));
                        return true;
                    }
                } catch (Exception ignored) {}
            }
            Toast.makeText(this, "Тиісті қосымша телефоныңызда табылмады", Toast.LENGTH_SHORT).show();
            return e instanceof ActivityNotFoundException;
        }
    }


    private void deliverBiometricResult(final boolean ok, final String errMsg) {
        runOnUiThread(() -> {
            WebView wv = (getBridge() != null) ? getBridge().getWebView() : null;
            if (wv == null) return;
            String safeErr = JSONObject.quote(errMsg != null ? errMsg : "");
            wv.evaluateJavascript(
                    "if(window.__zbBiometricResult){window.__zbBiometricResult(" + (ok ? "true" : "false") + "," + safeErr + ");}",
                    null
            );
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == 9421) {
            deliverBiometricResult(resultCode == RESULT_OK, resultCode == RESULT_OK ? "" : "canceled");
        }
    }

    public class AndroidBiometricBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    BiometricManager bm = getSystemService(BiometricManager.class);
                    if (bm != null) {
                        int res = bm.canAuthenticate(
                                BiometricManager.Authenticators.BIOMETRIC_STRONG
                                        | BiometricManager.Authenticators.BIOMETRIC_WEAK
                                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                        );
                        if (res == BiometricManager.BIOMETRIC_SUCCESS) return true;
                    }
                }
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                return km != null && km.isKeyguardSecure();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void authenticate(final String title, final String subtitle) {
            runOnUiThread(() -> {
                String safeTitle = (title != null && !title.trim().isEmpty()) ? title : "Заурбек — Кіруді растау";
                String safeSub = (subtitle != null && !subtitle.trim().isEmpty()) ? subtitle : "Face ID, саусақ ізі немесе экран құлпы";
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        BiometricPrompt.Builder b = new BiometricPrompt.Builder(MainActivity.this)
                                .setTitle(safeTitle)
                                .setSubtitle(safeSub);
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            b.setAllowedAuthenticators(
                                    BiometricManager.Authenticators.BIOMETRIC_STRONG
                                            | BiometricManager.Authenticators.BIOMETRIC_WEAK
                                            | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                            );
                        } else {
                            b.setDeviceCredentialAllowed(true);
                        }
                        BiometricPrompt prompt = b.build();
                        prompt.authenticate(
                                new CancellationSignal(),
                                ContextCompat.getMainExecutor(MainActivity.this),
                                new BiometricPrompt.AuthenticationCallback() {
                                    @Override
                                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                                        deliverBiometricResult(true, "");
                                    }
                                    @Override
                                    public void onAuthenticationError(int errorCode, CharSequence errString) {
                                        deliverBiometricResult(false, errString != null ? errString.toString() : "error");
                                    }
                                    @Override
                                    public void onAuthenticationFailed() {
                                        // Wait for retry or final error
                                    }
                                }
                        );
                        return;
                    }
                    KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                    if (km != null && km.isKeyguardSecure()) {
                        Intent intent = km.createConfirmDeviceCredentialIntent(safeTitle, safeSub);
                        if (intent != null) {
                            startActivityForResult(intent, 9421);
                            return;
                        }
                    }
                    deliverBiometricResult(false, "unavailable");
                } catch (Exception e) {
                    deliverBiometricResult(false, e.getMessage() != null ? e.getMessage() : "error");
                }
            });
        }
    }

    public class AndroidPrintBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public void printHtml(final String html, final String jobName) {
            runOnUiThread(() -> {
                WebView webView = new WebView(MainActivity.this);
                webView.getSettings().setJavaScriptEnabled(false);
                webView.getSettings().setLoadWithOverviewMode(true);
                webView.getSettings().setUseWideViewPort(true);
                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager printManager =
                                (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        if (printManager != null) {
                            String safeName = (jobName != null && !jobName.trim().isEmpty())
                                    ? jobName : "Zaurbek_Invoice";
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(safeName);
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                    .build();
                            printManager.print(safeName, adapter, attrs);
                        }
                        printWebView = null;
                    }
                });
                webView.loadDataWithBaseURL("https://zaurbek.kz/", html, "text/html", "UTF-8", null);
                printWebView = webView;
            });
        }
    }
}
