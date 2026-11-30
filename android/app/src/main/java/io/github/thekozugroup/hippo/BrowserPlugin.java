package io.github.thekozugroup.hippo;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * open({ url }): opens one of the Hippo site's pages in the phone's browser, never in an app.
 *
 * The owner's passkey steps run in the browser (WebAuthn does not run in this WebView for the site's
 * host). Which host is allowed is decided here, not by the page: the host the app was built for
 * (R.string.hippo_site_host, from HIPPO_SITE_URL), or a host the person chose in the app that this
 * plugin has itself checked is a Hippo site (it fetches the site's hippo.json with the hardened
 * PageFetcher) and then remembers. A plain VIEW intent for the site could come straight back to
 * Hippo when the site's links are verified for the app, so the intent carries a selector for the
 * default browser (CATEGORY_APP_BROWSER); without one, a plain VIEW intent with BROWSABLE.
 */
@CapacitorPlugin(name = "Browser")
public class BrowserPlugin extends Plugin {

    private static final String PREFS = "hippo_browser";
    private static final String CHECKED = "checked_hosts";
    private final ExecutorService pool = Executors.newSingleThreadExecutor();

    private Set<String> knownHosts() {
        Set<String> hosts = new HashSet<>();
        hosts.add(getContext().getString(R.string.hippo_site_host));
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        hosts.addAll(p.getStringSet(CHECKED, new HashSet<>()));
        return hosts;
    }

    private void remember(String host) {
        SharedPreferences p = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        Set<String> hosts = new HashSet<>(p.getStringSet(CHECKED, new HashSet<>()));
        hosts.add(host);
        p.edit().putStringSet(CHECKED, hosts).apply();
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        if (BrowserLink.hostOf(url) == null) {
            call.reject("blocked", "blocked");
            return;
        }
        if (BrowserLink.isAllowed(url, knownHosts())) {
            launch(call, url);
            return;
        }
        // Another host: only once it answers as a Hippo site.
        String info = BrowserLink.siteInfoUrl(url);
        pool.execute(() -> {
            boolean ok = false;
            try {
                PageFetcher.Page page = PageFetcher.fetch(info, 8000, 16 * 1024, null, null, PageFetcher.SYSTEM_RESOLVER, true);
                ok = page.status >= 200 && page.status < 300 && BrowserLink.isHippoSiteInfo(page.body);
            } catch (PageFetcher.Failure ignored) {
                ok = false;
            }
            if (!ok) {
                call.reject("blocked", "blocked");
                return;
            }
            remember(BrowserLink.hostOf(url));
            getActivity().runOnUiThread(() -> launch(call, url));
        });
    }

    private void launch(PluginCall call, String url) {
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
