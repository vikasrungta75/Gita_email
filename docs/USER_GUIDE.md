# Gita Mail user guide

## Emails

**Tabs.** All · Order status / tracking · Book order issues · Kalyan · New order — bulk · New order — retail / price
enquiry · International · Vendor / business (not a customer) · Others · Bulk orders · Open questions · Needs review ·
Not for reply. Claude puts each email in its tab. A bulk order needs an explicit request to buy books in quantity;
banks, printers, advertisers and other businesses offering their services are Vendor / business; "where is my order"
is Order status / tracking. A request for free books is a New order — retail with the sub-tag *Free books requested*.

**Needs review.** Emails Claude was not sure about, with its reason. Open one and either select **Claude is right** or
choose the right tab at the top: the correction is kept and given to Claude as an example for similar emails. Every
email shows what Claude read (tab, how sure, language) and **Why?** for its reasoning.

An email appears here only after Claude has analysed it;
until then it is not shown at all (Settings → AI shows how many are waiting). The number on a tab is how many emails still need a reply.

**The list.** Criticality, sender, subject, group and sub-tag, mailbox, completeness, reply status, received and waiting
time. Select a heading to sort (again to reverse). Filters: reply status (Ready to send, Pending information, Sending,
Sent), criticality, sub-tag, mailbox, completeness, with attachments. Search finds senders, subjects, the email text,
order numbers, Kalyan customer numbers and book codes. Save the current filters as a **saved view** (bookmark icon).
The same email sent to two mailboxes appears once, with both mailboxes.

**An email** opens side by side: the reply on the left (editable), the original email and the whole thread on the
right (read-only), each scrolling on its own. The original is shown as it was sent — tables, Hindi, formatting —
safely: scripts are removed and pictures from the web (which can track opening) are shown only when you select
**Show images**. Attachments are chips: PDFs and pictures open in a preview, other files download. **✕** (or `Esc`)
goes back to the list where you were, with your filters. On a narrow screen the two sides are tabs (Reply / Original
email). Keyboard: `j`/`k` or arrows to move, `Enter` to open, `/` to search.

**On each email:**
1. **Questions** at the top: one for each fact Gita Mail could not find, for example "Order not found — type the order
   number", "Price of code 1234", "International shipping cost to this country". Type the answer and select **Add
   answers to the reply**. Tick **for all emails** to keep the answer as a *standing answer*: every email with the same
   question is completed with it. Order numbers, Kalyan numbers, book codes (`6 x 10, 1388 x 2`) and places are looked up
   again when typed.
2. **Facts**: green chips found, yellow chips missing.
3. **The price table** (new orders and international): each book, quantity, unit price, line total and availability
   (Available / Currently unavailable — never a number of copies). **Every figure can be changed**: the quantity, the
   unit price or the line total (a hand price is marked *set by hand* with the book-list price beside it), the discount
   (by the slabs, a percentage or an amount), the postage (by the rules, an amount, free, or at actual cost) and, abroad,
   the country and the weighed parcel. Add a book by code or title (Hindi or English) or remove one. Nothing changes
   the reply until you press **Save**. **Finalise** saves and locks the table: the reply uses it exactly as it is, and
   prices do not move if the book list or price log changes; **Reopen to change** unlocks it. A quantity the reader did
   not give is 1 and marked *not stated*. **From the email** goes back to what the reader asked for and clears hand
   prices. **Read codes into the price table** reads an attached order list (Excel, CSV or PDF).
   **Postage rules** (Master data → Freight charges): whenever a discount is given, postage is **extra, at actual
   cost** — the table and the email say so and the grand total is for the books; with no discount, an order above
   ₹1,000 and below ₹5,000 ships **free**; up to ₹1,000 the slabs apply; from ₹5,000 with no discount, at actual cost.
   Abroad, the India Post charge for the country and weight is always added.
4. **The reply**: written by Claude from the facts, entirely in Hindi when the reader wrote in Hindi, otherwise in
   English; found facts green, missing ones yellow; the price table appears where it goes in the email. A request
   for free books always gets: *"Gita Press does not have a policy of providing books free of charge for
   distribution. Our books are available at very affordable prices."* (or the Hindi wording). Purchase replies end
   with the website and Amazon links (Settings → Replies → Signature and links). Claude's text is checked — every fact, question,
   figure and the table kept, the right language, no quotation wording, no stock counts — and if it fails, the
   reply built from the records is shown with the reason.
   **Attach documents** adds standard PDFs (Settings → Documents) as chips; Claude may suggest one, shown as
   *Claude suggests: + …* — nothing is attached until you choose it. **Additional instructions or content for the
   reply**: type what Claude should add or do, then **Recompose**; the text stays in the box. **Edit text** to change
   it by hand. **Send** is possible
   when nothing is yellow: it waits 30 seconds with **Undo**, then sends from the mailbox the email came to, in the same
   thread. **Send later** picks a date and time (it can be cancelled until then). **Preview as sent** shows the email
   with the signature and logo.
5. **The mail trail**: every email in the thread, newest first — the reader's emails, Gita Press replies (also those
   just sent from Gita Mail) and internal notes, with their attachments. The email being answered is marked
   **Replying to this**; long emails are folded, and the quoted text of earlier emails can be shown.

Change the group, sub-tag or criticality from the drop-downs at the top: your choice is kept. **Not for reply** moves an
email out of the way (automated, internal and supplier mail go there by themselves).

**What replies contain.**
* Order issues: order number, date, amount, status, delivery partner, tracking number and the partner's tracking site.
* Kalyan: customer number, subscription, last dispatch (issues, date, mode), registered post number with the India Post
  link or "ordinary post has no tracking number"; membership status, last payment and receipt from the current-year file.
* New orders: the price table (book value, discount for bulk only, postage, amount to pay), each book Available or
  Currently unavailable at Gorakhpur (main and retail stock), "also available at our X branch" when the reader's city
  has a branch with the book, the ordering links and bank details.
* International: the price table, international shipping, bank details with SWIFT.

**Criticality.** Each group or sub-tag starts at a level (Settings → Replies → Reply targets); waiting longer than the reply target
(working days) makes it High, longer than twice the target Critical. Money taken but books not received is Critical.

## Bulk orders

Every New order — bulk email has a request with a **stage**: Request received → In preparation → Prices sent →
Confirmed → Payment received → Dispatched → Closed (the stage is also at the top of its price table). The tab lists them
with search, stage filters and sorting. Sending a reply with the price table moves it to Prices sent. Gita Press does
not send quotations: prices go in the price table inside the email.

## Customer database (everyone, by email)

One row per **email address** (the key), built from book orders, Kalyan dispatches (the Kalyan tracking file has
email; Kalyan subscribers found through the same mobile number count too) and every email from a reader (not
automated mail, staff or vendors). It is brought up to date every few hours when opened, or at once with **Update now**.

* **Dashboard**: customers, Gita Press / Kalyan / both, abroad, not yet fulfilled, buyers, repeat purchase rate, sales,
  value per buyer, active in 90 days, at risk and lapsed, order queries and issues, enquiry → order conversion, Kalyan
  renewals due, bulk buyers, do not contact; charts of who they are, how many times they ordered, new buyers and writers
  by month, stage, value tier, a recency × frequency grid, states, what they wrote about, books asked about, countries,
  language. Select any figure to see the people behind it.
* **Customers**: search (email, name, mobile, city, PIN, Kalyan number) and filter by Kalyan customer, Gita Press
  customer, both, abroad, how many orders (min–max), not yet fulfilled (orders not shipped, confirmed bulk orders not
  dispatched, open order queries), had an order query, reported an issue, stage, value tier, language, state, city,
  country, source, Kalyan type and renewal, bulk, mobile known, tag, marketing group, last-order dates, spend. Sort any
  column; download Excel or CSV. Select a person for everything known (orders, emails, Kalyan) and to add **tags**,
  **notes** and **do not contact**.
* **Targeted marketing**: 16 groups (Kalyan readers who have not bought books, book buyers without Kalyan, devoted
  readers, renewals due, lapsed Kalyan, loyal buyers, one-time buyers, lapsed buyers, readers abroad, bulk buyers and
  institutions, enquired but not ordered, issue recovery, orders not yet fulfilled, free-book requests, Hindi readers,
  high value), each with who, why, goal, timing, channel and a proposed message in English and Hindi (editable, with
  fill-ins {name} {orders} {kalyan_no} {books} {city}). **Download** gives one row per person with the message already
  filled in (Hindi for readers who write in Hindi); **Copy addresses** for Bcc; **Record campaign** logs who it went to.
  People marked *do not contact* are always left out. Gita Mail never sends marketing mail itself.

## Kalyan customers (uploaded, kept separate)

* **All customers**: upload the complete customer file (CustNo …). Only the useful columns are kept (Settings → System → Reading mail).
* **Current year customers**: upload the current-year file (Duration, No, Name, Address, Location, State, Country, Post
  code, then receipt number and payment date). The year comes from the latest payment date; change it before confirming.
* Uploads only add and update; net new customers in a current-year upload are added to all customers too.
* **Dashboard**, for **All customers** or **Current year customers** and any year:
  * Current year: active (with the change on the year before), new, renewed, came back, lost, retention, payments in the
    last month; readers each year (new, renewed, came back, and lost below the line); retention by year; payments by
    month against the same month a year earlier; subscription mix by year; the year by subscription and dispatch mode.
  * All customers: total, live and inactive, life members, 5-year and 1-year, registered this year, outside India, balance
    due; registrations by year; length of membership; dispatch mode; why customers are inactive.
  * Definitions: *new* = first year ever; *renewed* = also active the year before; *came back* = not the year before but
    earlier; *lost* = active the year before, not this year; *retention* = renewed ÷ active the year before.
* **Geo spread**: India by state for All customers (customers, registered in a year, life members, inactive %) or Current
  year customers (active, new, renewed, lost, growth on the year before, retention). The year slider and **Play** step
  through the years. Select a state on the map or in the ranked list (with the change on the year before) to see its
  trend by year, top cities and top PIN areas, and **Open the customers**. Customers outside India are listed by country.
  The state comes from the PIN code where there is one. Jammu & Kashmir and Ladakh are one shape on the map; the hover
  shows each. State outlines: DataMeet, CC BY 2.5 India.
* Select any figure or row to open the customer list behind it; download any list as Excel or CSV.

## Full-data tables (Stock, Tracking, Book list, Book links)

Every **All data** view is the same table: search; select a column heading to sort (again to reverse); a filter on any
column (the values with counts) and **Ranges** for numbers and dates; **Columns** to show or hide columns; totals of the
number columns; **Excel** and **CSV** download exactly what is filtered. The filters are part of the address, so a view
can be bookmarked or shared, and dashboards open it already filtered.

## Stock

**Branch stock** and **Main, retail and semi-finished (Gorakhpur)**, each with:
* **Dashboard**: titles and copies in stock, stock value, copies out in the period, stock date; stock by branch (and a map
  of branch stock by state) or main / retail / semi-finished; books moving most; books that may run out (less stock than
  went out in the period); best sellers with no stock at Gorakhpur (with copies being made); by language and size;
  Suchi titles not in stock and codes in stock but not in the Suchi.
* **All data**: the latest stock of every location, one row per godown and book.
* **Upload and history**: the Tally Stock Summary; a check summary first; every upload and its original file.

**All stock uploads** lists every stock upload.

## Tracking

**Book orders** and **Kalyan tracking**, each with:
* **Book orders dashboard** (last 7, 30, 90 days, a year or all): orders, order value, average order, buyers and repeat
  buyers, orders not marked delivered and how long ago they were placed, damaged tracking numbers; orders by day, week or
  month; a map of orders (or value) by state from the delivery PIN code; top states and cities; status, delivery partner,
  payment, site, order value and day of the week.
* **Kalyan tracking dashboard**: dispatches, readers, share sent by registered post, the latest issue, readers in the
  previous issue not (yet) in the latest; dispatches by issue and by day (registered and ordinary); a map of readers (or
  registered %) by state; states, cities and subscriptions.
* **All data** and **Upload and history** as for stock. Each upload shows a check summary and is applied only when you
  select **Confirm**. Replies always use the latest data.

## Master data

Locations · Others (delivery partners and tracking sites, Kalyan subscription types and prices, dispatch modes, order
statuses, state spellings) · Bank details (admin only, audited) with the payment QR · Discount details · Freight charges ·
Book list (Suchi: the PDF or the Excel version; check summary first) · Book links (gitapress.org and Amazon) · Books
(combined): one row per code with both, editable; a price or size edited here is kept when the next Suchi is uploaded ·
Sets only (below).

**Freight charges** has two parts: **Domestic** — postage within India by book value, the free-postage band and the
"with any discount, postage is extra at actuals" rule; and **International** — the GST and packing for postage abroad and
the **India Post postage abroad** tariff (calculator and per-country bands), which moved here from the old "Sets, prices
and postage" page.

**Book list (Suchi)** and **Book links** each have a **Dashboard**, **All data** and **Upload and history**:
* Suchi: titles, sets, best sellers, typical price, titles in and out of stock at Gorakhpur, titles with an online link;
  by size, language, price, pages and set; best sellers with no stock.
* Book links: gitapress.org and Amazon coverage, books with no link, by language; best sellers with no online link. The
  links open from the table.

**Sets only** (from the Gita Press operations playbook; each part can be replaced by an upload. Postage abroad has moved
to Freight charges → International):
* **Sets and combos**: the 55 set codes — multi-volume sets (CB003 = 26 + 27), combos of different books and packs of
  copies (CB048 = 3 × 787). In a reply a set is **one line** in the price table with its books named underneath, at the
  set's own price, or else the sum of its books × copies. A set is **available** when every book in it is in stock at
  Gorakhpur (main or retail stock above 0), or when stock is held under the set code itself. Sets in the Suchi are kept
  alongside.
* **Price change log**: the latest dated row for a book is the price replies use. Then the Suchi, then the price list,
  then the Gorakhpur stock rate. The book list PDF uses the same order.
* **Book sizes and weights**: a weight range for each Suchi size — Small 50–250 g (under 250 g), Medium 250 g–1 kg,
  Large 1–3 kg, Jumbo 3–5 kg (over 3 kg; the top is needed to place books in it), and one weight each for Tiny
  (100 g), Matchbox (50 g) and Sticker (10 g). All are editable. A book without its own weight is placed in its size's
  range by its pages: as thin as the thinnest books of that size → the bottom, as thick as the thickest → the top (the
  thinnest and thickest 5% are left out so a stray entry does not stretch the scale; **Pages at the bottom / top** can
  be set by hand). **A typical book** shows what the median book of each size weighs. The discount PDF shows these
  weights to readers.
* **Book weights**: a book's own weight, used before the size estimate. Edit in place or upload a sheet (Book code,
  Book weight (g)).
* **Amazon ASINs**: an ASIN, ISBN or amazon.in/dp/ link in an email is read into the price table as the book, set or
  pack it is listed under (389 ASINs from the Amazon master playbook plus those in Book links; upload the ASIN master
  to add more). Amazon seller SKUs (GITAPRESS_1112_D, 695_pack of 5_PK_5, 1964,1965,1969) are read the same way.
* **India Post postage abroad** (now under **Freight charges → International**): the India Post international tariff by weight (International_Postal_Tariff.xlsx):
  219 countries, 100 g bands up to 100 kg, each with the delivery charge to add, the number of packages and the
  service (ITPS, Air Parcel or EMS). Pakistan is *Not available*. With a calculator and a view of every band; upload a
  new sheet in the same layout to replace it. No GST is added on top unless set under Freight charges; the packing
  weight set there (200 g unless changed) is added to the books. Heavier than 100 kg goes as more than one shipment.
  The country is taken from the email when the reader names one (USA, UK, Dubai, Canada …), or typed in the price
  table; otherwise the reply asks for it. When any weight comes from the book sizes, the reply gives the postage and
  the total as **about** the amount, "estimated from the book sizes, confirmed at dispatch". If the parcel has been
  weighed, type its weight in the price table (**Parcel weighed**) and the postage becomes final. Only a book with
  neither a weight nor a size makes the reply ask for the parcel weight. The older air parcel rate (per 250 g, plus
  GST) is used only for a country missing from the new tariff.
* Sets also include the old Amazon combo codes CB036–CB047 (marked *books to confirm* in the price table until they are
  added to the combo list) and CB071 (Durga Saptashati Telugu, pack of 2). Bulk price tables show how many full
  cartons a quantity makes (books per carton from the Suchi). Size, pages and books per carton missing from the book
  list are filled from the Suchi Patra V8 (an upload always wins).

## Settings

Settings has a menu on the left in two sections. **Replies**: how replies are written and when they are due.
**System**: how Gita Mail runs. Each page shows its title, what it is for, and **See also** links to related pages.
Type in **Find in settings** to find a page by what it does (e.g. "delete", "bank", "postage"); Enter opens the
first match. Counts beside a page show what is waiting (open questions, mailboxes with errors). Settings and
Master data open the page you used last. On a page with settings to save (Organisation, Signature and links), a bar
appears at the bottom while there are unsaved changes, with **Save settings** and **Discard**.

**Skills & Knowledge** and **Documents** are now in **Master data** (Settings lists them under "Moved to Master
data", and old links still open them there). Master data has the same kind of menu: **Skills and documents**
(Skills & Knowledge, Documents), **Books and prices** (Books (combined), Book list (Suchi), Book links, Sets, prices
and postage), **Charges and payment** (Discount details, Freight charges, Bank details) and **Places and lists**
(Locations, Others). The figures on the book list, the links and Books (combined) sit on one line; select one to see
those books. A wide table has a small **Columns** slider above it (with arrows) to move across its columns.

**Replies**
* **Skills & Knowledge** (Master data): what Claude follows. *Skills* are instructions with *applies when* (sorting emails into tabs,
  reply rules, tone and greeting, order problems, Kalyan, free books, bulk orders, and the **Gita Press operations
  playbook**, used for every email: sets and combos, prices from the price change log, availability, India Post
  postage abroad, Amazon and vendor mail); *knowledge* is what Gita Press knows (policies, branches, payment,
  shipping, sets and combos, India Post abroad, Kalyan, links, corrections from Needs review). Everything starts
  pre-filled. The full texts of the two operations playbooks are kept as reference entries, switched off. Branches,
  bank details, postage, discount, sets, Kalyan prices, links and corrections are linked to Master data and Settings:
  read-only here and always current. Switch any entry on or off, **Edit** it (each change is a version — who and when
  — and **Versions** can restore an earlier one), or **Enhance with Claude**: Claude proposes a change shown line by
  line, and nothing changes until you **Approve**. Every email Claude reads and every reply it writes uses the entries
  that are on. The fixed rules (exact free-books wording, no quotations, no stock counts, prices only from the book
  list) are also checked in the program, so editing a skill cannot switch them off.
  **Learning from sent replies**: Claude reads the replies Gita Press sent (from Gita Mail or typed in Gmail) next to
  the emails they answered — and above all the changes staff made to Gita Mail's drafts before sending — and improves
  the skills and knowledge: for each tab a learned skill *How Gita Press answers: …* and a few learned facts, marked
  **Learned**. It runs **every week** (choose the day and hour, India time; the first run looks back six months) or
  **Learn now** over the last week, month, 3 months, year or all sent replies. With **Apply what is learned at once**
  the learned entries change straight away (each change is a version you can restore); otherwise they wait for
  approval. Changes to entries Gita Mail pre-filled or someone edited always wait under **Waiting for approval**,
  shown line by line. Names, addresses, phone, order and tracking numbers and prices are never learned. **Runs** lists
  each run and what it changed.
* **Signature and links**: whether a reply is drafted for every email; the signature in English and in Hindi (the draft uses the reader's language), the Gita
  Press logo beside it, and the address, phone and email of the reader's branch (or the head office) with the website;
  a preview shows a sent reply in each language; the **ordering links** (website and Amazon) added to every purchase
  reply. In any email, **Preview as sent** shows the reply exactly as the reader will see it.
* **Documents** (Master data): Payment information, Branch details, Discount structure, Book list with prices, and any other PDF:
  upload, replace, rename, view, delete. They are kept in the database, so the desktop and the cloud server work alike.
  The four standard ones are **made by Gita Mail from Master data** in the Gita Press style (logo, heading in Hindi and
  English, head office address, page numbers, the date): bank details with the UPI QR; the head office and every
  branch; discount and postage slabs with India Post postage abroad for common countries; every book with its code,
  English and Hindi title, size and current price, and the sets and combos. They are made again by themselves when the
  Master data changes (and once a day). **Make** (or **Make all from Master data**) makes them now. Upload your own
  PDF instead and it is kept as it is.
* **Questions and standing answers**: completeness by group and week by week, open questions by type, answer once for all emails, and the standing answers
  with how many emails each completed.
* **Reply targets**: criticality and reply targets for each group and sub-tag.
* **AI** (admins): Claude, rules only, or as in .env; the model for **reading and sorting emails** (Claude Haiku 5.5)
  and for **writing replies** (Claude Sonnet 5.5); the API key, stored encrypted and never shown again; **Test the
  key and model**. Changes apply at once, without a restart. Settings → AI takes priority over .env
  (ANTHROPIC_API_KEY, ANTHROPIC_MODEL, ANTHROPIC_DRAFT_MODEL).
  **Email is analysed only by Claude.** Until the AI has analysed an email (no AI set up yet, a paused quota, an error)
  it is not shown in Emails at all (no tab, count or question); it appears in its group with a drafted reply once
  analysed. The rules engine is used only if you choose **Rules only** (or .env says AI_PROVIDER=heuristic).
  **Analysis by AI** shows how many are waiting, with **Analyse the waiting emails now**.

**System**
* **Organisation**: the name, internal email domains, the history read when a mailbox is first connected, reply SLA
  and health window, newsletters, and **Data protection** (redact card, bank, ID and password details before AI analysis; how long email text is kept). How the
  system is secured is described in Help → Security and privacy.
* **Mailboxes**: connect and reconnect Gmail and Outlook mailboxes.
* **Reading mail**: sync window (30/60/90 days) and interval; the Kalyan year start; the Kalyan columns kept.
* **Users and access**: who can sign in and what they can see.
* **Email actions**: everything you can run on the email in one place — **Read mail now**, **Analyse the waiting
  emails**, **Learn from sent replies**, **Make the documents**, **Re-analyse email** (run Claude again over the last
  few days), the analysis queue, and:
  * **Start again with Skills & Knowledge**: first learns from all the replies Gita Press sent, then deletes every
    email from Gita Mail (they stay in Gmail) and reads the mailboxes again, so every email is analysed and answered
    afresh with the skills and knowledge. Skills & Knowledge (including what was learned and the corrections from
    Needs review), documents, master data and everything else are kept.
  * **Delete emails**: deletes emails from Gita Mail only (they stay in Gmail), in two parts: **emails analysed by the
    AI**, **emails not analysed by the AI**, or both. A backup is taken first. Optionally the mailboxes are read again
    so the deleted emails come back and are analysed by the AI afresh. Nothing else is deleted.
* **System status**: whether the AI, mailboxes, sending and alerts are working, and the AI used this month.
* **Audit log**: who changed what and when.

Removed in this version: *Reasons for contacting* (the groups and sub-tags replace them), the *Auto-send* placeholder
(Gita Mail never sends by itself), the completeness editor, and the information-only cards (now in Help).
