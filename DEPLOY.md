# Putting the site online

This guide is for the faculty adviser or the student web editor. It takes about an hour, and you don't need to write any code. You'll need:

- Admin access to this GitHub repository
- Optional: someone who can create a Google Cloud project with a school Google account, for Google sign-in. In many schools, that means the IT department.
- A web address (domain), such as `press.yourschool.org`. Ask your school's IT department for a subdomain, or buy one.
- Around $7 to $25 a month for hosting. Prices change, so check before you sign up.

## 1. Set up Google sign-in (recommended)

Out of the box, staff sign in with their school email and one shared staff password, which starts as `PLSMS`. That works, but anyone who learns the password can sign in as any account. Google sign-in is safer: each person uses their own school account, with that account's two-factor authentication. Once it works, you can turn the shared password off under **Users & site**.

You can skip this step and come back to it later.

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in with a school account.
2. Create a project named "Student Press website".
3. Open **APIs & Services → OAuth consent screen**. Choose **Internal**, which limits sign-in to your school's accounts, then fill in the app name and a contact email.
4. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**.
   - Application type: **Web application**
   - Authorized redirect URI: `https://YOUR-DOMAIN/admin/auth/google/callback`
5. Copy the **Client ID** and **Client secret**. You'll paste them in step 3.

If you see "Internal" greyed out, your school's Google admin has to create the project, or approve it.

## 2. Set up email (optional, but recommended)

The site emails writers when an editor publishes their story or asks for changes. Without email settings, those messages are saved under **Users & site → Recent notification emails** but not sent.

You need an SMTP address in this form: `smtps://USERNAME:PASSWORD@SMTP-SERVER:465`

- **School Google Workspace:** ask IT to set up the SMTP relay, or use a staff account with an app password: `smtps://press@yourschool.org:APP-PASSWORD@smtp.gmail.com:465`
- **An email service** such as Postmark, Mailgun or Amazon SES. These give you the server, username and password.

## 3. Put the site online

### Option A: Render (easiest)

1. Create an account at [render.com](https://render.com) and connect GitHub.
2. Choose **New → Blueprint**, then pick this repository. Render reads `render.yaml`.
3. Fill in the values it asks for:

   | Setting | Value |
   | --- | --- |
   | `BASE_URL` | `https://YOUR-DOMAIN` |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From step 1, or leave blank |
   | `GOOGLE_ALLOWED_DOMAIN` | Your school's email domain, e.g. `yourschool.org` |
   | `ADMIN_EMAILS` | The adviser's and web editor's school emails, separated by commas |
   | `ADMIN_PASSWORD` | The starting staff password. Change it after the first sign-in |
   | `SMTP_URL`, `MAIL_FROM` | From step 2, e.g. `MAIL_FROM=PLSMS Student Press <press@yourschool.org>` |

4. Click **Apply**. The first build takes a few minutes.
5. Under **Settings → Custom Domains**, add your domain and create the DNS record Render shows you. HTTPS is set up for you.

The blueprint uses a paid plan, because the database and photos need a disk that survives restarts.

### Option B: Any server that runs Docker

```bash
docker build -t plsms-press .
docker run -d --name press --restart unless-stopped -p 127.0.0.1:3000:3000 \
  -v press-data:/data \
  -e BASE_URL=https://YOUR-DOMAIN \
  -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... \
  -e GOOGLE_ALLOWED_DOMAIN=yourschool.org \
  -e ADMIN_EMAILS=adviser@yourschool.org \
  -e SMTP_URL=... -e MAIL_FROM=... \
  plsms-press
```

Put a web server that handles HTTPS in front of it, such as Caddy (`press.yourschool.org { reverse_proxy localhost:3000 }`). The `127.0.0.1:` part matters: it lets only that web server reach the site, so visitors can't go around HTTPS or fake their address to dodge the sign-in limits. Everything the site stores is in the `press-data` volume.

### Option C: Vercel

Vercel doesn't keep files between requests, so on Vercel the site keeps its database in **Turso** (a hosted database that works like the one the site uses on its own) and its photos, videos and PDFs in **Vercel Blob**. Both connect from inside Vercel.

1. Create an account at [vercel.com](https://vercel.com) and import this GitHub repository. Leave the build settings as they are: `vercel.json` sets them.
2. In the project, open **Storage**:
   - **Create a database → Turso.** Connect it to the project. This adds `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for you.
   - **Create → Blob.** Connect it to the project. This adds `BLOB_READ_WRITE_TOKEN`.
3. Under **Settings → Environment Variables**, add the same values as in the Render table above (`BASE_URL`, `ADMIN_EMAILS`, `ADMIN_PASSWORD`, and Google and email if you set them up). Also add `CRON_SECRET` set to any long random text: it stops strangers from triggering the scheduled-publishing check.
4. **Redeploy** so the new settings take effect. The first visit sets up the empty database: sections, pages, and accounts for the `ADMIN_EMAILS`.
5. Under **Settings → Domains**, add your domain and create the DNS record Vercel shows you.

If the site shows **“This site isn’t connected to its database yet”**, it explains what's missing: usually the Turso database isn't connected to the project, or it was connected after the last deploy and needs a redeploy. If you gave the settings a prefix when connecting a store, that's fine: the site finds them anyway.

Things that work differently on Vercel:

- **Scheduled stories** go live as soon as anyone visits the site after the scheduled time. A daily check in `vercel.json` catches stories nobody has visited for. On a paid plan you can make that check more frequent, for example every 10 minutes (`*/10 * * * *`).
- **Big uploads** go straight from the staff member's browser to Vercel Blob, because Vercel refuses any request over 4.5 MB. Photos are shrunk in the browser first. Nothing changes for staff.
- **Backups:** the nightly backups described below don't run on Vercel. Turso keeps its own history of the database: check your Turso plan for how far back you can restore. **Download a backup now** still works, but on Vercel the file holds only the database. The photos, videos and PDFs stay in Vercel Blob, which isn't part of the download.
- **Cost:** Vercel's free Hobby plan is for non-commercial use only. If the paper sells ads or takes payments, it needs the Pro plan. Turso and Blob have free tiers that should cover a school paper. Check current prices and limits before you sign up.

## 4. First sign-in

1. Go to `https://YOUR-DOMAIN/admin` and sign in with an email from `ADMIN_EMAILS` and the password `PLSMS` (or your `ADMIN_PASSWORD`). You become an admin.
2. **Right away**, set a new, longer staff password under **Users & site → Staff password**, and share it only with staff.
3. Under **Users & site**:
   - Set the site name, the "Student-run since" year, the accent color and the logo.
   - Add each staff member's school email and role. Tick the sections each section editor runs.
   - Leave **Admins can publish** off unless the paper decides otherwise.
4. Under **Sections**, rename, add or remove sections to match the paper.
5. Under **Pages**, edit About, Contact and the Corrections policy.
6. Have editors read **How to publish** in the admin sidebar.

## 5. Bring over old stories (if any)

From a WordPress site, use **Tools → Export → Posts** to download an `.xml` file. From anything else, make a spreadsheet with the columns described at the top of `scripts/import.js` and save it as CSV.

Run the import on the server. On Render, use the service's **Shell** tab.

```bash
# Try it first without changing anything:
node scripts/import.js wordpress export.xml --dry-run --section-map "Campus News=news,Op-Ed=opinion"
# Then for real, copying photos from the old site:
node scripts/import.js wordpress export.xml --download-images --section-map "Campus News=news,Op-Ed=opinion"
```

Stories keep their original dates, bylines, sections, tags and web addresses (as `/section/old-address`). Running the import twice is safe, because stories already there are skipped. Old writers who aren't on staff are added as alumni.

## Backups

(On Vercel, see the notes under Option C: the nightly backups don't run there.)

The site backs itself up every night after 3 a.m. and keeps the last 14 days in `/data/backups/`. Each backup holds the database (stories, accounts, settings, tips) and every uploaded file. Photos that haven't changed are shared between nightly backups, so 14 days of backups take about as much space as one copy of your photos plus what's new.

Those backups sit on the same disk as the site, so they won't survive the disk itself failing. **Once a month, an admin should go to Users & site → Backups → Download a backup now** and keep the file somewhere else, such as a school drive. The file includes staff emails and tips, so store it privately.

### Restoring

Restoring takes two steps. The first only prepares the backup, so it's safe while the site is running. The second is a restart, which swaps the backup in. Nothing is deleted: the data it replaces is set aside in `/data/backups/before-restore-<time>/`.

**From a nightly backup** (for example, after someone deleted the wrong thing yesterday):

- Render: open your service's **Shell** and run `npm run restore -- /data/backups/2026-12-17` (use the date you want; `ls /data/backups` lists them). Then press **Manual Deploy → Restart service**.
- Docker: `docker exec press npm run restore -- /data/backups/2026-12-17`, then `docker restart press`.

**From a downloaded backup file** (for example, after losing the server):

- Docker: `docker cp plsms-student-press-backup-2026-12-17.tar.gz press:/data/`, then `docker exec press npm run restore -- /data/plsms-student-press-backup-2026-12-17.tar.gz`, then `docker restart press`.
- Render: the Shell can't receive uploads. Put the file on the new server through any download link you control, for example `curl -L -o /data/backup.tar.gz "<link>"`. Then run `npm run restore -- /data/backup.tar.gz` and restart. Or ask a developer to help.

The restore command checks that the backup is complete and undamaged before changing anything. After the restart, the logs show a line starting `[restore]`. Sign in and check the newest stories are there. Once you're happy, you can delete the `before-restore-…` folder.

Don't restore by copying `paper.db` over by hand. The database keeps recent changes in side files (`paper.db-wal`, `paper.db-shm`), and mixing those with a different database can lose data.

## Moving to another tool

If the paper ever switches to something else, nothing is locked in. Under **Users & site → Export**:

- **WordPress file (.xml):** every story with its headline, summary, byline, section, tags, date, web address and corrections. In WordPress, go to **Tools → Import → WordPress**, pick the file, and tick **Download and import file attachments** to copy the photos.
- **All content (.json):** stories, pages, staff, sections, print issues and media details, for any other tool or a programmer.

The site must still be online while you import, because the photos are copied from it.

## Handing over each year

Before the web editor graduates:

- [ ] Give the next web editor admin under **Users & site**, and access to the hosting account and the Google Cloud project.
- [ ] Set graduating staff to **Alumni** under **Staff**. Their bylines stay up, but they can't sign in.
- [ ] Change the staff password, since graduating staff know it.
- [ ] Download a backup to a school drive.
- [ ] Make sure the adviser can sign in to the hosting account and pay the bill.

## Checking that it's working

- `https://YOUR-DOMAIN/healthz` should show `{"ok":true}`.
- The hosting logs list any missing settings at startup. They start with `[config] Missing`.
- A log line starting `[security]` means someone made 50 wrong password guesses in 15 minutes, and password sign-in paused for 15 minutes. Change the staff password under **Users & site** afterwards.
