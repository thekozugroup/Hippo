package io.github.thekozugroup.hippo;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import java.util.Collections;
import java.util.Set;

/**
 * A sharing shortcut, so Hippo can appear in the Direct Share row at the top of Android's share
 * sheet, not only in the list of apps below it. One long-lived dynamic shortcut, "Add a wish", in
 * the share target category that res/xml/shortcuts.xml declares for text. Choosing it sends the
 * usual ACTION_SEND to MainActivity (with the shortcut's id as an extra, which Hippo ignores), so
 * a share through it takes exactly the same path as one through the app list. Published at every
 * start; Android keeps at most a few per app and ranks them itself, so it may not show at once.
 */
final class ShareShortcut {

    /** The shortcut's id, and the category res/xml/shortcuts.xml names in its share-target. */
    static final String ID = "add-wish";
    static final String CATEGORY = "io.github.thekozugroup.hippo.category.ADD_WISH";

    private ShareShortcut() {}

    static Set<String> categories() {
        return Collections.singleton(CATEGORY);
    }

    static void publish(Context context) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, null, context, MainActivity.class);
            ShortcutInfoCompat shortcut = new ShortcutInfoCompat.Builder(context, ID)
                .setShortLabel(context.getString(R.string.share_shortcut_short))
                .setLongLabel(context.getString(R.string.share_shortcut_long))
                .setIcon(IconCompat.createWithResource(context, R.mipmap.ic_launcher))
                .setIntent(intent)
                .setLongLived(true)
                .setCategories(categories())
                .build();
            ShortcutManagerCompat.pushDynamicShortcut(context, shortcut);
        } catch (RuntimeException ignored) {
            // A launcher or system that refuses shortcuts: Hippo stays in the share sheet's app list.
        }
    }
}
