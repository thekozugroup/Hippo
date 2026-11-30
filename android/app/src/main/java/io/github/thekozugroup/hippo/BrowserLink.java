package io.github.thekozugroup.hippo;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * Which addresses the app may open in the phone's browser (BrowserPlugin): https only, no user name
 * or password, and only on the Hippo site the app belongs to (its host), because the one use is a
 * hop to the site's own pages (the owner's passkey steps). Plain Java, no Android types, so it is
 * unit tested on the JVM. Nothing here logs an address: the add-a-passkey hop carries a device link.
 */
final class BrowserLink {

    static final int MAX_CHARS = 8192;

    private BrowserLink() {}

    /** True when {@code address} may be opened: https, no credentials, default port, host equal to {@code siteHost}. */
    static boolean isAllowed(String address, String siteHost) {
        if (address == null || siteHost == null || siteHost.isEmpty() || address.length() > MAX_CHARS) return false;
        URI u;
        try {
            u = new URI(address);
        } catch (URISyntaxException e) {
            return false;
        }
        if (!"https".equalsIgnoreCase(u.getScheme())) return false;
        if (u.getRawUserInfo() != null) return false;
        if (u.getPort() != -1 && u.getPort() != 443) return false;
        String host = u.getHost();
        return host != null && host.toLowerCase(Locale.ROOT).equals(siteHost.toLowerCase(Locale.ROOT));
    }
}
