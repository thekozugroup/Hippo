package io.github.thekozugroup.hippo;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Collection;
import java.util.Locale;

/**
 * Which addresses the app may open in the phone's browser (BrowserPlugin): https only, no user name
 * or password, default port, and only on a Hippo site the app knows: the host it was built for, or
 * a host the native side itself has checked is a Hippo site (its hippo.json). The page asking cannot
 * add a host by naming it. Plain Java, no Android types, so it is unit tested on the JVM. Nothing
 * here logs an address: the add-a-passkey hop carries a device link.
 */
final class BrowserLink {

    static final int MAX_CHARS = 8192;

    private static final java.util.regex.Pattern APP_HIPPO = java.util.regex.Pattern.compile("[{,]\\s*\"app\"\\s*:\\s*\"Hippo\"\\s*[,}]");

    private BrowserLink() {}

    /** The host of an https address with no credentials and the default port, lower case; null otherwise. */
    static String hostOf(String address) {
        if (address == null || address.length() > MAX_CHARS) return null;
        URI u;
        try {
            u = new URI(address);
        } catch (URISyntaxException e) {
            return null;
        }
        if (!"https".equalsIgnoreCase(u.getScheme())) return null;
        if (u.getRawUserInfo() != null) return null;
        if (u.getPort() != -1 && u.getPort() != 443) return null;
        String host = u.getHost();
        return host == null || host.isEmpty() ? null : host.toLowerCase(Locale.ROOT);
    }

    /** True when {@code address} is an https page on one of {@code hosts}. */
    static boolean isAllowed(String address, Collection<String> hosts) {
        String host = hostOf(address);
        if (host == null || hosts == null) return false;
        for (String h : hosts) {
            if (h != null && !h.isEmpty() && host.equals(h.toLowerCase(Locale.ROOT))) return true;
        }
        return false;
    }

    /** The site's hippo.json next to a page of it: the address without query or fragment, in its folder. */
    static String siteInfoUrl(String address) {
        if (hostOf(address) == null) return null;
        URI u = URI.create(address);
        String path = u.getRawPath() == null || u.getRawPath().isEmpty() ? "/" : u.getRawPath();
        int slash = path.lastIndexOf('/');
        return "https://" + u.getRawAuthority() + path.substring(0, slash + 1) + "hippo.json";
    }

    /** True when a hippo.json body says it is a Hippo site ({"app": "Hippo", ...}). */
    static boolean isHippoSiteInfo(String json) {
        if (json == null || json.length() > 16 * 1024) return false;
        String t = json.trim();
        // A JSON object with "app": "Hippo" (plain Java, so the JVM tests run it as the app does).
        return t.startsWith("{") && t.endsWith("}") && APP_HIPPO.matcher(t).find();
    }
}
