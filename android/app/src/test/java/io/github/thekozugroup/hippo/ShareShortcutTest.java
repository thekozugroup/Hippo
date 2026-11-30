package io.github.thekozugroup.hippo;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import org.junit.Test;

/**
 * The sharing shortcut and the share sheet entries agree: the shortcut's category is the one the
 * share target in res/xml/shortcuts.xml names, for text of any type, and the manifest accepts every
 * text type and points MainActivity at the shortcuts file.
 */
public class ShareShortcutTest {

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    @Test
    public void shortcutCategoryMatchesTheShareTarget() throws IOException {
        String xml = read("src/main/res/xml/shortcuts.xml");
        assertTrue(xml.contains("android:name=\"" + ShareShortcut.CATEGORY + "\""));
        assertTrue(xml.contains("android:targetClass=\"io.github.thekozugroup.hippo.MainActivity\""));
        assertTrue(xml.contains("android:mimeType=\"text/*\""));
        assertEquals(1, ShareShortcut.categories().size());
        assertTrue(ShareShortcut.categories().contains(ShareShortcut.CATEGORY));
    }

    @Test
    public void manifestTakesEveryTextShareAndNamesTheShortcuts() throws IOException {
        String manifest = read("src/main/AndroidManifest.xml");
        assertTrue(manifest.contains("<action android:name=\"android.intent.action.SEND\" />"));
        assertTrue(manifest.contains("<data android:mimeType=\"text/*\" />"));
        assertTrue(manifest.contains("android:name=\"android.app.shortcuts\" android:resource=\"@xml/shortcuts\""));
        // A share must reach the running app, not start a second copy of it.
        assertTrue(manifest.contains("android:launchMode=\"singleTask\""));
    }

    @Test
    public void everyTextTypeCountsAsAShare() {
        assertTrue(ShareInbox.isTextShare("android.intent.action.SEND", "text/plain"));
        assertTrue(ShareInbox.isTextShare("android.intent.action.SEND", "text/uri-list"));
        assertTrue(ShareInbox.isTextShare("android.intent.action.SEND", "text/x-uri"));
    }
}
