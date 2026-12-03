# Hippo — Product Requirements

Hippo is a gift registry named after "I Want a Hippopotamus for Christmas". A person keeps one wishlist and shares it with family and friends as one link. Lists are optional: a list groups some wishes for an occasion (every wish, wishes by category, or wishes picked by hand) and shows on the shared wishlist, where friends can switch to it, or gets a link of its own. Givers mark wishes as taken or pledge part of the cost. The owner does not see any of that.

From 0.2.0 a person who runs their own copy can make it theirs (section 4.7): visitors to the site's address see the lists the owner chooses and can claim or chip in, and only the owner, signed in with a passkey, the recovery code or another device, can add or change anything.

Status: v1 in development (0.2.0). License: MIT.

## 1. Goals

1. Add an item in a few seconds from a phone share sheet, a pasted URL, or by hand.
2. One private wishlist with categories, importance and notes.
3. One shared wishlist with one link, and, if the owner wants them, any number of lists inside it (by rule or picked by hand), each with its own way in: the wishlist's link opened on that list, or a separate link.
4. Givers claim items or pledge partial amounts without creating an account.
5. The owner sees nothing about claims. Givers are anonymous unless they choose a nickname, which only other givers see.
6. No paid infrastructure and no server operated by the project. Anyone can put their own copy online for free: one button on Vercel (recommended), or a fork with GitHub Pages enabled.

## 2. Non-goals (v1)

- Payment processing or moving money. Pledges are records only; givers settle among themselves.
- Accounts in the usual sense (a server that holds them, email, passwords, resets), notifications by email or push. "Your Hippo account" (FR-6d) is only a secret the person keeps.
- Price tracking, affiliate links, store integrations.
- App-store distribution. Hippo is an installable PWA, and an Android app built from the same code (FR-10d) that is published as an APK on GitHub Releases. There is no iOS app.
- Automatic fetching of product pages by a static website (not possible because of CORS). On a static host the only automatic lookup is the opt-in link preview in FR-10a, which asks a third-party service. The Android app reads the page on the phone instead (FR-10e), and a site on Vercel with an owner reads it with its own function, for the owner only (FR-35).
- Roles other than owner and visitor, per-session locks, native passkeys in the Android app, and any database.

## 3. Personas

| Persona | Needs |
|---|---|
| Owner | Capture wants quickly, organise them, share selected items per occasion, stay unspoiled |
| Giver | Open a link, see what is wanted and what is still available, claim or chip in, undo |
| Self-hoster | Press one button (Vercel) or fork and enable Pages, and have a working instance with no secrets or configuration; add one file to have it update itself; then point the Android app at it |
| Site owner | Their own copy at their own address: visitors land on their list, only they can add (with a passkey on any new browser), the Android app built for their site confirms them once |
| Visitor | Open the owner's site address and see the list at once, claim or chip in, never be asked to set anything up |

## 4. Functional requirements

### 4.1 Private wishlist (owner)

- FR-1 Create, edit, archive and delete items. Fields: title (required), URL, image URL, price and currency, quantity wanted (default 1), importance, notes, categories, "allow contributions" flag.
- FR-2 Importance has three levels: `nice` (Nice to have), `want` (Want), `love` (Would love). Default `want`.
- FR-3 Categories: create, rename, reorder, delete. An item can be in several categories. Deleting a category does not delete items.
- FR-4 Filter by category and importance; sort by importance, date added, price.
- FR-5 All private data is stored on the device (IndexedDB). Nothing is published until the owner shares a list or turns on their Hippo account (FR-6d), which sends it end-to-end encrypted.
- FR-6 Export all data to a JSON file and import it again (backup, device move). The file also holds the owner's name, the Link lookup setting and whether first-run setup is done, so a restore on a new device opens Home with the data, not setup.
- FR-6b Add a device: Settings, "Your devices", "Add a device" makes a link that works once, for 15 minutes (also through the system share sheet); opening it on another device, pasting it, or sharing it into the Android app shows what will come in and, once confirmed, signs that device in to the same account (FR-6d) with the data merged. Protocol: PROTOCOL.md sections 11 and 12.6. A link from an older Hippo still copies once.
- FR-6c Existing setup at first run: the first setup screen offers "I already use Hippo" next to "Get started" and "Skip setup". It leads to one screen with the ways that apply here, in this order: "Use recovery code", "Use a device link", a backup file, and in the Android app "Use my own Hippo site" (FR-10f). Whatever comes in, setup is marked done and Home opens; no first list is made.
- FR-6d Your Hippo account. A person's wishlist, categories, the lists they own (with their keys and retired links), the lists shared with them (with their giver identity and nickname), their name and the settings that follow a person sync between every device and web address they sign in on, with no server and no password. The account is one random secret, shown as a 13-word recovery code; it is made quietly the first time it is needed (showing the code, adding a device, moving to a new address). Sync is local-first (every screen reads the device's database; changes go out in the background and are merged record by record and field by field) and on by default once the account exists, with a switch per device. Settings, "Your devices": the state in plain words ("Up to date. Last synced 10:42", "Waiting for a connection"), Add a device, Show recovery code, Sync on this device, Change recovery code (for a code that may have leaked: everything moves to a new code and other devices are told to sign in again) and Sign out (keeping or removing this device's copy). Home's "Get set up" checklist asks to "Save your recovery code" (in place of "Save a backup"); until the person confirms they saved it, nothing says their wishlist is safe on other devices. Protocol: PROTOCOL.md section 12.
- FR-6e New address: when the website is opened at an address other than the one it was built for and the browser holds the person's own wishes or lists, Home says "This Hippo site now lives at <host>" with one button that carries them there, signed in, through a device link. Never automatic, and never for someone who only opened a shared list.
- FR-6a Edits are not lost: saving a wish writes only the fields changed in that form onto the stored wish (another tab's changes to other fields stay), and says so when the same field was also changed elsewhere. Unsaved typing in the wish form is kept for the browser tab and comes back with a "Start over" action.

### 4.2 Capture

- FR-7 Paste a URL: the app creates a draft item with the URL and a title guessed from the URL; the owner completes the rest.
- FR-8 Share target (Android, desktop Chromium, installed PWA): Hippo appears in the system share sheet and opens the Add Item form prefilled from the shared `title`, `text` and `url`.
- FR-9 Deep link: `/?title=&text=&url=&image=&price=&currency=` opens the same prefilled form. This is the entry point for the iOS Shortcut and the bookmarklet, which read the page's metadata themselves and pass it along. They send the page's canonical link when it has one (else the address without its fragment), and well-known tracking parameters (`utm_*`, `fbclid`, `gclid` and similar) are removed from captured links, since a published wish shows its link to givers.
- FR-10 Settings shows install instructions for the bookmarklet and the iOS Shortcut recipe.
- FR-10b First-run setup: a new owner is asked, one question per screen, for a name, an occasion (which creates a draft list) and one wish, is shown how to put Hippo on the home screen, then one way to add wishes from that device. Every step can be skipped ("Skip" clears that step's answer), "Skip setup" on the first screen ends it, and Settings can run it again. Setup open in two tabs creates one list and one wish.
- FR-10c Installing. There is no app-store app: the browser's own install makes Hippo an app with an icon and its own window (on Android, also a place in the share sheet). Setup has a "Put Hippo on your home screen" step with the steps for this device and browser, in the words the device shows (two or three numbered actions with a plain icon each): the browser's install prompt as one "Install Hippo" button where it is offered (Android and desktop Chromium); the browser menu route for Chrome, Samsung Internet and Firefox on Android (generic wording for other Android browsers); Share, Add to Home Screen, Add in Safari on iPhone and iPad, and Share in the address bar for Chrome and Firefox on iOS; File, Add to Dock in Safari on a Mac; the menu route in Chrome and Edge on a computer; a bookmark in Firefox on a computer, which cannot install. Links opened inside another app (Instagram, Facebook, Messenger, the Google app and similar web views) are told to open Hippo in Safari or Chrome first, with "Copy link" (Hippo's own address, never a share link). Detection is a pure function of the user agent, client hint brands, touch points, whether Hippo runs installed and whether the prompt was offered, and falls back to generic wording when unsure.
  - Order: an app added to the Home Screen on iPhone and iPad (and to the Dock from Safari on a Mac) keeps its own storage, separate from the browser's, so there the step comes straight after the opening screen, says so in one sentence, and offers "Carry on here"; the installed app starts setup afresh. In-app browsers also get it first. On Android phones and tablets the browser and installed app share storage, so the step comes just before "add wishes from anywhere". Running installed, and on a computer, there is no install step and it is not counted in the progress; a computer's setup is the opening screen (with "I already use Hippo" leading to the sign-in options first), the questions, and one way to add wishes.
  - Later: the Home "Get set up" checklist includes the install task on phones and tablets where installing is possible (never on a computer), ticked once Hippo runs installed or the browser reports it installed; it opens the same steps in a sheet. On phones and tablets Settings has an "Install Hippo" section with the same steps and, where the installed app keeps its own copy, how to move wishes across (Export backup in the browser, Import backup in the app). On a computer Settings shows no install steps; only a Dock app from Safari keeps the section, for moving wishes into it. Nothing about installing is shown to givers, and nothing pops up on its own.
- FR-10d Android app. The same web app inside a Capacitor shell, with its files in the APK and its data in the app's own WebView storage (separate from the browser's; moved with a backup file). It adds: Hippo in Android's share sheet (ACTION_SEND, text/plain), handled at a cold start and while running, through the same capture path as FR-9; Back and the predictive back gesture closing an open sheet first, then going back in history, then leaving from a top-level screen; edge-to-edge layout with safe-area insets and system bar icons that follow the screen; a splash screen and an adaptive launcher icon from the hippo glyph; light haptic feedback when a gift is marked, a switch is turned or a deletion is confirmed (none under reduced motion or with touch feedback off); the system share sheet for share links and for saving a backup file. Every link the app makes or copies points at the public website (`HIPPO_SITE_URL` at build time), because the app's own address is local. Links to that website can open in the app where Android allows it (the person turns it on under Open by default; a GitHub Pages project site cannot publish the verification file), and Lists has "Open a list from a link" for a pasted link. There is no install step, install task or service worker in the app. Its data is excluded from Android cloud backup and device transfer, because it holds list keys. The only permission is Internet.
- FR-10e Reading shop pages (Android app only, on by default, a switch in Settings under Shop pages with the sentence "Hippo opens the shop page from your phone to read its name, picture and price; nothing is sent to anyone else."). For a link that was pasted, shared or prefilled, when the name, picture or price is empty, the phone fetches the page itself: `https` and public hosts only, every redirect and every resolved address checked, 8 seconds, 1.5 MB, no cookies, HTML only. Open Graph and product meta tags and JSON-LD `Product`/`Offer` data are read from an inert parsed copy, validated like any other input, and fill only empty fields; a newer link cancels the lookup. Microlink (FR-10a) is not offered in the app.
- FR-10f Hippo site in the app: the website the app's links point at defaults to `HIPPO_SITE_URL` and can be changed at run time (Settings, Hippo site). An address is used only after the app has fetched its `hippo.json` through native HTTP and found a compatible Hippo site; its relays are adopted unless the person set their own. Before a list link is shown the app checks once per session that the site answers and says so beside the link when it does not; sharing is never blocked.
- FR-10g Connect the app to a site. The two ways to point the app at a Hippo website are one component with two choices: "I have a Hippo site" (type the address, with or without `https://`; spaces and a page name are dropped; the check in FR-10f runs and its specific error is shown under the field; the host that was connected is named) and "Set one up, free" (three short steps and a button that opens the Vercel setup page for this project in the phone's browser; the person comes back and types the address). It is shown (a) before the link when the owner shares a list for the first time and the built-in site does not answer or none is set, after which sharing continues at once, with "Share anyway" to carry on with the not-reachable note, and (b) under "I already use Hippo", "Use my own Hippo site" and Settings, Hippo site. Adding wishes is never blocked. The setup page address and the project address come from one constant (`src/app/lib/hosting.ts`), so a fork can change them. The app's own screens say "your Hippo site", "web address" and "put it online". On the website there is nothing to connect: Settings, in the Deployment checks area, has one link, "Host your own copy of Hippo".
- FR-10h Automatic link fill: in the wish form, a link that is pasted (in the link field, or a bare link pasted into the name field), typed (once the person pauses) or handed over is looked up at once, with a visible "looking up" line, and fills only the name, picture and price, and only fields the person has not touched. One lookup per link, no retries, a quiet line when nothing was found. Where it is looked up: the phone (Android app, FR-10e, on by default), the site's own function (website, for the site's owner where the site has it, FR-35, on by default), else the opt-in Microlink lookup (FR-10a). Before 0.2.0 it was not automatic on the website because Microlink is off by default, a typed link waited for the field to lose focus, and a link pasted into the name field was not noticed.
- FR-10a Link preview (opt-in, off by default). For a wish added by pasting a link or through the Android share sheet, Hippo can ask one third-party service (Microlink, `api.microlink.io`) for the page's title and picture. It runs only after the user turns it on in Settings, sends only the link (tracking parameters and fragment removed, https only), times out after a few seconds, and fills only fields the user has left empty. Answers are validated like any other untrusted input. The bookmarklet and Shortcut read the page themselves and need no third party; they remain the recommended method.

### 4.3 The shared wishlist and lists (owner)

The wishlist is shared as one list of its own (PROTOCOL.md section 4): it holds every active wish except the ones the owner leaves out, and new wishes join it. It is made the first time it is needed, stays not shared until the owner shares it, and cannot be deleted. Lists are optional; sharing only the wishlist, with no lists, is a complete flow with nothing that asks for a list.

- FR-11 Lists screen: "Your wishlist" (one row: number of wishes, and "Not shared yet" until it is shared; it opens the wishlist's page, also from the share icon on the Wishlist screen and "Share your wishlist" on Home), "Lists" (each list with its number of wishes, date, and where friends see it: "On your wishlist", "Own link", both, or "Not shown"; with none, one sentence and "Make a list"), and "Shared with me".
- FR-12 A list has a name, an optional date and an optional message, and takes its wishes one of three ways (a radio group): "All wishes" (every active wish, and new ones), "By category" (wishes in the chosen categories, except the ones in the categories chosen under "Except"), or "Picked" (wishes chosen by hand). On a list by rule the owner can still add a wish by hand or take one off; the rule does not bring a wish back that was taken off. Wishes are linked, not copied: editing a wish updates every list that has it. A new list is "All wishes" and on the wishlist. Lists by rule are kept up to date after every change to wishes, categories or lists, after sync with the owner's other devices, after an import, and at start; their wishes are in the order they were added, and a list keeps at most the 1000 newest.
- FR-13 "Show on my wishlist" (on by default): people who open the wishlist can switch to this list. The list's page then has "Share this list": it shares the wishlist if it is not shared yet (not onto the site's front page), then gives the list's link, which is the wishlist's link opened on this list, with Copy and Share and the sentence "People with this link see this list. They can also open your whole wishlist." It shows the same "not shared yet" and "try again" states as sharing any list. At most 24 lists show on the wishlist (the oldest first); a list with no wishes does not show.
- FR-13a The wishlist's page: share it (with Copy and Share), stop sharing, make a new link, the message to friends, show prices (default on) and notes (default on), "Show on this site's front page", and the wishes left out (each with "Put back", and "Choose wishes" to leave others out). It has no name, date, rule or delete. Sharing it here the first time on an owned site puts it on the front page.
- FR-14 The "allow contributions" flag is per wish and defaults to off. When on, givers may pledge partial amounts toward that wish.
- FR-15 "Share on its own" (closed until opened, open on a list that already has its own link): a separate link that shows only these wishes, with its own show prices and show notes. "Gifts marked there do not show on your wishlist." Sharing produces the link with Copy and the system share sheet.
- FR-16 The owner can stop sharing a link (givers see "this list is no longer shared") and can make a new link (the old link stops receiving updates), for the wishlist and for a list's own link.
- FR-17 The owner's view of a list or the wishlist never shows claim or pledge state and the owner's app never downloads it.
- FR-17a From a wish's page the owner puts the wish on a list or takes it off (a toggle per list); the wishlist itself is not one of them.

### 4.4 Giver experience

- FR-18 Opening a share link shows the list name, message, date and items, with importance, notes and price as allowed by the list settings. No account or install is required.
- FR-18a The shared wishlist shows a row of chips when it has lists inside it: "All wishes" first, then each list (coming dates soonest first, then lists without a date, then past dates). Choosing one shows that list's wishes, with its date and message, and does not change the address; the choice is kept for the browser tab. A link to one list inside the wishlist opens that list on its own: its name as the title, its date and message, only its wishes, no chips, and under the wishes one link, "See the whole wishlist". An unknown list in the link opens the whole wishlist.
- FR-19 A giver can claim an item ("I'll get this"), choose a quantity when more than one is wanted, mark their claim as purchased, and withdraw it.
- FR-20 For items that allow contributions, a giver can pledge an amount. Givers see the total pledged against the price as a progress indicator. A giver can change or withdraw their pledge.
- FR-21 A giver may set a nickname for a list. It is shown to other givers next to their claims and pledges. Without one, they appear as "Someone".
- FR-22 Item states for givers: available, partly funded, fully funded, claimed, purchased, removed by owner.
- FR-23 If two givers claim the same item at the same time, the earliest claim wins and the later giver sees a conflict notice on their own claim. A giver is told their claim worked only when other devices would accept and count it.
- FR-23a A device whose clock is wrong must not change who is getting what. The app measures the device clock against its own web host's `Date` header (in the Android app, the public website's, through native HTTP) and uses the corrected time for every date it writes or checks (PROTOCOL.md section 10, note 13). The correction is silent: the app does not warn about the device clock.
- FR-24 Opened lists are remembered on the giver's device under "Lists shared with me". Removing one hides it but keeps the giver's identity, so opening the link again lets them change or take back their claims. After a list is opened, the share link's secret is replaced in the address bar by the remembered list's address; givers can copy the link from the list to invite others.
- FR-25 If the giver is also the owner of that list on this device, the app refuses to show claim state and explains why.

### 4.5 Anonymity and security

- FR-26 List content and claims are end-to-end encrypted. The decryption key travels only in the URL fragment of the share link. Relays store ciphertext.
- FR-27 Only the owner's key can publish or change list content. Only a claim's author can change or withdraw that claim.
- FR-28 The app makes no requests to third parties except the configured relays, (for the owner of a site on Vercel) the site's own link preview function on the same address (FR-35), item images that the owner chose to attach (loaded with `referrerpolicy="no-referrer"`, from any `https` host), only after the owner opts in (FR-10a), the link preview service, and, on the website only when the person running the copy presses "Check for updates" in Deployment checks, one request for the original's `stable` `package.json` on raw.githubusercontent.com (no cookies, no referrer). Its own host is asked for the time (a HEAD request to the app's address). The Android app also asks the public website for the time, and fetches the shop pages of links the person adds unless that is turned off (FR-10e); it never contacts Microlink.
- FR-29 Hippo refuses to run inside another site's frame (GitHub Pages cannot send `frame-ancestors`; Vercel sends it as a header, see section 6): before the app starts it shows a message with a link that opens Hippo in its own tab. The Android app is never framed and skips the check.
- FR-30 Settings can show deployment checks: HTTPS, an origin of its own, not framed, service worker, storage, persistent storage and relay reachability, each with a plain-language finding and fix. The Android app leaves out the origin, service worker and persistent storage checks. On the website the section also shows the copy's version, "Check for updates" and the "Turn on automatic updates" helper (the owner types `name/repository`, checked strictly, and GitHub's new-file page opens with the update workflow filled in; the name is not stored), loaded only when the section is opened.

Threat model:

| Party | Can see | Cannot see |
|---|---|---|
| Relay operator | Ciphertext, event sizes and timing, IP addresses; for a Hippo account, one more public key and topic, its number of records, their padded sizes and when they change | List content, claims, who is linked to whom by name; any account content, record types or ids |
| Someone without the link | Nothing | Everything |
| Someone who knows an account's topic only | The same as a relay | Everything else; they cannot change anything |
| Giver with the link | List content, all claims and pledges, nicknames | Other givers' identities beyond nicknames |
| Owner | Their own list content | Claims and pledges, as long as they use the app as intended, on every device signed in to their account |
| Anyone with the recovery code (or an unused device link) | The whole account: wishes, lists and their keys, lists shared with the person and their gifts; they can change all of it; on a site the person owns, they are its owner | Claims on the person's own lists |
| Anyone with the owner's unlocked passkey | The same as the recovery code: they sign in as the owner | Claims on the owner's lists |
| Anyone who opens an owned site's address | The owner id, the owner's name and the lists on its front page with their claims (as anyone with those links) | Lists not on the front page, the wishlist, the account |

Known limitation: hiding claims from the owner is enforced by the app, not by cryptography. The owner created the link and could open it in another browser as a giver. This is true of any link-shared registry without giver accounts.

Your Hippo account: Hippo has no accounts in the usual sense and cannot reset anything. The recovery code is the account: anyone with it can read and change the wishlist, and nobody, Hippo included, can recover a lost one. The account's data is kept encrypted on public sync servers that keep it only as long as they choose, so a signed-in device or a saved backup file remains the safety net. Changing the code moves everything to a new secret and empties the old records, but whoever had the old code keeps whatever they already copied.

### 4.6 Edge cases

- Owner removes an item that has claims: no warning to the owner (a warning would leak state). Givers see the item as "removed by owner" with their claim preserved.
- Owner changes a price after pledges exist: progress recomputes against the new price.
- Owner turns contributions off after pledges exist: existing pledges stay visible to givers; new pledges, including "Cover the rest", are blocked. A giver may still lower or withdraw their own pledge.
- Pledges exceed the price: shown as fully funded; the surplus is displayed to givers.
- An item has pledges and someone wants to claim it outright: the action is labelled "Cover the rest" and records a pledge for the remainder.
- Relays reachable but silent: when no relay answers, the giver sees that Hippo cannot reach its sync servers and is retrying, with Try again; "this list could not be found" is shown only when relays answered and the list was not there. "You are offline" is shown only when the browser is offline.
- Relay unavailable: the app works from its local cache and retries (at start, when back online, when the app returns to the foreground, and on a backoff timer); publishing shows which relays accepted. A list no relay has accepted yet is shown as not shared yet, without a link.
- Owner stops sharing or replaces the link: givers see that the list is no longer shared, with the titles of what they had said they would get or chip in on.
- Lost device: the owner signs in on a new device with the recovery code (FR-6d), or restores from a backup file; if the sync servers have dropped the account's records, only a device or a backup file can bring them back.

### 4.7 The site's owner (0.2.0)

- FR-31 A site can have an owner: the owner id, from `HIPPO_OWNER` or `hippo.config.json` in the copy, published in `hippo.json` (PROTOCOL.md section 13.1). Without one, everything is as in 0.1.6 except: the wish form also looks up a typed link (once it is a complete public https address and the person pauses), the opt-in rules for where a link goes are unchanged (FR-10h), Settings offers "Make this site mine", and the Relays section is called "Sync servers". Settings, "Your site", on a person's own website without an owner: "Make this site mine" turns the account on if needed, makes the site key, shows the owner id with Copy and the two ways to set it (numbered steps), and says "This site is yours" once the site reports the id (it reads `hippo.json` about every 15 seconds while open, and on "Check now"), loading the new build into the page so every screen agrees. Adding a passkey is the next step on the same screen and on Home's checklist. "Lock everyone else out" changes the recovery code and the owner id together, for when someone else may have had the code, a device link or a signed-in device; "Replace owner id only" and "Change recovery code" each say what they do not cover.
- FR-32 Visitors. On an owned site everyone but the owner is a visitor: no setup, no wishlist of their own, no Wishlist, Lists or Settings. A browser that has not chosen yet gets a welcome first (the owner's name, one sentence, "See the list" and a smaller "Owner sign in"); nothing about claims is fetched until "See the list", which is remembered. Then the site's address shows the front page: one list opens straight away as the giver view; several show a chooser; none, or no sync server answering, show a plain message with Try again; the owner sign-in is always offered. Opening any owner screen shows the owner sign-in, not a broken screen. Claims, chip-ins and "bought" work as on a share link and stay hidden from the owner. Share links keep working for lists not on the front page. A wishlist made in that browser before the site had an owner stays on the device, with one sentence and "Save a backup" (only on a browser that holds no site key and is not signed in, so it never covers the owner's data).
- FR-33 Owner sign-in: "Use my passkey" (the website, at the site's own address; another address of the site sends the person there), "Use recovery code" (checked against the site's owner before anything is written), and "Use a device link". A wrong passkey, another Hippo's passkey or a device signed in to another account change nothing and say so. On a browser with its own wishes or lists the sign-in stops and asks ("Add to my Hippo", "Back up and remove", Cancel). Signing out on an owner's device always removes the owner's data there. After signing in the browser stays signed in until "Sign out". Settings, Passkeys: add (named, for example after the passkey provider), rename and remove; a provider without the PRF feature is told plainly and nothing is kept. Anyone who holds the recovery code is the owner.
- FR-34 The Android app on an owned site asks once, at the first start: "This is my Hippo" or "See the list". The owner confirms the app once in the phone's browser (passkey there, then "Open the Hippo app", which hands over a device link only the Hippo app can receive) and the app then stays signed in. Adding a passkey from the app opens the browser with a device link for the site. A share into the app on an owned site by someone who is not signed in as the owner is held, the person is told that only the owner can add, and after the owner signs in it continues into Add a wish. Hippo also publishes a sharing shortcut, so it can appear in the share sheet's Direct Share row, and accepts text shares of any text type.
- FR-35 The front page and the link function. Per list, "Show on this site's front page" (off by default; the sentence says that anyone who opens the site's address can then see it). For a list on the wishlist the switch sits with the list's link and turning it on shares the wishlist if needed; the front page then opens that list on its own, as its link does (FR-18a), and a visitor can go on to the whole wishlist. The wishlist itself can be on the front page too. On Vercel the site also runs one function, `/api/preview`, that reads a shop page for the owner only (requests signed with the site key) with strict network rules (PROTOCOL.md 13.4); Settings, Link lookup says what it sends and to whom. A site without the function keeps the opt-in Microlink lookup.

## 5. Non-functional requirements

- Works offline after first load; installable (FR-10c); share target registered in the manifest. Hippo asks the browser to keep its data (persistent storage) after the first wish or list, and suggests a backup when the browser declines. If storage cannot be opened at all, the app says so instead of loading forever.
- Accessibility: WCAG 2.2 AA. Keyboard operable, visible focus, 44px minimum touch targets, respects `prefers-reduced-motion`, `prefers-reduced-transparency` and `prefers-contrast`.
- Performance: initial JS under 200 kB gzip; interactive in under 2 s on a mid-range phone.
- Privacy: no analytics, no third-party fonts or scripts.
- Browser support: current Chrome, Edge, Firefox, Safari (desktop and mobile). Android app: Android 7.0 (API 24) and later, built against API 36.

## 6. Architecture summary

- Static PWA: React + TypeScript + Vite. Two hosting options, both with nothing to configure (on Vercel, also one stateless function for the owner's link lookup, `api/preview.js`, which needs nothing either; it answers only once the site has an owner):

| | Vercel (recommended) | GitHub Pages |
|---|---|---|
| Setup | The "Deploy with Vercel" button in the README: Vercel copies the repository into the person's GitHub account (a new private repository with one commit and without `.github/`), builds it and puts it online. `vercel.json` holds the build settings and headers. | Fork, name the fork `<organisation>.github.io`, turn on Pages and set the repository variable `HIPPO_PAGES` to `true`; a GitHub Actions workflow builds and publishes |
| Own address | Yes, per project; a custom domain such as `hippo.example.com` is one `CNAME` record | Only with an organisation site or a custom domain |
| Headers | Content-Security-Policy (the page's policy plus `frame-ancestors 'none'`), `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, cache rules for hashed files, the service worker, the manifest and `hippo.json` | None; the policy is a `<meta>` tag only |
| Site address in link previews and `hippo.json` | `HIPPO_SITE_URL` if set, else Vercel's production address (production builds only; redeploy after adding a domain) | `HIPPO_SITE_URL`, set by the workflow |
| Updates from the original | Automatic once the owner adds one workflow file (see "Updates for copies" below) | Same; the Pages workflow publishes each update |
| Plan | Free Hobby plan: personal, non-commercial use | Free |

- Android app: the same build in native mode (`vite build --mode native`) inside Capacitor 8, built into an APK by the Android workflow. Native-only code is in `src/app/native/`, loaded with dynamic imports and left out of the website build; the app's three small plugins (share target, page fetch, haptics) are Java in `android/`.
- Local data: IndexedDB via Dexie.
- Sync: end-to-end encrypted events on public Nostr relays, behind a `Transport` interface so another backend can replace relays. See `PROTOCOL.md`.
- Design system: see `DESIGN.md`.

Code layout:

| Path | Contents |
|---|---|
| `src/core/` | Framework-free TypeScript: model, crypto, protocol, transports, database, services; `src/core/owner/` for the site's owner |
| `src/server/`, `functions/`, `api/` | The link preview function: the handler (unit tested), its Node network, and the committed bundle Vercel runs |
| `src/ui/` | Design system: tokens, styles, components |
| `src/app/` | Screens, routing, hooks that bind `core` to `ui`; `src/app/native/` for the Android app |
| `android/` | The Capacitor Android project |
| `e2e/` | Playwright end-to-end tests |
| `docs/` | This document, protocol, design system |

### Updates for copies

- Channel: the original has a `stable` branch. CI runs on every push, `main` included; when it passes for a push to `main`, the promote workflow fast-forwards `stable` to exactly that commit (never backwards, never forced). Copies follow `stable`, so they only receive commits that passed lint, typecheck, unit, hosting and end-to-end tests.
- The owner adds one file to the copy, `.github/workflows/hippo-update.yml` (template: `scripts/hosting/hippo-update.yml`), from a link in the README or from Settings, Deployment checks, "Turn on automatic updates", which opens GitHub's new-file page filled in. It runs daily, by hand and once when added, with `contents: write` only, and runs the updater script as it is on the fetched `stable` (`scripts/hosting/update-copy.sh`), so the logic can improve without the owner touching the file. Turning it on means trusting this project's `stable` branch with write access to the copy's code; the template and README say so.
- The updater finds the version the copy was last in step with (a marker file `.hippo/upstream`, else the newest of the copy's own commits whose files, ignoring `.github/`, equal a version of the original, else the shared history of a fork), then applies the original's changes since then: as an exact copy when the owner changed nothing, as a three-way merge (`git merge-tree` with that version as the base) when they did. A clash changes nothing and fails the run with the files listed and the two ways out. It never writes under `.github/`, commits in the owner's name (Vercel's Hobby plan deploys commits to a private repository only when the Hobby team's owner authored them) and pushes as a fast-forward.
- The website shows its version in Deployment checks and, only when the owner presses "Check for updates", compares it with `stable`'s `package.json` on raw.githubusercontent.com (FR-28).

## 7. Milestones

| # | Scope | Status |
|---|---|---|
| M0 | Relay acceptance test | Done: 4 of 8 public relays tried accepted and returned an encrypted kind-30078 event; long-term retention not yet measured |
| M1 | Private wishlist, installable PWA, Pages deploy | Done |
| M2 | Shared lists: publish, link, giver view | Done |
| M3 | Claims, pledges, conflicts, owner-side hiding, device clock correction | Done |
| M4 | Share target, deep link, bookmarklet, iOS Shortcut recipe | Done; the Shortcut recipe has not been checked on every iOS version |
| M5 | Recovery code, multi-device sync, optional self-hosted relay | Recovery code and sync between devices built (FR-6d, FR-6e); self-hosted relay not started |
| M6 | Android app: Capacitor shell, share target, on-device page reading, system bars, back, haptics, signed APK on Releases | Built; the APK compiles. The workflow's emulator check and behaviour on real phones are not yet confirmed |
| M7 | The site's owner: owner id, front page, passkeys, link function, Android hand-off and Direct Share | Built (0.2.0); real passkey providers, a real Vercel deployment of the function and a real phone are not yet confirmed |
| M5a | Weekly relay health check (`relay-health` workflow) with 1, 4 and 12 week retention probes | Done; needs several months of runs before retention numbers mean anything |
