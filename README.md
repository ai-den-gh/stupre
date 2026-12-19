# stupre

The PLSMS Student Press website: a desktop news site with a no-code admin page at `/admin`. It's built with Node.js, Express and SQLite (built into Node 22+), and needs no outside services to run.

## Running the site

```bash
npm install
npm run seed   # optional: demo staff, stories, a print issue, one account per role
npm run dev    # http://localhost:3000, reloads when files change
npm test       # checks the publishing rules against a throwaway database (also runs on GitHub on every push)
```

Sign in at `/admin/login` with an account's email and the staff password, which starts as **PLSMS**. An admin can change it under Users & site. Seeded accounts (`name@example.edu`): Maya (editor-in-chief), Daniel, Priya and Leo (section editors for News, Opinion and Sports), Ava, Sam and Nora (contributors), and the adviser and web editor (admins). To start over, stop the server and delete `data/`.

**Production settings** (environment variables):

| Variable | What it does |
| --- | --- |
| `NODE_ENV=production` | Requires HTTPS cookies and hides the demo account list on the sign-in page |
| `BASE_URL` | The site's public address, e.g. `https://press.example.org` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional school Google sign-in, alongside or instead of the password. Create an OAuth client in Google Cloud Console with redirect URI `BASE_URL/admin/auth/google/callback` |
| `GOOGLE_ALLOWED_DOMAIN` | Only accept accounts from this domain (can also be set under Users & site) |
| `ADMIN_EMAILS` | Comma-separated emails that get an admin account the first time they sign in |
| `ADMIN_PASSWORD` | Starting staff password on a brand-new site (default `PLSMS`). After that, change it under Users & site |
| `SESSION_SECRET` | Optional; one is generated and saved if left out |
| `SMTP_URL`, `MAIL_FROM` | Send notification emails. Without these, emails are saved and listed under Users & site |
| `DATA_DIR`, `BACKUP_DIR`, `PORT` | Where the database and uploads live (default `data/`), where backups go, and the port |

Two-factor authentication comes from the school's Google accounts, so turn it on there for editors and admins.

**Built in:** scheduled stories publish themselves (checked every 30 seconds). A backup of the database and uploads runs every night after 3 a.m. and keeps 14 days; unchanged photos are shared between backups, so they take little extra space. `npm run backup` runs one now, admins can download one from Users & site, and `npm run restore -- <backup>` restores one on the next restart (see DEPLOY.md). Uploaded photos are resized to 2000 px and compressed to WebP, with a thumbnail. Alt text is required for images.

**Reader extras:** reader polls (made under Polls in the admin; the newest open poll is on the homepage, and one linked to a story shows under it), emoji reactions at the end of each story, daily streaks for the games, and a dark-mode switch in the header. Readers don't sign in: a cookie allows one vote per poll and one reaction per story.

**Putting it online:** see [DEPLOY.md](DEPLOY.md) for hosting (Render, Docker, or Vercel with a Turso database and Vercel Blob for uploads), Google sign-in, email, backups, and importing an old archive with `npm run import`. Staff instructions are built into the admin under **How to publish**.

**Code map:** `src/server.js` (app), `src/routes/public.js` (reader pages), `src/routes/admin*.js` (admin), `src/permissions.js` (who can do what), `src/stories.js` (workflow, homepage layout), `views/` (EJS templates), `public/` (CSS and browser JS).

---

# Student newspaper website design doc

December 17, 2026

## Overview

The site is a desktop news site for the student paper. It comes with a password-protected admin page where staff write, edit, schedule and arrange everything readers see, with no code needed.

**Goals**

- Readers can see the latest stories at a glance on a laptop or desktop screen.
- Any staff writer can publish a draft. Only editors can make it live.
- Editors control the homepage (lead story, featured stories, section order) from the admin page.
- Every story credits its writer, photographer and editor, and keeps a record of corrections.

**Not in version 1**

- Phone and tablet layouts. The site is designed for screens 1024 px wide and up.
- Paywalls, subscriptions or ads.
- Reader accounts. Reader comments are off at launch (see open questions).

## Users and roles

The site has one kind of public visitor and four admin roles. Each admin role can also do everything the roles above it can do.

| Role | Who | Can do |
| --- | --- | --- |
| Reader | Students, parents, faculty, alumni | Read, search, share, sign up for the newsletter, send a tip |
| Contributor | Staff writers, photographers | Create and edit their own drafts, upload media, submit drafts for review |
| Section editor | News, Opinion, Sports, Arts editors | Edit, approve and publish any story in their section, schedule posts |
| Editor-in-chief | 1 to 2 students | Publish anywhere, run the homepage layout, issue corrections, manage staff profiles |
| Admin | Faculty adviser, web editor | Add and remove users, change roles, edit site settings and navigation |

## Site map

```
Home
├── News ─────────── story pages
├── Opinion ──────── story pages (labeled "Opinion")
├── Sports ───────── story pages
├── Arts & Culture ─ story pages
├── Features ─────── story pages
├── Multimedia (photo galleries, video)
├── Print archive (issue PDFs)
├── Games (news quiz, word search, mini crossword)
├── Staff ────────── author pages
├── About
├── Contact / Send a tip or letter
├── Corrections policy
└── Search

/admin  (sign-in required)
├── Dashboard
├── Stories ──────── story editor
├── Homepage editor
├── Media library
├── Sections
├── Print issues
├── Pages
├── Staff
├── Inbox (tips and letters)
└── Users and settings
```

## Public page layouts

Every public page uses the same header and footer. Pages sit on a 12-column grid with content up to 1280 px wide, centered, and white margins on wider screens. The smallest supported width is 1024 px.

**Shared header and footer**

- Header: a centered masthead logo, with a full row of section links underneath, plus search and a "Send a tip" button on the right. An optional breaking-news banner can sit above it.
- Footer: four columns: About/Staff/Contact, Sections, Corrections policy and newsletter signup, social links. The bottom line reads "Student-run since ____".

### Homepage

Editors decide what goes where on the homepage, so it isn't just sorted by date. They set every slot from the admin homepage editor.

```
┌──────────────────────────────────────────────────────────────┐
│ [Breaking-news banner — optional]                            │
├──────────────────────────────────────────────────────────────┤
│                     THE PAPER NAME (logo)          🔍  [Tip] │
│     News   Opinion   Sports   Arts & Culture   Features      │
├────────────────────────────────────────┬─────────────────────┤
│                                        │ Top story 2         │
│   LEAD STORY (8 columns)               │ Top story 3         │
│   big photo, headline, dek, byline     │ Top story 4         │
├────────────────────────────────────────┼─────────────────────┤
│ NEWS     [card] [card] [card]          │ Most read this week │
│ OPINION  [card] [card] [card]          │ Latest print issue  │
│ SPORTS   [card] [card] [card]          │ Newsletter signup   │
│ ARTS     [card] [card] [card]          │ (4 columns)         │
├────────────────────────────────────────┴─────────────────────┤
│ MULTIMEDIA  [gallery] [video] [gallery] [video]              │
├──────────────────────────────────────────────────────────────┤
│ Footer                                                       │
└──────────────────────────────────────────────────────────────┘
```

1. **Lead story:** 8 columns wide, with a large photo, headline, dek (one-line summary) and byline.
2. **Top stories:** 3 to 4 headline cards in the 4 columns to the right of the lead.
3. **Section rows:** one row per section showing its 3 newest stories. Editors choose the order of the rows.
4. **Right sidebar:** most read this week, the latest print issue cover with a PDF link, and newsletter signup.
5. **Multimedia strip:** a full-width row of photo galleries and videos.

### Section page

- The section name and a one-line description that editors can change.
- An optional pinned story across the top, then a 3-column grid of story cards from newest to oldest: thumbnail, headline, dek, byline, date.
- Right sidebar: most read in this section.
- Numbered pages at the bottom, 12 stories per page.

### Article page

- Section label, headline, dek, byline linked to each author's profile, publish date and "Updated" date.
- A featured image across the full content width, with caption and photo credit.
- Body text at 18 to 20 px in a 680 px reading column, with inline images, pull quotes and embeds.
- Right sidebar: author box, share buttons and most read.
- Opinion pieces have a clear "Opinion" label and show the writer's role (columnist, guest, editorial board).
- At the end of the story: correction notes, tags, and 3 related stories from the same section.

### Staff and author pages

- Staff page: the masthead as a grid grouped by role (editors, writers, photographers, adviser), each person with a photo, name, title and grad year.
- Author page: photo, short bio, contact email (optional), and every story they've written.

### Other pages

About, Contact, Corrections policy, Submit a tip or letter (form), Print archive (a grid of issue covers that link to PDFs), Games (staff-made puzzles: a news quiz on recent stories, a word search and a mini crossword; progress is saved in the reader's browser, and the homepage sidebar links the latest three), Search results, 404.

## Visual design direction

The site should look like a printed newspaper: serif headlines, clean sans-serif interface text, plenty of white space, and big photos.

- **Type:** a serif for headlines and body text (for example Source Serif or Newsreader), and a sans-serif for labels, bylines and navigation (for example Inter). All of these are free Google Fonts.
- **Color:** near-black text on white, plus one school accent color for links, section labels and the breaking-news banner. Opinion gets its own muted tint so readers can tell it apart from news.
- **Nameplate:** the paper's masthead logo, centered at the top like a print front page.
- **Images:** 3:2 crop for cards and 16:9 for the lead. Captions and photo credits are always shown.
- **Accessibility:** WCAG 2.1 AA color contrast, required alt text on upload, full keyboard navigation.

## Admin page

The admin page is at `/admin` and needs a school Google sign-in. From there, staff can change every piece of content on the public site without code. It has a sidebar on the left and a work area on the right, and what each person sees depends on their role.

```
┌──────────────┬───────────────────────────────────────────────┐
│ PAPER ADMIN  │  Dashboard                        [+ New story]│
│              ├───────────────────────────────────────────────┤
│ Dashboard    │  My drafts (3)          Waiting for review (5) │
│ Stories      │  ─ Budget vote…         ─ Homecoming recap…    │
│ Homepage     │  ─ Coach profile…       ─ Op-ed: phones…       │
│ Media        │                                               │
│ Sections     │  Scheduled (2)          Most read today       │
│ Print issues │  ─ Fri 7am: Play…       1. Teacher strike…     │
│ Pages        │                         2. Finals schedule…    │
│ Staff        │                                               │
│ Inbox (4)    │                                               │
│ Users & site │                                               │
└──────────────┴───────────────────────────────────────────────┘
```

### Admin screens

| Screen | What it edits | Who uses it |
| --- | --- | --- |
| Dashboard | Doesn't edit anything; shows my drafts, stories waiting for review, scheduled posts and today's most-read stories | Everyone |
| Stories | A list of all stories, filterable by status, section and author; create, edit, delete | Everyone (contributors see only their own) |
| Story editor | Headline, dek, body, featured image, section, tags, authors, publish time, SEO title | Everyone |
| Homepage editor | Lead story, top-story slots, section row order, breaking-news banner | Editor-in-chief |
| Media library | Photos, videos and PDFs, with alt text, captions and credits | Everyone |
| Sections | Section names, descriptions, colors, menu order, pinned story | Editor-in-chief |
| Print issues | Issue PDF and cover upload, issue date and number | Editor-in-chief |
| Pages | About, Contact, Corrections policy and other fixed pages | Editor-in-chief |
| Staff | Staff profiles shown on the masthead and author pages | Editor-in-chief |
| Inbox | Tips and letters to the editor sent in through the site | Editors |
| Games | News quizzes, word searches and mini crosswords: write, preview, publish, unpublish. A puzzle with mistakes can be saved as a draft but not published | Editors |
| Users and settings | Accounts, roles, site name, logo, footer, social links, navigation menu | Admin |

### Story editor

- A block editor that works like Google Docs: paragraphs, headings, images, pull quotes and embeds (YouTube, Instagram, X, Google Maps).
- A panel on the right for status, section, tags, authors (more than one allowed), featured image and publish date and time.
- Buttons depend on role. Contributors see **Save draft** and **Submit for review**. Editors also get **Request changes**, **Schedule** and **Publish**.
- **Preview** opens the story in a new tab exactly as readers will see it.
- Autosave every 10 seconds, plus a full revision history you can restore from.
- Editors can leave inline comments for the writer, and these never show on the public site.
- Editing a story after it's published adds an "Updated" timestamp. An **Add correction** button adds a dated correction note at the bottom.

### Homepage editor

- Shows a live mini version of the homepage. Editors search published stories and drag them into the lead and top-story slots.
- Section rows can be dragged up or down to change the order, or hidden.
- Breaking-news banner: text, link, color, and an expiry time so it takes itself down.
- Changes are saved as a draft layout until someone clicks **Publish layout**.

## Content model

The site is built from these records, and all of them can be edited from the admin page.

| Record | Key fields |
| --- | --- |
| Story | title, slug, dek, body (blocks), section, tags, authors, featured image, status, publish_at, updated_at, corrections[], is_opinion, seo_title, seo_description |
| Section | name, slug, description, accent color, nav order, pinned story |
| Person | name, title, masthead role, grad year, bio, photo, email (optional), active/alumni |
| Media | file, type, alt text, caption, credit (Person), uploaded_by |
| Print issue | volume, number, date, cover image, PDF |
| Page | title, slug, body |
| Homepage layout | lead story, top stories[], section row order, banner (text, link, expires_at) |
| Tip / letter | name (optional), email (optional), message, type, received_at, handled |
| User | Google account, role, linked Person, sections they edit |
| Site settings | site name, logo, footer text, social links, menus |

## Editorial workflow and permissions

Readers never see a story until an editor approves it. The admin page enforces this, so nobody has to remember the rule.

```
 Contributor                     Editor
 ───────────                     ──────
 Draft ──► Submit for review ──► In review ──┬──► Publish now ──► Published
   ▲                                         ├──► Schedule ─────► Scheduled ─► Published
   │                                         └──► Request changes
   └──────────── Changes requested ◄─────────┘

 Published ──► Unpublish ──► Unpublished (hidden, still saved)
```

- Every status change is logged with who made it and when.
- Contributors get an email when an editor requests changes or publishes their story.
- Unpublishing hides a story but keeps it in the admin page. Only the admin role can delete a story permanently.
- By default the adviser manages accounts and gives advice but doesn't publish, which keeps editorial control with students. Whether the adviser should be able to publish is listed under open questions.
- When staff graduate, their accounts change to "alumni." They lose admin access, but their bylines and author pages stay up.

## Technical approach

I recommend using an existing content management system (CMS) rather than building the admin page from scratch. Student staff change every year, so the paper needs a tool that keeps working without a developer.

| Option | What it is | Cost | Best if |
| --- | --- | --- | --- |
| WordPress + a news theme | A proven newspaper CMS that many student papers use; the admin page and roles are built in | Hosting about $5 to $25/month, or free through a student press host | You want it running this semester with little coding |
| Headless CMS (Sanity, Strapi or Payload) + Next.js site | A custom front end, with an admin page set up to match this doc | Free tiers usually cover a student paper; Vercel or Netlify hosting is free | You have a student developer who can maintain code |
| Fully custom build | Your own database, API and admin page | Lowest software cost, highest time cost | It's a class project for learning web development |

Whichever option you pick, the site should:

- Use school Google accounts to sign in (no shared passwords), with two-factor authentication turned on for editors and the admin.
- Resize and compress images automatically.
- Back up the database and media every night.
- Run on the paper's own domain name, over HTTPS.
- Track page views with a privacy-friendly tool such as Plausible, or Google Analytics with IP anonymization.

Prices and free tiers change often, so check current costs before you decide.

## Milestones

There are four phases. Dates aren't set yet.

1. **Decide:** answer the open questions below, pick a technical option, buy the domain.
2. **Build the admin side first:** roles, story editor, media library and the review workflow. Staff can start entering real stories.
3. **Build the public site:** homepage, section, article, staff and fixed pages, then the homepage editor.
4. **Launch:** move over old stories (if there are any), train staff in one session, write a one-page "how to publish" guide, and go live.

## Open questions

- [x] What are the paper's name, domain and school accent color? **PLSMS Student Press**; accent stays dark red (#9b1c1c). Domain still to be chosen.
- [x] Which sections does the paper run? **News, Opinion, Sports, Arts & Culture, Features.**
- [x] Should readers be able to comment? **No.** Readers send letters to the editor through the contact form instead.
- [ ] Can the faculty adviser publish, or only advise? (Off by default; a setting under Users & site.)
- [x] How do staff sign in? **Their email plus one shared staff password** (starts as PLSMS; change it under Users & site).
- [ ] Is there an existing site or archive of old stories to move over?
- [ ] Who will run the site after the current web editor graduates?
- [ ] Does the school require approval or have policies the site must follow before launch?