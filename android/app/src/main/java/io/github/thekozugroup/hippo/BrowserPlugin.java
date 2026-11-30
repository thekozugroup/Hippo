package io.github.thekozugroup.hippo;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * open({ url, siteHost }): opens one of the site's pages in the phone's browser, never in an app.
 *
 * The owner's passkey steps run in the browser (WebAuthn does not run in this WebView for the site's
 * host). A plain VIEW intent for the site could come straight back to Hippo when the site's links
 * are verified for the app (Digital Asset Links), so the intent carries a selector for the default
 * browser (CATEGORY_APP_BROWSER); Android then hands it only to a browser. Without a browser that
 * answers the selector, a plain VIEW intent with BROWSABLE is the fallback.
 */
@CapacitorPlugin(name = "Browser")
public class BrowserPlugin extends Plugin {

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        String siteHost = call.getString("siteHost");
        if (!BrowserLink.isAllowed(url, siteHost)) {
            call.reject("blocked", "blocked");
            return;
        }
        Uri uri = Uri.parse(url);
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        intent.setSelector(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getActivity().startActivity(intent);
            call.resolve();
            return;
        } catch (ActivityNotFoundException ignored) {
            // No app answers the browser selector: fall back to any browser.
        }
        Intent plain = new Intent(Intent.ACTION_VIEW, uri);
        plain.addCategory(Intent.CATEGORY_BROWSABLE);
        plain.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getActivity().startActivity(plain);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("no-browser", "no-browser");
        }
    }
}
