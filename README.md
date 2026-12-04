# OR coffee loyalty

A digital stamp card for OR coffee. Customers scan **one QR code** in the cafe, enter their name and mobile, allow notifications, and get a stamp card on their phone. Staff scan the card at the counter to add a stamp or give a free reward. The admin can send a notification to every customer at once.

- **Free to run:** GitHub Pages (website) + a free Supabase project (shared database + notification sender).
- **Works offline:** every phone keeps a local copy and catches up when the internet is back.
- **Many staff phones:** they all share one database.
- **No build step, no frameworks:** plain HTML/CSS/JavaScript. The files in this repository *are* the website.

---

## How it works

```
 Customer's phone                      Staff phones / tablets                   Supabase (free)
 ─────────────────                     ──────────────────────                   ──────────────────────────
 scans the one sign-up QR              each keeps a full local copy             ll_sync: one table for all records
 → sign-up REQUEST  ──ll_signup──►      (IndexedDB) + an outbox                  locked: only reachable through
 → reads own card   ──ll_card────►                                                functions that check a staff PIN
 → notifications    ──ll_subscribe─►   push changes, then pull  ◄── ll_push/ll_pull ──►
                                        admin "Send to all"  ──────────► ll-push function ──► browser push
                                                                          (Chrome / Android / iPhone home-screen app)
```

1. A customer scans the sign-up QR, enters name + mobile, and taps **Get my loyalty card**. The browser asks **"Allow notifications?"**. The card appears with empty stamps.
2. At the counter, staff tap **Start camera** and scan the card. The first time, **Add customer & record first visit**; after that, **Record visit**. When the stamps are full, a **Redeem** button appears.
3. The customer's card updates by itself (stamps, rewards, badges) and the phone shows a notification.
4. The admin opens **Notifications → Send to all**: "Hello {{customer_name}}! 20% OFF today". Every subscribed phone gets it with their own first name.

---

## The two links

| Who | Link |
|---|---|
| **Customers** (sign-up QR, stamp card) | `https://vormirtech-ai.github.io/OR-Cafe/` |
| **Staff & admin** (counter, admin panel) | `https://vormirtech-ai.github.io/OR-Cafe/staff.html` |

The customer page contains **no staff screens**: typing `#/admin` after the customer link just shows the customer home page. The staff page is not linked from anywhere customers see, and asks search engines not to index it. Its real protection is the username + PIN (checked by the database), because this repository is public and anyone could find the file name.

## Set up (once, about 20 minutes)

### 1. Publish the website (GitHub Pages)
The site deploys from this repository by GitHub Actions on every push to `main`.
1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**. You must change this once; the old "Deploy from a branch / docs" setting no longer applies.
2. Push to `main` (or **Actions → Deploy to GitHub Pages → Run workflow**). The tests run first; if they pass, the site is published.
3. The site is at **https://vormirtech-ai.github.io/OR-Cafe/**

### 2. Create the cafe on the counter phone
Open `https://vormirtech-ai.github.io/OR-Cafe/staff.html` on the phone or tablet that stays at the counter → **Start a new cafe** → cafe name, your name, a username, an admin PIN. Add it to the home screen.

At this point everything works, but data is stored **on this device only** (the indicator at the top says so in amber).

### 3. Shared database (Supabase, free)
1. Create a free project at **supabase.com**.
2. **SQL Editor** → paste [`ll-setup.sql`](ll-setup.sql) (also under **Sharing → Copy setup SQL** in the app) → **Run**. Running it again later is safe.
3. **Project Settings → API**: copy the **Project URL** and the **anon public** key.
4. In the app: **Sharing** → paste both, enter your username and PIN → **Connect**. The indicator turns green: **Shared**.

5. **Build the connection into the site** so every phone and PC opens the staff panel already connected: in [`config/defaults.js`](config/defaults.js) set
   `SHARED_DB = { url: 'https://xxxx.supabase.co', key: '<anon public key>' }` and push. Any new device then shows **Staff sign in** straight away. A device that already made its *own separate* cafe shows a warning instead, and joins through **Sharing → Connect** (its own data is backed up first).

⚠️ Never paste the **service_role** key anywhere. It stays in the Supabase dashboard.

### 4. Notifications sender (Supabase Edge Function, free)
1. Supabase → **Edge Functions → Deploy a new function → Via editor** → name it **`ll-push`**.
2. In the app: **Sharing → Copy sender code**, paste it over the editor's code → **Deploy**.
   (It is the file [`supabase/functions/ll-push/index.ts`](supabase/functions/ll-push/index.ts).)
3. Leave **"Verify JWT"** **on**: the app calls the function with the anon key, which passes it, and the function also checks your staff sign-in itself. (Use the *legacy* "anon" key under Sharing; the newer "publishable" keys don't pass this check.)
4. Optional: **Edge Functions → Secrets** → add `PUSH_CONTACT` = `mailto:you@yourcafe.com`.
5. In the app: **Sharing → Test sender** shows how many phones are subscribed.

### 5. Print the sign-up QR
**Sign-up QR → Print**. Put the same QR on every table and at the counter. Print it **after** step 3, so cards made from it are linked to the shared database (live stamps + notifications).

### 6. More staff phones
- **Staff** tab → add each person with their own username and PIN (role *staff* = counter only, *admin* = everything).
- On the new phone: scan the **pairing QR** shown under **Sharing** → that person signs in with their own username and PIN.

### Your logo
Copy your logo image to `assets/logo.png`, then in [`config/defaults.js`](config/defaults.js) set `BRAND = { logo: 'assets/logo.png' }` and push. Until then the app draws an "OR coffee" wordmark.

---

## Offers & posters

**Offers & notifications → Add an offer or poster**: choose a photo or poster (it is shrunk on the phone to about 150–300 KB), give it a title, optional details and an end date, then **Publish offer**. Tick **Also send a notification to everyone** to announce it at the same time.

On customers' cards: a **"New offer for you!"** banner at the top, the poster under the stamp card marked **NEW**, and a phone notification when the card next refreshes (if they allowed notifications). Up to 6 offers show at once. **Hide** takes an offer off the cards, **Delete** removes it everywhere, and an offer with an end date disappears by itself after that day (India time).

After updating the app, run `ll-setup.sql` again in Supabase once (safe to re-run): it adds the offer functions.

## Where the data lives

| What | Where |
|---|---|
| Customers, visits, points, badges, sign-ups, settings, staff, audit log | **Supabase** (`ll_sync`), plus a full copy on every staff device (IndexedDB) |
| Notification subscriptions, sign-in sessions, notification keys | Supabase only, in private tables (`ll_push_subs`, `ll_sessions`, `ll_secrets`); never sent to devices |
| A customer's own card | That customer's phone (localStorage), refreshed from `ll_card` |
| Connection details, sync position, sign-in token | Each device only; **never synced**, so turning sharing off on one phone doesn't affect the others |

**Backups:** **Backup & export → Save backup file** writes one JSON file with everything. **Restore** downloads a copy of the current data first, automatically. Old backup files (from the first version) still restore. **Export for Excel** gives `customers.csv` and `points-history.csv`.

All the settings an owner might change are in [`config/defaults.js`](config/defaults.js); loyalty rules are edited in the app (**Rules**).

---

## Security: what is and isn't protected

**About "hiding the API key":** a website that runs in the browser can't keep any key secret: whatever key the page uses, anyone can see it in the browser's developer tools. Supabase designs for this: the **anon (public) key is meant to be visible**, and safety comes from what the database lets that key do. The key that must stay secret, **service_role**, is never in this app, the repository or its history (checked). No key is stored in the GitHub repository at all.

What the public key can do here: the database is **locked**. With only that key, someone can:
  - submit a sign-up *request* (it becomes a customer only when staff scan the card),
  - read **one** card, if they know its 32-character random id (only that customer's phone has it),
  - add/remove a notification subscription for a card, and see the active offer posters.
  They **cannot** read the customer list, names, mobile numbers, settings or Wi-Fi password.

- Everything else needs a **staff sign-in** (username + PIN, checked by the database; 10 wrong PINs lock that username for 15 minutes). Sessions last 30 days, **but** disabling someone, changing their role or giving them a new PIN takes effect immediately on every device.
- **Staff** accounts can scan, record visits and redeem. Only **admin** accounts can change settings, badges, offers, staff, correct points or send notifications. This is checked on the device (every save) **and** in the database (every upload). The database also refuses, from staff: deleting anything, rewriting past visits/points, adding points other than a visit, and any point value that isn't a whole number.
- A refused upload is set aside (kept on that device) so it can't block the rest of the queue.
- Points are always worked out from the visit history. Nothing a customer's phone sends can change a balance.
- **Pages:** a strict Content Security Policy lets only the site's own scripts run and only lets data go to Supabase, which blocks injected scripts. All text from the database is escaped; poster images must be pictures the app itself compressed.
- **Spam limits:** at most 30 sign-ups a minute and 5,000 waiting at once; at most 5 notification subscriptions per card.
- PINs are short, so hashing alone can't make them strong. PIN hashes never leave the database to any device (except the one where that PIN was set).
- **Retiring a leaked sign-up QR:** **Sign-up QR → Make a new QR**. Old prints stop accepting sign-ups.
- **First setup:** a new database accepts its first admin only within 24 hours of running the setup SQL (re-run it if you miss that window). Connect your own device straight away.
- **Known limits:** a determined person with the public key could repeatedly download offer posters to use up the free 5 GB monthly transfer; Supabase would email you first. Someone who knows a staff username can lock it for 15 minutes by guessing wrong PINs (staff can still sign in on a phone they've used before).
This differs from the architecture document in one deliberate way: the document allows an open table for low-sensitivity data. Customer mobile numbers are personal data, so the table is locked and reached only through functions.

---

## Run it on this computer
Browsers block apps opened as files, so use the tiny built-in server:
- Windows: double-click **`start.bat`** · Mac: double-click **`start.command`** · or `node serve.js` → http://localhost:8080

Requires Node.js (nodejs.org). Camera scanning and notifications need **https** or **localhost**.

---

## Project layout
```
index.html            page + boot watchdog (says which file failed if the app doesn't start)
app.js                routes and role guard
config/               defaults.js (every tunable default) · setup-sql.js (generated copy of the SQL)
core/                 points (whole numbers only), dates, mobile numbers, QR, router, session, DOM helpers
db/                   idb.js: the ONLY module that touches IndexedDB (records + outbox in one transaction)
                      migrate.js: upgrade from the first version / old backup files
repositories/         the only code that reads/writes records; checks sign-in/admin on every write
services/             rules.js (pure loyalty rules) · sync.js (push-then-pull) · merge.js · cloud.js (Supabase)
                      customerCard.js · notify.js · webpush.js · backup.js · export.js · auth.js · connect.js
views/                screens: customer.js · staff.js · admin.js · setup.js · shell.js
supabase/functions/ll-push/index.ts   the notification sender (generated: npm run build:function)
ll-setup.sql          the shared database (run in Supabase)
serve.js, start.*     local server
tests/                unit · sql · push · browser
```

---

## Tests (93, all passing)

| Suite | Command | What it proves |
|---|---|---|
| Unit (59) | `node tests/run.mjs` (no install) | points are whole numbers; cooldown/expiry at exact boundaries, leap day, year wrap, DST; mobile number spellings; visit/redeem/adjust/void/expire rules; merge rules converge and don't ping-pong; v1 upgrade keeps everything; CSV quoting + formula-injection guard; Web Push encryption matches the **RFC 8291 test vector byte-for-byte** and an independent library decrypts it; the SQL in the app equals `ll-setup.sql`; uploads are split by size; new offers detected once |
| SQL (18) | `node tests/sql/sql.test.mjs` | the real SQL on real PostgreSQL (PGlite) as the `anon` role: re-running changes nothing; anon can't touch tables; login rate-limit; staff can't push settings; upserts are retry-safe; server overrides device time; keyset paging never splits rows sharing a timestamp; PIN hashes never leave; a card shows only its own customer; only admins post offers, hidden/expired ones stay off cards, a malformed end date can never break a card; disabling/demoting staff or a new PIN takes effect at once; staff cannot delete, rewrite history or invent points; non-numbers refused; 24-hour first-setup window; spam caps |
| Push sender (4) | `node tests/push/push.test.mjs` | the real Edge Function file: refuses non-admins; creates keys once; each phone receives **its own name**, decrypted by an independent implementation; expired subscriptions removed |
| Browser (12) | `node tests/browser/browser.test.mjs` | the real app on several simulated devices against the real SQL: A→B sync; a brand-new PC just signs in when the database is built into the site; a device with its own separate cafe is never merged silently; login on a device that never had it; the customer link never shows staff screens; a tampered upload is refused without blocking real work; public sign-up arriving at the counter on its own; a 1600×1200 photo uploaded by the admin arrives on a customer's card compressed, marked NEW, and leaves when hidden; card showing live stamps; a visit made offline arriving later; two devices offline + a third joining later all holding the union; staff limits; join asks + downloads a backup first; setup names the failure (wrong key / SQL not run / unreachable); upgrade from the first version keeps every record and the old PIN |

Install the test tools once with `npm install` (the app itself has no dependencies). The browser tests use the installed Microsoft Edge or Chrome.

**Not covered by automated tests:** real delivery through Google's/Apple's push servers to a real phone, and the camera scanner on a real phone. Check those by hand (below).

### Manual checklist (on real phones)
- [ ] Android Chrome: scan the sign-up QR → sign up → "Allow" → the card shows empty stamps.
- [ ] Counter phone: scan that card → **Add customer & record first visit** → the customer's card shows 1 stamp within ~30 s and a notification appears.
- [ ] **Notifications → Send to all** → the Android phone gets "Hello <name>!".
- [ ] iPhone: open the sign-up link in Safari → **Copy my card link** → Share → **Add to Home Screen** → open it, paste the link → **Allow notifications** → send again → it arrives.
- [ ] Turn the counter phone's Wi-Fi off → record a visit → the indicator says "Offline · 1 waiting" → Wi-Fi on → it says "Shared".
- [ ] Second staff phone: scan the pairing QR → sign in → the same customers appear.
- [ ] **Backup** → save → **Restore** that file → a "before-restore" copy downloads first.
