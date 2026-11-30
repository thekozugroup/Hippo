package io.github.thekozugroup.hippo;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

/**
 * Which addresses BrowserPlugin may open in the phone's browser: https pages on a host the native
 * side knows, never a host the page names (the earlier version compared a URL's host with itself).
 */
public class BrowserLinkTest {

    private static final List<String> HOSTS = Collections.singletonList("hippo.example.org");

    @Test
    public void allowsTheSitesHttpsPages() {
        assertTrue(BrowserLink.isAllowed("https://hippo.example.org/#/owner/app", HOSTS));
        assertTrue(BrowserLink.isAllowed("https://HIPPO.example.org/path/#/owner/from-app/abc_-123", HOSTS));
        assertTrue(BrowserLink.isAllowed("https://hippo.example.org:443/", HOSTS));
        assertTrue(BrowserLink.isAllowed("https://other.example.net/", Arrays.asList("hippo.example.org", "other.example.net")));
    }

    @Test
    public void refusesEverythingElse() {
        assertFalse(BrowserLink.isAllowed("https://evil.example.org/#/owner/app", HOSTS));
        assertFalse(BrowserLink.isAllowed("http://hippo.example.org/#/owner/app", HOSTS));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org.evil.example/", HOSTS));
        assertFalse(BrowserLink.isAllowed("https://user:pw@hippo.example.org/", HOSTS));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org:8443/", HOSTS));
        assertFalse(BrowserLink.isAllowed("hippo://open/t/abc", HOSTS));
        assertFalse(BrowserLink.isAllowed("javascript:alert(1)", HOSTS));
        assertFalse(BrowserLink.isAllowed("https://hippo example/", HOSTS));
        assertFalse(BrowserLink.isAllowed(null, HOSTS));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org/", Collections.emptyList()));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org/", Collections.singletonList("")));
        assertFalse(BrowserLink.isAllowed("https://hippo.example.org/#" + "a".repeat(9000), HOSTS));
    }

    @Test
    public void findsTheSitesHippoJson() {
        assertEquals("https://hippo.example.org/hippo.json", BrowserLink.siteInfoUrl("https://hippo.example.org/#/owner/app"));
        assertEquals("https://owner.github.io/Hippo/hippo.json", BrowserLink.siteInfoUrl("https://owner.github.io/Hippo/#/owner/app"));
        assertEquals("https://owner.github.io/Hippo/hippo.json", BrowserLink.siteInfoUrl("https://owner.github.io/Hippo/index.html?x=1#/y"));
        assertNull(BrowserLink.siteInfoUrl("http://hippo.example.org/"));
    }

    @Test
    public void readsHippoJson() {
        assertTrue(BrowserLink.isHippoSiteInfo("{\"app\":\"Hippo\",\"protocol\":1}"));
        assertFalse(BrowserLink.isHippoSiteInfo("{\"app\":\"Other\"}"));
        assertFalse(BrowserLink.isHippoSiteInfo("<html>"));
        assertTrue(BrowserLink.isHippoSiteInfo("{ \"protocol\": 1, \"app\" : \"Hippo\" }"));
        assertFalse(BrowserLink.isHippoSiteInfo("{\"name\":\"app\",\"x\":\"Hippo\"}"));
        assertFalse(BrowserLink.isHippoSiteInfo("{\"app\":\"Hippos\"}"));
        assertFalse(BrowserLink.isHippoSiteInfo(null));
    }
}
