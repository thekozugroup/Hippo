# Hippo

A private gift registry with no server, named after "I Want a Hippopotamus for Christmas".

Keep one private wishlist. Link items from it into shared lists for each occasion. Send a list to family and friends as a link. They mark items as taken or chip in toward larger ones, and you see none of it until they tell you.

- No sign-up and no password, for you or for the people you share with. An optional 13-word recovery code keeps your wishlist in step on your own devices.
- Your own copy can be yours: visitors to its address see the lists you choose and can claim or chip in, and only you can add, signed in with a passkey (see [Make this site yours](#make-this-site-yours)).
- No backend. Hippo is a static web app. Your wishlist lives on your device.
- End-to-end encrypted sharing. Shared lists and claims are stored as ciphertext on public relays; the key is in the link you send.
- Installable. Your browser installs Hippo as an app with its own icon. Setup shows the steps for your phone or computer, and Settings has them under Install Hippo. On Android there is also an app (see [Android app](#android-app)), built from the same code.
- MIT licensed.

## How it works

Hippo has no server of its own. Two free public services do the work.

**A static host** hosts the app. [Vercel](#run-your-own-copy) (recommended) and GitHub Pages both work. The app is a set of files (web pages and scripts) that the host hands to any browser that asks. The host does not run any code for you and never sees your wishlist.

**Relays** are public servers that anyone can run, used by a system called Nostr. A relay accepts small messages, stores them for a while and gives them to anyone who asks for them by name. Hippo uses relays as a shared mailbox. When you share a list, Hippo scrambles it (encrypts it) on your device and puts the scrambled message on several relays. When a friend opens your link, their browser asks the relays for the message and unscrambles it with a key that is part of the link. The relays only ever hold scrambled data, so they cannot read your list or the claims. When a friend marks a gift as taken, their browser puts another scrambled message on the same relays.

Relays are run by volunteers and may be slow, go offline or delete old messages. Hippo therefore sends everything to several relays at once. It also keeps a copy on your device and sends it again when a relay has lost it.

| Piece | What it does |
|---|---|
| Static web app (React, TypeScript, Vite) | The whole app. Hosted on Vercel, GitHub Pages or any static host. |
| IndexedDB on your device | Your private wishlist, categories and list settings. |
| Public Nostr relays | Store encrypted list content and encrypted claims so that people with the link can read and write them. |
| Share link | Carries the list's public key and decryption secret in the part of the address after `#`, which browsers never send to a server. |

Details are in [`docs/PROTOCOL.md`](docs/PROTOCOL.md). Product scope is in [`docs/PRD.md`](docs/PRD.md). The design system is in [`docs/DESIGN.md`](docs/DESIGN.md).

## What stays private

| Who | Sees |
|---|---|
| Relay operators | Encrypted blobs, their size and timing, IP addresses |
| Anyone without the link | Nothing |
| People with the link | The list, and each other's claims and pledges (with a nickname only if the giver set one) |
| You, the list owner | Your list. Not claims or pledges: the app hides them (see below). |

One limit to know about: hiding claims from the owner is enforced by the app, not by cryptography. You created the link, so you could open it in another browser and peek. Hippo will not show you, but it cannot stop you.

Hippo records pledges; it does not move money. Givers settle up among themselves.

## Android app

Hippo also comes as an Android app. It is the same app as the website, inside a native Android shell, with its files in the APK. Lists you share from it open on the website, so family and friends still need only a browser.

What the app adds:

- Hippo is in Android's share sheet from the start. In a shop or browser, tap Share, then Hippo, and Add a wish opens with the link. It also publishes a sharing shortcut, so Android can show Hippo in the row of suggestions at the top of the share sheet (Android decides when; it may take a few shares). Links shared as any kind of text work.
- On a site with an owner it asks once, at the first start, whether this is your Hippo or you are here to see the list. The owner confirms the app once in the phone's browser with their passkey; the app then stays signed in (see [Make this site yours](#make-this-site-yours)).
- It reads the name, picture and price of a shop page itself, on your phone, and fills the fields you left empty. Nothing is sent to anyone else. You can turn this off in Settings, under Shop pages.
- The Back button and the back gesture close an open sheet first, then go back.
- It draws under the status and navigation bars, has a splash screen and its own icon, and gives light haptic feedback when a gift is marked, a switch is turned or a deletion is confirmed (not under reduced motion, and not when touch feedback is off in Android settings).
- Share buttons open Android's share sheet, and Export backup saves the file through it (to Files, Drive or email).

Your data stays on the phone, in the app's own storage, separate from the browser's. To use the same wishes in both, sign in to your Hippo in each: Settings, Your devices, Add a device makes a link that works for 15 minutes (open it in the other one, or paste it under "I have a link from another device"), or sign in with your recovery code. From then on they stay in step. Export backup and Import backup also still work. The first setup screen has "I already use Hippo" for this. On an Android phone, the website offers "Open in the Hippo app", which opens the same screen in the app.

**Use my own Hippo site.** Links made in the app point at the website it was built for. Under Settings, Hippo site (or "I already use Hippo" in setup) you can enter another Hippo website, for example your own copy or a site that moved to its own domain. [Connect the Android app to your site](#connect-the-android-app-to-your-site) has the steps. The app fetches the site's `hippo.json` (every website build publishes it at its root) through its own hardened fetch, checks that it is a compatible Hippo site, shows the host it connected to, and from then on builds share and transfer links on it and uses its relays unless you set your own. Before it shows a list link, the app checks once per session that the site answers; if it does not, a line beside the link says the link will not open for other people yet. Sharing still works. Android's cloud backup leaves Hippo's data out, because it holds the keys of your shared lists. Use Export backup.

### Get the APK

1. Open the repository's **Releases** page and download `hippo-<version>.apk` under **Assets**.
2. Open the file on the phone. Allow installing from that source when Android asks.

A file named `...-debug-temporary-key.apk` was built without the signing key. It works, but a later APK cannot update it: export a backup, uninstall it, then install the new one.

Links to the website open in the browser. To open them in the app instead, go to **App info, Open by default, Add link** and tick the website. Android only does this on its own for sites that publish a verification file at the root of their domain, which a GitHub Pages project site cannot do. Inside the app, **Lists** also has **Open a list from a link**, where you can paste a link.

### Build it yourself

You need Node 22, JDK 21 and the Android SDK with platform 36 (Android Studio installs it).

```
export ANDROID_HOME=$HOME/Android/Sdk
export HIPPO_SITE_URL=https://<owner>.github.io/<repo>/
npm run android:apk    # android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run android:sync` builds the web app for the app (into `dist-native/`) and copies it into `android/`. Open `android/` in Android Studio to run it on a phone. `npm run icons:android` draws the launcher icon and the splash mark again from the hippo glyph.

**In a fork**, the **Android app** workflow runs when you start it by hand. To have it also run on pushes and version tags, as it does in the original, add a repository variable `HIPPO_ANDROID` set to `true`.

**The site address.** `HIPPO_SITE_URL` is the public website that share links made in the app point at. The build stops without it. The Android workflow uses this repository's GitHub Pages address; set a repository variable named `HIPPO_SITE_URL` (Settings, Secrets and variables, Actions, Variables) to use a custom domain such as your Vercel address. You can also build the app with its address left at the default and change it later in the app, under Settings, Hippo site. Choose it before you share lists from the app, because the links contain it.

### Signing

Android updates an installed app only with an APK signed by the same key. Make the key once and keep it safe; if it is lost, everyone has to uninstall to update.

```
keytool -genkeypair -v -keystore hippo-release.jks -alias hippo -keyalg RSA -keysize 4096 -validity 10000
```

Then add four repository secrets (Settings, Secrets and variables, Actions):

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The output of `base64 -w0 hippo-release.jks` (macOS: `base64 -i hippo-release.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password you chose |
| `ANDROID_KEY_ALIAS` | `hippo` |
| `ANDROID_KEY_PASSWORD` | The key password (the same as the keystore password unless you chose another) |

Never commit the keystore. Run **Actions, Android app, Run workflow** to build an APK (it is under the run's Artifacts), or push a tag such as `v0.2.0` to attach it to a GitHub Release. Without the secrets the workflow builds a debug APK and says so in the run summary. Each run also starts the APK on an Android 15 emulator (`scripts/android-emulator-smoke.sh`) and measures it inside the real WebView, with Playwright attached over adb (`scripts/android-webview-checks.mjs`; debug builds allow WebView debugging, release builds do not): the logo intro ends small in its header; the page is drawn edge to edge under the transparent status and navigation bars, with the insets the layout uses matching the system bar sizes and no colour step at either bar's edge in the screenshot; the WebView ends at the top of the on-screen keyboard; on Home the fade layer and dark status bar icons appear once the sheet is under the status bar; and the setup slide control works by real swipe and tap. Each check writes a PASS or FAIL line with its numbers to the run summary, and the screenshots are in the run's `emulator-smoke` artifact.

The application id is `io.github.thekozugroup.hippo`. A fork that publishes its own app should change it (in `capacitor.config.ts` and `android/app/build.gradle`) before its first release; it cannot change afterwards without losing updates in place.

## Run your own copy

You can put your own copy of Hippo online for free and point the Android app at it. People you share lists with then open them on your address, for example `hippo.example.com`. You do not need to install anything or write code.

| | Vercel (recommended) | GitHub Pages |
|---|---|---|
| Effort | One button, about two minutes | About 20 minutes of steps |
| Address of its own | Yes, every project has its own | Only with an organisation or a custom domain |
| Security headers (blocks framing, and more) | Yes, sent by the host | No, GitHub Pages cannot send them |
| Updates | Automatic after you add one file (see below) | Automatic after you add one file |
| Cost | Free for personal use | Free |

Vercel is recommended because the copy gets its own address, the host sends real security headers, and the setup is one click. GitHub Pages stays supported; its steps are [further down](#alternative-github-pages).

### Put Hippo online with Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fthekozugroup%2FHippo&project-name=hippo&repository-name=hippo)

You need a GitHub account (free). If you do not have one, make one first at <https://github.com/signup>.

1. Press the **Deploy with Vercel** button above. Vercel's page opens.
2. Choose **Continue with GitHub** and sign in. A new Vercel account is free; it starts on Vercel's Hobby plan. Allow Vercel to use your GitHub account when it asks.
3. Vercel asks where to put your copy of the project. Pick your GitHub account. The name `hippo` is already filled in; change it if you like. Leave the other boxes as they are and press **Create**.
4. Vercel makes your own copy of Hippo in your GitHub account, builds it and puts it online. This takes about a minute. There is nothing to fill in: no settings, no secrets, no database.
5. When it finishes, Vercel shows a preview of the site. Press it, or press **Continue to Dashboard** and then **Visit**. The address looks like `hippo-xxxx.vercel.app`. That is your Hippo. Open it in a browser and go through setup.

Your copy does not get the original's `.github` folder (Vercel leaves it out), so no workflows run in it until you add one, for example the automatic updates below.

#### Give it your own address

Do this if you want an address like `hippo.example.com`. You need a domain name from a registrar. Buying one costs money; adding it to Vercel does not.

1. In Vercel, open your project. Choose **Settings**, then **Domains**, then **Add Existing**.
2. Type the address, for example `hippo.example.com`, and confirm.
3. Vercel shows one DNS record to add: a `CNAME` record. The name is the first part of your address (`hippo`) and the value is a long address that Vercel shows you, such as `d1d4fc829fe7bc7c.vercel-dns-017.com`. Copy the value from Vercel, not from here.
4. In your registrar's DNS settings, add that `CNAME` record and save. Vercel's page shows **Valid Configuration** when it has found the record. This can take from a few minutes to an hour.
5. Open **Deployments**, open the menu next to the latest one and choose **Redeploy**. Hippo reads its address when it is built, so the redeploy puts your new address into link previews. Hippo works on the new address before this, but previews would still show the old one.

If you use an apex domain such as `example.com`, Vercel asks for an `A` record instead.

#### Turn on automatic updates

A copy made with the button is not linked to the original, so new versions of Hippo do not arrive by themselves. To have them arrive, add one file to your copy. You do this once.

1. Open your Hippo site, go to **Settings**, open **Deployment checks** at the bottom and find **Turn on automatic updates**. Type your copy's repository as `name/repository` (for example `ada/hippo`; it is in the address of your repository on GitHub) and press **Open GitHub to add the file**.
   Or use [this link](https://github.com/OWNER/REPO/new/main?filename=.github%2Fworkflows%2Fhippo-update.yml&value=%23+Keeps+this+copy+of+Hippo+up+to+date+with+the+original+project.%0A%23%0A%23+Once+a+day%2C+and+when+you+run+it+from+the+Actions+tab%2C+it+fetches+the+original%27s+%22stable%22+branch%0A%23+%28changes+that+passed+all+of+the+original%27s+checks%29.+When+there+is+a+newer+version+it+adds+one%0A%23+commit+with+the+new+files+to+this+repository%2C+and+your+host+publishes+it.+It+never+changes%0A%23+anything+under+.github%2C+and+when+your+own+edits+clash+with+the+original%27s+it+changes+nothing+and%0A%23+the+run+fails+with+a+list+of+the+files.%0A%23%0A%23+Trust%3A+turning+this+on+lets+the+Hippo+project%27s+stable+branch+change+this+repository%27s+code.+The%0A%23+update+script+itself+comes+from+that+branch.+To+stop%3A+delete+this+file%2C+or+open+Actions%2C+Update%0A%23+Hippo%2C+the+%22...%22+menu%2C+Disable+workflow.+To+stay+on+one+version%3A+set+HIPPO_CHANNEL+to+a+version%0A%23+tag+such+as+v0.1.5.%0Aname%3A+Update+Hippo%0A%0Aon%3A%0A++schedule%3A%0A++++-+cron%3A+%2737+4+*+*+*%27+%23+every+day+at+04%3A37+UTC%0A++push%3A%0A++++paths%3A+%5B%27.github%2Fworkflows%2Fhippo-update.yml%27%5D+%23+once+now%2C+to+show+it+works%0A++workflow_dispatch%3A%0A++++inputs%3A%0A++++++channel%3A%0A++++++++description%3A+Branch+or+tag+of+the+original+to+follow+%28empty+means+stable%29%0A++++++++default%3A+%27%27%0A++++++replace%3A%0A++++++++description%3A+Replace+my+copy+with+the+original+%28discards+my+own+changes+outside+.github%29%0A++++++++type%3A+boolean%0A++++++++default%3A+false%0A++++++dry_run%3A%0A++++++++description%3A+Dry+run+%28only+report+what+would+change%29%0A++++++++type%3A+boolean%0A++++++++default%3A+false%0A%0Apermissions%3A%0A++contents%3A+write%0A%0Aconcurrency%3A%0A++group%3A+hippo-update%0A++cancel-in-progress%3A+false%0A%0Aenv%3A%0A++HIPPO_UPSTREAM_URL%3A+https%3A%2F%2Fgithub.com%2Fthekozugroup%2FHippo.git+%23+where+updates+come+from%0A++HIPPO_CHANNEL%3A+stable%0A%0Ajobs%3A%0A++update%3A%0A++++runs-on%3A+ubuntu-latest%0A++++timeout-minutes%3A+10%0A++++steps%3A%0A++++++-+uses%3A+actions%2Fcheckout%403d3c42e5aac5ba805825da76410c181273ba90b1+%23+v7.0.1%0A++++++++with%3A%0A++++++++++ref%3A+%24%7B%7B+github.event.repository.default_branch+%7D%7D%0A++++++++++fetch-depth%3A+0%0A++++++-+name%3A+Update+Hippo%0A++++++++env%3A%0A++++++++++HIPPO_CHANNEL%3A+%24%7B%7B+inputs.channel+%7C%7C+env.HIPPO_CHANNEL+%7D%7D%0A++++++++++HIPPO_REPLACE%3A+%24%7B%7B+inputs.replace+%7D%7D%0A++++++++++HIPPO_DRY_RUN%3A+%24%7B%7B+inputs.dry_run+%7D%7D%0A++++++++run%3A+%7C%0A++++++++++case+%22%24HIPPO_CHANNEL%22+in+-*+%7C+*%5B%21A-Za-z0-9._%2F-%5D*%29+echo+%22Not+a+branch+or+tag+name.%22%3B+exit+1+%3B%3B+esac%0A++++++++++git+fetch+--no-tags+--+%22%24HIPPO_UPSTREAM_URL%22+%22%24HIPPO_CHANNEL%22%0A++++++++++git+show+FETCH_HEAD%3Ascripts%2Fhosting%2Fupdate-copy.sh+%3E+%22%24RUNNER_TEMP%2Fupdate-copy.sh%22%0A++++++++++HIPPO_UPSTREAM%3D%22%24%28git+rev-parse+FETCH_HEAD%29%22+bash+%22%24RUNNER_TEMP%2Fupdate-copy.sh%22%0A), then in the browser's address bar replace `OWNER/REPO` with your GitHub name and repository and press Enter.
2. GitHub opens a new file, `.github/workflows/hippo-update.yml`, already filled in. Press **Commit changes**, then **Commit changes** again.

What happens next: the file runs once straight away, then every day. When the original project has a newer version, it adds one commit with the new files to your copy, and Vercel publishes it a minute later. To check it worked, open your repository's **Actions** tab: a run called **Update Hippo** should be green, and its summary says what it did. After an update, **Settings**, **Deployment checks** on your site shows the new version.

Good to know:

- **What you trust.** Turning this on lets this project's `stable` branch change your copy's code. `stable` only moves to versions that passed all of the project's checks, and the updater script itself comes from it. The file you add is [`scripts/hosting/hippo-update.yml`](scripts/hosting/hippo-update.yml); it is short, so read it first if you like.
- **Your own changes stay.** It never touches `.github`. If you changed files, it merges the new version into your changes. If your change and the original's touch the same lines, it changes nothing, the run fails, and GitHub emails you the list of files and what to do: merge them by hand, or run **Actions**, **Update Hippo**, **Run workflow** with **Replace my copy with the original** ticked, which discards your own changes outside `.github`.
- **Commits are made in your name**, the same name as your copy's first commit, because Vercel's free plan only publishes commits to a private repository that its owner made.
- **To turn it off**, delete the file, or open **Actions**, **Update Hippo**, the three-dot menu and **Disable workflow**.
- **To stay on one version**, change `HIPPO_CHANNEL: stable` in the file to a version tag such as `v0.1.5`. **Run workflow** also has a box for this, and a dry run that only reports what would change.
- It uses about half a minute of GitHub Actions time a day, well inside the free allowance.

#### Update by hand instead

If you prefer to decide when to update, skip the file above and run the same updater on your computer (it needs Git 2.40 or newer and Bash):

```
git clone https://github.com/<you>/hippo
cd hippo
git fetch https://github.com/thekozugroup/Hippo.git stable
git show FETCH_HEAD:scripts/hosting/update-copy.sh > ../update-copy.sh
HIPPO_UPSTREAM=FETCH_HEAD bash ../update-copy.sh
```

It says what it did, makes one commit and pushes it, and Vercel publishes it. Add `HIPPO_DRY_RUN=true` in front to only see what would change. How it works is in [`scripts/hosting/README.md`](scripts/hosting/README.md). A plain `git merge` of the original does not work well for a copy made with the button: the two share no history, so Git reports every file as a conflict.

#### What it costs

Vercel's free Hobby plan is for personal, non-commercial use. It includes 100 GB of data transfer and 1,000,000 requests a month, which a gift list for family and friends is unlikely to reach, and a custom domain can be added on it (up to 50 per project). The terms are at <https://vercel.com/legal/terms> and the plan limits at <https://vercel.com/docs/plans/hobby>.

#### What Hippo sets up for you

The project has a `vercel.json`, so Vercel needs no settings. It builds the normal website (`npm run build`), serves `dist/` at the top of your address and sends these headers:

| Header | Value |
|---|---|
| `Content-Security-Policy` | The same policy as the page's `<meta>` tag, plus `frame-ancestors 'none'` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | Turns off camera, microphone, location, payment, USB, Bluetooth, serial, HID, motion sensors and the topics API |
| `Cache-Control` | Files in `assets/` are cached for a year, because their names change with each build. `sw.js`, `manifest.webmanifest` and `hippo.json` are always checked again. |

It also has one function, `api/preview.js` (served as `/api/preview`), for the owner's link lookup (see [Make this site yours](#make-this-site-yours)). Until the site has an owner it answers "not found" to everything, and it needs no settings.

The site's public address is taken from Vercel's production address (`VERCEL_PROJECT_PRODUCTION_URL`) when the build is the production one, so link previews and `hippo.json` carry it. To use another address, set `HIPPO_SITE_URL` under **Settings**, **Environment Variables** in Vercel. Preview builds, made for branches, never name themselves as the site. If you change the policy in `vite.config.ts`, change it in `vercel.json` too. A test fails when they differ.

### Make this site yours

By default anyone who opens your Hippo address gets a wishlist of their own there. Once the site has an owner, it shows visitors the lists you choose, they can say what they will get or chip in, and only you can add or change wishes. Nothing extra runs and nothing costs money: the owner is whoever holds a key that your Hippo account keeps (PROTOCOL.md section 13).

1. Open your site in a browser, go through setup or skip it, and open **Settings**. Under **Your site** choose **Make this site mine**, then press **Make this site mine**. Hippo turns on your Hippo account if it is not on yet and shows your **owner id**, a line that starts with `hippo1`. Press **Copy owner id**.
2. Put the owner id into your site. Choose one way:
   - **Vercel**: open your project, **Settings**, **Environment Variables**. Add `HIPPO_OWNER` with the owner id as its value, for Production. Then **Deployments**, the menu next to the latest one, **Redeploy**.
   - **Your copy of the repository** (also for GitHub Pages): add a file `hippo.config.json` at the top of the repository containing `{ "owner": "hippo1..." }` with your owner id, and commit it. Your host builds and publishes the site again. Automatic updates keep this file.
3. Back on the Make this site mine screen, wait until it says **This site reports your owner id** (it checks about every 15 seconds; **Check now** checks at once). The page then reloads into the new version of your site by itself (if it does not, press **Reload this page to finish**), and the title changes to **This site is yours**. Other open tabs of your site: reload them once.
4. Press **Add a passkey**. Give it a name, for example where it is saved (Google Password Manager, iCloud Keychain), and press **Add a passkey**. Your phone or computer asks for your fingerprint, face or screen lock. Add one passkey for each passkey provider you use. If your provider cannot unlock Hippo (it lacks the PRF feature), Hippo says so and keeps nothing.
5. Choose what visitors see: open a list (**Lists**), share it, and turn on **Show on this site's front page**. Anyone who opens your site's address can then see that list. With one list on the front page it opens straight away; with several, visitors choose; with none, they see that nothing is shared yet. Share links keep working for every list.
6. On another browser, open your site and choose **Owner sign in**, then **Sign in with my passkey**. That browser stays signed in until you choose **Sign out on this device** in Settings. Your recovery code and **Add a device** also sign you in.
7. The Android app: on its first start for your site it asks **This is my Hippo** or **I'm here to see the list**. Choose **This is my Hippo**, then **Confirm in the browser**. In the browser, sign in with your passkey if asked, press **Make the link**, then **Open the Hippo app**, and confirm in the app. The app stays signed in. An app built before you set the owner id learns it from your site within a few hours, or at once after **Settings**, **Hippo site**, **Check and use**.

Good to know:

- **The owner id is public** (your site's `hippo.json` shows it). What makes you the owner is the key behind it, which only your signed-in devices, your passkeys and your backup files hold. If one of those may have leaked, use **Replace owner id** on the same screen and set the new id on your site.
- **Anyone who has your recovery code is the owner**, as is anyone with an unlocked passkey of yours or a device link in its 15 minutes. A backup file holds the site key too.
- **If someone else may have had access** (your recovery code, a device link, one of your signed-in devices): open Settings, Your site, Owner id and use **Lock everyone else out**. It changes your recovery code and your owner id together; then save the new code, set the new owner id on your site and redeploy. Changing only the recovery code does not lock them out of your site: until the owner id changes they can still act as its owner. Removing a passkey stops new sign-ins with it, but not someone who already used it.
- **Signing out on your own devices removes your copy** there (wishes, lists and their links), so nothing of yours stays on a browser you leave. Hippo warns you first when changes have not been sent yet.
- **Signing in as the owner on a browser that has its own wishes** asks first: add them to your Hippo, or save them to a file and remove them. Nothing is merged without your choice.
- **The front page is not secret.** Its contents are encrypted on the relays, but with a key anyone can work out from the owner id; this only keeps relays from indexing list names. Put a list there only if anyone with the site's address may see it.
- **A visitor's own old wishlist** (made in that browser before the site had an owner) stays on their device, and they can save it as a backup file.
- **Link lookup on Vercel.** Your site also runs one small function, `/api/preview`, that opens a shop page for you when you add a link, and fills in its name, picture and price. It answers only requests signed with your owner key, refuses private and internal addresses, and keeps nothing. The shop sees a request from Vercel, and Vercel's logs can show the link. On GitHub Pages there is no function, and the opt-in Microlink lookup stays as before.
- **To undo**, remove `HIPPO_OWNER` (or `hippo.config.json`) and redeploy. Everyone then gets their own wishlist again, as before.

### Connect the Android app to your site

The Android app builds links that other people open in a browser, so it needs the address of a Hippo site that answers. It starts with the one it was built for. To use yours:

1. Open the app. On the first setup screen choose **I already use Hippo**, then **Use my own Hippo site**. Later, the same screen is under **Settings**, **Hippo site**.
2. Choose **I have a Hippo site** and type the address, for example `hippo.example.com`. You can leave out `https://`.
3. Press **Check and use**. Hippo reads `hippo.json` from your site, checks that it is a compatible Hippo, and shows the address it connected to. From then on, links you share use it.

The first time you share a list, if the built-in address does not answer, the app shows these same choices before the link. **Set one up, free, about two minutes** opens the Vercel page above in the phone's browser. When your copy is online, come back and type its address. **Share anyway** skips this, and the link then carries a note that it will not open for other people yet. Lists you shared before keep the address they were made with.

### Alternative: GitHub Pages

Use this if you prefer not to use Vercel. It takes more steps, and GitHub Pages cannot send security headers, so Hippo relies on its own checks (see the security notes). You need a free GitHub account and about 20 minutes.

#### 1. Make an organisation for Hippo

Your browser keeps Hippo's private keys per web address. On GitHub Pages, every site of one account shares the address `<you>.github.io`, so another site of yours could read Hippo's keys. Give Hippo an address of its own. The free way:

1. On GitHub, open **+ → New organization**, choose the **Free** plan, and pick a name. The name becomes your address: `<name>.github.io`.
2. Do not publish any other Pages site from this organisation.

If you would rather use your own domain, skip this step and do step 5 instead. If you do neither, Hippo still works, and the deployment checks will warn you.

#### 2. Fork the repository

1. Open the Hippo repository on GitHub and choose **Fork**.
2. Under **Owner**, pick the organisation from step 1.
3. Name the fork `<name>.github.io`, with `<name>` exactly as the organisation is called. This name makes GitHub publish the site at `https://<name>.github.io/`, with no sub-path. If you already forked it with another name, rename it under **Settings → General → Repository name**.

#### 3. Turn on GitHub Pages

1. In the fork, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Open **Settings → Secrets and variables → Actions**, choose the **Variables** tab, then **New repository variable**. Name it `HIPPO_PAGES`, set the value to `true` and save. The publish workflow only runs where this variable is `true`, so repositories that do not use Pages get no failed runs.

#### 4. Publish

1. Open the **Actions** tab. If GitHub asks, choose to enable workflows.
2. Open **Deploy to GitHub Pages** and choose **Run workflow**. A push to `main` does the same.
3. Wait for the run to turn green (about 5 minutes). Open `https://<name>.github.io/`.
4. Back in **Settings → Pages**, tick **Enforce HTTPS** if it is offered.

Apart from the `HIPPO_PAGES` variable there is nothing to configure: no secrets, no database. The workflow passes your site's address to the build, so links you paste in chats show a preview card with a picture. A build without it still works, and the card then has no picture.

#### 5. Optional: use your own domain instead

1. Buy a domain from any registrar.
2. In the registrar's DNS settings, add a `CNAME` record from the name you want (for example `gifts.example.org`) to `<name>.github.io`, where `<name>` is the account or organisation that owns the fork.
3. In **Settings → Pages**, enter the domain under **Custom domain** and save. Tick **Enforce HTTPS** once it appears (this can take up to an hour).

Share links contain the web address, so choose your final address before you share lists. Lists shared from another address keep working only while that address stays online.

#### 6. Optional: automatic updates

Add the update file as described in [Turn on automatic updates](#turn-on-automatic-updates); it works the same in a fork. After each update it commits, the **Deploy to GitHub Pages** workflow publishes it. A fork made before version 0.1.5 has an older copy of that workflow, which the updater does not change (it never touches `.github`); in that case run **Deploy to GitHub Pages** by hand after an update, or copy `.github/workflows/deploy.yml` from the original once.

### Check the result

Open your site, go to **Settings**, scroll to the bottom and open **Deployment checks**. Each check is one line; a check that is not fine is marked **Needs attention** (or **Could not check**) and says what to do. **Check again** runs them again.

| Check | What it tells you |
|---|---|
| HTTPS | The page is served over a secure connection. |
| Own address | No other site shares Hippo's browser storage. Warns on `github.io` sub-paths. |
| Not framed | Hippo is not shown inside another site. It also says whether the host sends a header that forbids framing (Vercel does; GitHub Pages cannot). |
| Service worker | Hippo can open offline. Reload once if it says "not controlling". |
| Storage | The browser can store data, and has promised not to delete it. |
| Relays | How many of the configured relays answered a test connection. |

"Unknown" means the browser did not give an answer. It does not mean something is wrong. In the Android app the address, service worker and storage checks are left out, because they are about a browser tab.

On the website, below the checks, **Updates** shows your copy's version. **Check for a newer version** compares it with the newest version of Hippo; this is the only time the site contacts GitHub, and only when you press it. **Turn on automatic updates** is the helper described above.

### Watch the relays

Relays come and go. The repository contains a weekly check, the **Relay health** workflow, which starts on its own every Monday in the original project. In a fork it runs only when you start it by hand, or every week once you add a repository variable `HIPPO_RELAY_HEALTH` set to `true`. It does this for each default relay:

1. It sends one small test message that looks like Hippo traffic.
2. It asks for the message back.
3. It looks for the test messages of 1, 4 and 12 weeks ago, to see whether the relay keeps data for as long as Hippo needs.

The result is a table in the run's summary on the **Actions** tab. The run fails, and GitHub emails the repository owner, when fewer than three relays both accept and return the test message. Run it by hand with **Actions → Relay health → Run workflow**, or on your computer with `npm run relay-health` (Node 22.18 or newer). A "weeks ago" column reads "no" until the script has been running for that many weeks.

GitHub switches off scheduled workflows after 60 days without any activity in the repository. If the weekly emails stop, run the workflow once by hand.

**When it fails:**

1. Open the failed run and read the table. Note which relays show "no" under Reachable or Accepted.
2. Find replacement relays. A list of public relays is at <https://nostr.watch>. Choose ones that accept writes without payment or login.
3. Edit `DEFAULT_RELAYS` in `src/core/config.ts`: remove the dead relays and add working ones. Keep any relay that still works. Share links made with the default relays look on whatever `DEFAULT_RELAYS` contains at that moment, so removing a working relay can hide lists stored only there.
4. Commit to `main`. The site is rebuilt and published. Run **Relay health** again to confirm.

### Security notes

- **Give Hippo an origin of its own.** Browsers share storage (IndexedDB, localStorage, service workers) per origin, which is scheme, host and port, not per path. Hippo keeps every list's private keys and secrets in IndexedDB, so any other site on the same origin can read them and act as you. On GitHub Pages, all project sites of one account or organisation share `https://<you>.github.io`. On Vercel every project has its own address, so this is met by default. On GitHub Pages, use a custom domain or an organisation whose only Pages site is Hippo (steps 1 and 2).
- **Your backup file holds every key.** Store it like a password. Importing someone else's file can add their lists; it never replaces the keys, owner key or relays of lists already on your device.
- **Share links only name public relays.** Links that point at `ws://`, `localhost`, `.local` names or private-network addresses are refused. The `?relays=` developer override accepts loopback relays only, lasts for one browser tab, and the app shows a notice while it is on.
- **Changing a link (rotation) or deleting a list** keeps the old keys on your device until the relays have accepted the "no longer shared" notice for the old link. Hippo retries this, and any list change no relay has accepted yet, at start, when the device comes back online, when the app comes back to the foreground, and every few minutes while something is waiting.
- **Framing.** On Vercel, Hippo sends `Content-Security-Policy` with `frame-ancestors 'none'` and `X-Frame-Options: DENY` as real headers, and the browser refuses to show it inside another site. GitHub Pages cannot send them, and a policy set in a `<meta>` tag cannot include `frame-ancestors`. So on every host Hippo also checks for itself: if it is shown inside another site's frame, it starts nothing and shows a message with a link that opens Hippo in its own tab. If you host Hippo anywhere else that lets you set headers, also send `Content-Security-Policy: frame-ancestors 'none'`.
- **Device clocks.** Claims are ordered by time, and a device whose clock is wrong would disagree with everyone else about who is getting a gift. Hippo measures the device clock against the `Date` header of a request to its own address (never a third party) and uses the corrected time; it tells the person once when the clock is more than about two minutes off. Without an answer (offline on a first visit) it uses the device clock.
- **Content-Security-Policy is set by a `<meta>` tag**, because GitHub Pages cannot send custom headers. On Vercel the same policy is also sent as a header (`vercel.json`), with `frame-ancestors 'none'` added. Vercel also sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a `Permissions-Policy` that turns off features Hippo does not use. It does not send `Cross-Origin-Opener-Policy`: that header only matters for sites that open pop-ups which talk back to the page, which Hippo does not do, and the system share sheet and install prompt cannot be tested for it from here. The policy allows plain `ws:` only for loopback addresses (the developer relay override), so test and production builds are identical. `require-trusted-types-for 'script'` is not set: with it, Chromium blocks the service worker registration (a `TrustedScriptURL` sink) unless a Trusted Types policy is added.
- **Link lookup is off by default.** If you turn on **Link lookup** in Settings, Hippo sends the link of each wish you add to Microlink (`api.microlink.io`), a third-party service, so it can look up the page's title and picture. Only the link is sent, after tracking parameters and the part after `#` are removed, and only for `https` links to public sites. Microlink sees the link and your IP address, as any web server would. Nothing is sent to it while the setting is off. Besides the relays and Hippo's own address, the content policy allows three kinds of outside requests: this one host; `raw.githubusercontent.com`, which the website asks for the newest version number only when you press **Check for a newer version** in Deployment checks (no cookies, nothing about you or your lists); and pictures over `https` from any host, because a wish's picture can come from any shop (PRD FR-28).
- **Android app.** The app asks for one permission, Internet. Its content policy is the website's without the parts it does not use (no service worker, no manifest, no Microlink). WebView debugging is off in release builds, and Capacitor's logging is off in every build, so share links and shared text never reach the device log. Reading a shop page fetches only `https` pages on public hosts, checks every redirect and every address the host name resolves to (no loopback, private, link-local or reserved ranges), stops after 8 seconds and 1.5 MB, sends no cookies, and reads only HTML. The page is parsed without running it, and only the name, picture and price are kept, validated like any other input. One limit: a host that gives a different DNS answer to the check and to the connection is not caught. Android's cloud backup and device-to-device transfer leave Hippo's data out.
- **Adding a device with a device link** (Settings, Your devices, Add a device) sends everything a backup file holds, and the account's secret, encrypted with a random key that exists only in the link, to the same public relays as your lists, where it expires after 15 minutes. **Anyone who opens the link in those 15 minutes can read and change your wishlist and your lists**, so send it only to yourself. The receiving device checks every part (signature, order, length, a hash of the whole) and the backup inside with the same validation as a backup file, shows what it found and writes nothing until you confirm; it merges and never replaces lists already there. Once it has the data it asks the relays to delete the parts and overwrites them, so the link cannot be used again; Cancel link does the same. Backups larger than 2 MB after compression must be moved with a file. Details: `docs/PROTOCOL.md` sections 11 and 12.
- **Removing a list shared with you** hides it on this device but keeps your guest key, so opening the link again lets you change or take back what you said you would get. Backups include hidden lists.
- **The site's owner** (0.2.0). A passkey signs a browser in without a server: each passkey produces a secret (only that passkey, unlocked, can) that opens a "locker" on the relays holding your account and site key. The locker is sealed to a public key: your account keeps only what is needed to write it again, never anything that opens it, so someone who once had your recovery code cannot read a new one from it. A relay can still tell from timing which locker belongs to which account. A browser signs in only after checking that the site key in the locker matches the site's owner id. The Android app is confirmed in the phone's browser and receives your account through a device link inside an Android intent link that names the app's package, so Android gives it only to the installed Hippo app, never to another app that registers the `hippo:` scheme; the app still asks you to confirm. Details and limits: PROTOCOL.md section 13.
- **The link preview function** checks a signed request (your site key, the function's path, the method, a hash of the body with the link, and a time within a minute) before it fetches anything; then only `https` on port 443, public host names whose every address is public (no private, loopback, link-local or cloud metadata addresses), the connection pinned to the address it checked, at most 5 redirects each checked again, 8 seconds, 1.5 MB, HTML only, no cookies, and a fixed user agent. Without an owner id it answers 404 to everything.

## Develop

Requires Node 22 or newer.

```
npm install
npm run dev        # start the dev server
npm test           # unit and integration tests
npm run lint
npm run typecheck
npm run build      # production build in dist/
npm run test:e2e   # end-to-end tests in Chromium (builds first)
npm run test:hosting  # the copy updater, against throwaway Git repositories
npm run build:function  # rebuild api/preview.js (the link preview function) after changing its sources
npm run relay-health  # test the default relays (needs internet)
npm run android:apk   # Android debug APK (see Android app)
```

Source layout:

| Path | Contents |
|---|---|
| `src/core/` | Framework-free TypeScript: data model, crypto, protocol, transports, database, services |
| `src/ui/` | Design system: tokens, styles, components |
| `src/app/` | Screens and routing; `src/app/native/` holds everything specific to the Android app |
| `android/` | The Android project (Capacitor), with the app's small native plugins |
| `e2e/` | Playwright end-to-end tests |
| `scripts/` | Maintainer scripts: icons, the link preview picture (`node scripts/generate-og-image.mjs`), relay health check; `scripts/hosting/` holds the updater for copies ([its README](scripts/hosting/README.md)) |

## Adding items

| Method | What you get | Third party involved |
|---|---|---|
| Bookmarklet (desktop) or Shortcut (iOS) | Title, link, picture and price, read from the page you are looking at | None |
| Share sheet (Android, with Hippo installed) | Title and link, whatever the sharing app provides | None |
| Pasting a link | A title guessed from the link | None |
| Pasting a link or using the share sheet, with Link lookup turned on | Title and picture looked up for you | Microlink, see security notes |
| Android app: the share sheet or a pasted link | Title, picture and price, read from the shop page by your phone | None |
| Your own site on Vercel, signed in as its owner: a pasted or typed link | Title, picture and price, read by your site's own function | Vercel (it runs the function; see Make this site yours) |

The bookmarklet and the Shortcut run inside the page you are viewing, so they can read its picture and price. They hand these to Hippo in the address, and no other site is contacted. This is the method that works without any third party. A static site cannot read another site's page by itself, which is why the other methods need either the sharing app's help or the optional Link lookup.

- Android: install Hippo (setup shows how: "Install Hippo" when Chrome offers it, otherwise ⋮ then Add to home screen), then use the system share sheet from any browser or shopping app and pick Hippo.
- iPhone and iPad: add Hippo to the Home Screen from Safari (Share, then Add to Home Screen, then Add). Setup asks for this first, because the Home Screen app keeps its own copy of your wishes, separate from Safari's; to move wishes added in Safari, export a backup there and import it in the app. Web apps do not appear in the iOS share sheet, so use the Shortcut recipe or paste the link into Hippo. Both are described in the app under Settings.
- Computer: install Hippo from Chrome or Edge, or add it to the Dock from Safari (File, Add to Dock), and use the bookmarklet from Settings to add the page you are looking at.

## Status

Early. The relay-based sync has been checked for acceptance on several public relays. Long-term retention is being measured by the weekly Relay health check; there are not yet enough weeks of results to say how long relays keep data. Back up your wishlist with the export function in Settings.

## License

[MIT](LICENSE)
