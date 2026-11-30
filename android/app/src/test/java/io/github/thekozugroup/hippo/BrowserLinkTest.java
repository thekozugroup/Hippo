package io.github.thekozugroup.hippo;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Which addresses BrowserPlugin may open in the phone's browser: the site's own https pages only. */
public class BrowserLinkTest {

    private static final String HOST = "hippo.example.org";

    @Test
    public void allowsTheSitesHttpsPages() {
        assertTrue(BrowserLink.isAllowed("https://hippo.example.org/#/owner/app", HOST));
        assertTrue(BrowserLink.isAllowed("https://HIPPO.example.org/path/#/owner/from-app/abc_-123", HOST));
        assertTrue(BrowserLink.isAllowed("https://hippo.example.org:443/", HOST));
    }

    @Test
    public void refusesEverythingElse() {
        assertFalse(BrowserLink.isAllowed("http://hippo.example.org/#/owner/app", HOST));
        assertFalse(BrowserLink.isAllowed("https://evil.example.org/#/owner/app", HOST));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org.evil.example/", HOST));
        assertFalse(BrowserLink.isAllowed("https://user:pw@hippo.example.org/", HOST));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org:8443/", HOST));
        assertFalse(BrowserLink.isAllowed("hippo://open/t/abc", HOST));
        assertFalse(BrowserLink.isAllowed("javascript:alert(1)", HOST));
        assertFalse(BrowserLink.isAllowed("https://hippo example/", HOST));
        assertFalse(BrowserLink.isAllowed(null, HOST));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org/", ""));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org/#" + "a".repeat(9000), HOST));
    }
}
