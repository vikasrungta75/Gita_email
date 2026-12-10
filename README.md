# Gita Mail by Ravity

Email replies for **Gita Press, Gorakhpur**: complete, accurate answers from the Gita Press mailboxes
(booksales@, manager@, retailsales@, mumbai@, kalyan@), built on Gmail and Google Workspace.

For every email that needs a reply, Gita Mail:
* has **Claude** read it and sort it into a tab (**Order status / tracking**, **Book order issues**, **Kalyan**,
  **New order — bulk**, **New order — retail / price enquiry**, **International**, **Vendor / business**, **Others**)
  with sub-tags, the language, the books and quantities asked for, order, tracking and Kalyan numbers, and a
  **criticality** (Critical / High / Medium / Low, rising with waiting time against a reply target); emails Claude is
  unsure about go to **Needs review**, and corrections are kept as examples;
* looks up every fact a complete reply needs in the latest uploads and master data — orders and tracking, Kalyan
  dispatches and customers, stock at Gorakhpur and the nearest branch, the book list (Suchi) price, discount, postage,
  bank details with the UPI QR, buy links — and shows the **completeness**;
* has Claude compose the reply from those facts, entirely in Hindi for a Hindi email and in English otherwise, with
  found facts **green** and missing ones **yellow**, and asks a **specific question** for each missing fact (answer it
  on the email, or once for every email as a standing answer);
* puts prices in a **price table** in the email (Book | Quantity | Unit price | Total, then the grand total;
  discount and postage) — prices from the book list, availability only as Available / Currently unavailable, never a
  quotation. Every figure in the table can be changed (quantity, unit price, line total, discount, postage, country,
  parcel weight), then **Saved**, or **Finalised** to lock it. Postage: with any discount, extra at actual cost; with
  no discount, free from ₹1,000 to ₹5,000; abroad, the India Post international tariff by weight;
* lets you attach **standard documents**, give Claude **additional instructions** and **Recompose**, **Send** (30
  seconds to undo) or **Send later**. Nothing is ever sent automatically.

What Claude follows is in **Master data → Skills & Knowledge**: editable skills and knowledge with versions,
pre-filled from the rules and the Gita Press operations, Amazon inventory and Amazon master playbooks (sets and combos,
price change log, India Post postage abroad estimated from book sizes, Amazon listings, SKUs, ASINs and purchase orders), linked to Master data, improved with **Enhance with Claude** and by learning weekly from the replies Gita Press
sent (you approve each change).

## Sections

| Section | What it holds |
| --- | --- |
| **Emails** | The list, and each email side by side: the reply on the left, the original email (as sent, with tables, Hindi and attachments) on the right; tabs for All, the groups, Bulk orders, Open questions, Needs review, Not for reply; search, filters and sorting on every column, saved views, keyboard shortcuts |
| **Customer database** | One row per email address from orders, Kalyan dispatches and email: a **dashboard** of KPIs, every **customer** with filters (Kalyan, Gita Press, both, abroad, number of orders, not yet fulfilled, order queries, stage, value …), tags, notes and do-not-contact, Excel/CSV downloads, and **Targeted marketing**: 16 groups with a proposed English and Hindi message each, audience downloads with the message filled in, and a campaign log |
| **Kalyan customers** | Kept separate, uploaded only: all customers (the complete file), current-year customers, a dashboard for each (new, renewed, came back, lost, retention, payments, subscriptions, tenure) and **Geo spread**: an India map by state with a year slider, state trends, cities and PIN areas; Excel/CSV downloads |
| **Stock** | Branch stock and Gorakhpur main/retail/semi-finished: a dashboard, all the data (search, filter and sort any column, download), and uploads with a check summary and history |
| **Tracking** | Book orders and Kalyan dispatches: dashboards (with maps by state), all the data, and uploads with a check summary and history |
| **Admin → Master data** | A menu with a find box. Skills & Knowledge (with learning from sent replies), Documents (made in the Gita Press style), locations, Others (delivery partners, Kalyan subscription types and dispatch modes, order statuses), bank details, discount, freight, book list (Suchi PDF or Excel), book links, books (combined), sets, prices and postage (55 sets and combos, the price change log, book sizes and weights, Amazon ASINs, the India Post international tariff by weight with a calculator) |
| **Settings** | A menu in two sections, with a find box. **Replies**: Signature and links, Questions and standing answers, Reply targets, AI. **System**: Email actions (read mail, analyse, re-analyse, learn, make documents, start again, delete emails), Organisation (with data protection), Mailboxes, Reading mail (sync window, Kalyan year and columns), Users and access, System status, Audit log |
| **To decide** | My day and Mail Sage, kept as they were |

See **[docs/USER_GUIDE.md](docs/USER_GUIDE.md)**.

## Install

* **Windows desktop** (own PostgreSQL): **[docs/INSTALL_LOCAL_WINDOWS.md](docs/INSTALL_LOCAL_WINDOWS.md)** — `deploy\windows\install.ps1`
* **Google Cloud** (one VM, self-managed PostgreSQL, nginx, HTTPS, nightly backups to Cloud Storage):
  **[docs/INSTALL_CLOUD_GCP.md](docs/INSTALL_CLOUD_GCP.md)** — `deploy/gcp/create-vm.sh`
* Google sign-in and shared mailboxes: **[docs/GOOGLE_WORKSPACE_SETUP.md](docs/GOOGLE_WORKSPACE_SETUP.md)**

Both run the same program: `npm run build` then `npm start` (`server/main.ts`: web app, API, mail sync, analysis,
uploads and the send queue in one Node.js process). Settings come from `.env` ([.env.example](.env.example)).

## Develop

```bash
npm ci
cp .env.example .env         # DATABASE_URL, JWT_SECRET, ENCRYPTION_KEY (npm run keys), ADMIN_EMAIL, ADMIN_PASSWORD
npm run migrate
npm run dev:api              # API and worker on :8888
npm run dev                  # web app on :5173
npm test                     # needs DATABASE_URL to an empty test database (a stand-in answers for Claude)
LIVE_TEST_DATABASE_URL=postgres://…/gitamail_live ANTHROPIC_API_KEY=sk-ant-… npm run test:live   # acceptance checks with the real Claude
npm run typecheck
```

## Stack

React 18, Vite, TanStack Query, ApexCharts and Leaflet (India state outlines: DataMeet, CC BY 2.5 India); Node.js 22 with TypeScript (tsx); PostgreSQL 16 (migrations run on
start); sanitize-html for showing emails safely; pdf.js (and poppler's pdftotext when installed) for the Suchi PDF.
AI: Anthropic Claude (Haiku reads and sorts, Sonnet writes replies; set in Settings → AI or ANTHROPIC_API_KEY in .env).
Without a key emails wait for Claude, unless the rules engine is chosen.
