---
name: gita-press-amazon-inventory-ops
description: Gita Press Amazon operations - Seller Central (FBM) inventory uploads from Tally stock, combo/set-code stock logic, retail-count restores, upload error checks, below-100 verification lists, MRP audit, and PO dispatch with full cartons. Use for any weekly stock/listing refresh or Amazon PO task for Gita Press / Gobind Bhawan Karyalaya.
---

# Gita Press - Amazon inventory operations (portable skill)

Owner of the rules: Neel (General Secretary / Trustee, Gita Press, Gorakhpur). If the user states a rule that conflicts with this file, the user wins; then update this file. Everything below was learned Oct-Nov 2026. Supporting data and a tested engine ship with this skill (see section 9).

## 1. Cycle in one screen (what to do each time the user drops new files)

1. Find the **newest** stock file (`MAIN STOCK RETAIL STOCK & SEMI FINISHED dd-mm-yy to dd-mm-yy.xlsx`) and the **newest** Seller Central listing (`All+Listings+Report_mm-dd-yyyy.txt`). Say which ones you used.
2. Run `python scripts/sc_engine.py upload ...` (section 4). It produces the Amazon `.xlsm`, a review workbook, a key-changes workbook, and two code lists (moving up from zero, going to zero).
3. Give the user: the upload file, the headline numbers (SKUs in upload, up/down, zero-to-stock, stock-to-zero, units added/removed, big movers) and any caveat (stale listing, template version, retail-count assumption).
4. After the user uploads, they return Amazon's `...-processing-summary.xlsm` and a fresh listing. Run `sc_engine.py check` (section 6) to separate Amazon errors from "not applied yet".
5. Never claim an upload was applied until a newer listing shows it.

## 2. Hard rules (do not change without the user saying so)

- **Seller Central stock thresholds (standing from 4-Nov-2026):** Main stock counts only if a book has >= 100; Retail stock counts only if >= 200; the two qualified figures are summed; cap **100** per SKU; negatives become 0. Applied per component book for sets, and to a set code's own retail stock; then packs are divided by N (`//`).
- **Exclude ASIN `B0CKQS1SZQ`** from every upload. Leave out SKUs that cannot be resolved to a code. Leave out SKUs not present in the stock files (do not invent zeros).
- **Upload contains changed SKUs only** (new qty != live qty). Never upload a SKU just because it is in the listing.
- **Small-drift rule:** live qty falls with orders after the stock file date, so a calc that is only 1-3 units above live is not a real change. Do not upload those (it would put sold units back and risk overselling). Upload only: zero-to-stock, stock-to-zero, and differences > 3.
- **Baseline must be the newest listing.** One earlier run compared against an older listing by mistake and had to be redone. Check the listing file name and date in the code before running.
- **Never overwrite a previous deliverable.** Name files `<Topic>_<DDMonYYYY>[_b|_c|_v2]`. If Excel has a file locked (a `~$name` lock file appears) writes fail with Permission denied: save under a new suffix and say so.
- **Amazon template version goes stale.** Use the `Price & Quantity` `.xlsm` (sheet `Template`, feedType=256). Data starts row 7: A = seller-sku (text), B = `Fulfillment by Merchant (Default)`, C = quantity. Row 6 is Amazon's example row (leave it). If Amazon says "template version no longer supported", ask the user to download a fresh one: Seller Central > Inventory > Add products via upload > Price & Quantity (download the template), then fill it the same way. The bundled template is dated 28-Nov-2026.
- Old `.txt` loaders and the 9-Oct template are rejected.
- Dates and time: user is in India (IST); processing-summary timestamps are UTC.

## 3. Data sources and how to read them

| File | How to read |
|---|---|
| `MAIN STOCK RETAIL STOCK & SEMI FINISHED ....xlsx` | Tally closing-stock export. Sheets `MAIN STOCK`, `RETAIL STOCK`, `SEMI FINISHED`. Find the header row by scanning for the row whose column B == `Code`. Closing Qty = column index 16, Rate = 17, Code = column 1, BatchName = column 4. If Code is blank, take the BatchName text before `_Rs`. Codes may be floats: normalise `12.0` to `12`. Semi-finished is used for PO/print views, **not** for Seller Central. A newest file may have an odd name (e.g. `MAIN STOCK RETAIL STOCK & SEMI FINISH.xlsx`): pick by modified date. |
| `BRANCH STOCK ....xlsx` | One sheet per branch (DELHI, etc.). Used for PO dispatch and branch views, not SC. |
| `All+Listings+Report_<date>.txt` | Seller Central listings, tab-delimited, UTF-8 **with BOM** (`utf-8-sig`). Columns used: seller-sku, asin1, quantity, price, status, maximum-retail-price, item-name. |
| `Combo books and individual codes.xlsx` (sheet "Combo-Set list") | Authoritative set/combo map (55 rows). Columns: Type, CB code, Suchi set code, titles, No. of books, Copies per pack, Book codes (comma separated), Books detail. Copy shipped in `data/`. |
| `Retail count....xlsx` | Physical retail count. Columns (in order): code, skus, title, main, retail (Tally at count date), limiting book, actual (counted). Only rows with `actual` are counted; blank = not counted. |
| `PriceAndQuantity_SC_Inventory_Upload_<date>-processing-summary.xlsm` | Amazon's feed result. Sheet `Feed Processing Summary` (counts + errors per code and per SKU); sheet `Template` rows carry `SUCCESS` or `SUCCESS (OTHER ERROR)` per SKU. |
| `Price Change 01-04-2024 upto <date>.xlsx` | MRP change log (Date, Code No., Book Name, Previous Price, Current Price), two sheets; each has a stray 6th column - use the first 5. Latest-dated row per code wins. Not a full catalogue (~500 of 2,000+ codes). |
| `Suchi Patra / Gita_Press_Suchi_Codewise.xlsx` | Code-wise master with `Books / Carton`, price, language, set codes. Carton source for dispatch. A newer PDF version (V7) was used once; the xlsx and V5 PDF are shipped. |

## 4. Seller Central inventory update (the core job)

### 4.1 Per-SKU quantity logic (implemented in `scripts/sc_engine.py`)

1. **Parse the SKU** (`parse_sku`): remove `GITAPRESS_` / `A-` prefix, `_D`, `_D1`, `_1D`, `_H`, trailing ` A` suffixes; `_PK_N` or `pack of N` sets the pack multiplier N; codes joined by `-`, `&`, `,` or space are components; `CBnnn` is a combo code. Examples: `1112_D` -> book 1112; `695_pack of 5_PK_5` -> book 695, N=5; `1964,1965,1969` -> three components; `69-70-71-72-73-513-578_D` -> seven components; `2038 & 2039` -> two components.
2. **Build qualified availability per code**: `tot[c] = (main if main >= 100) + (retail if retail >= 200)`; `ret[c]` = qualified retail only (used for CB codes that hold their own retail stock).
3. **Single book:** `qty = tot[c] // N`.
4. **Set / combo (section 5):** `qty = min over component books (tot) // N + stock held under the set code itself`; cap 100.
5. **Quantity pack CB code** (one book x k copies): `qty = tot[book] // k + CB retail stock`.
6. Cap at 100; negatives to 0.
7. **Retail count (section 7)** may override the retail figure for counted books and the qty of counted set rows.

### 4.2 Command

```
python scripts/sc_engine.py upload \
  --stock "<newest stock>.xlsx" --listing "<newest listing>.txt" \
  --combo "data/Combo books and individual codes.xlsx" \
  --count "<retail count>.xlsx"            # optional; omit to ignore physical count
  --template "<fresh Amazon template>.xlsm" \
  --prev-upload "<last upload>.xlsm"        # optional hedge (see below)
  --exclude-skus "<error check>.xlsx"       # optional: SKUs that Amazon rejected, left out
  --min-delta 3                             # small-drift rule: skip |new-live| <= 3 unless going to/from zero
  --outdir out --tag 30Nov2026
```

Outputs: `PriceAndQuantity_SC_Inventory_Upload_<tag>.xlsm`, `Seller_Central_Inventory_Review_<tag>.xlsx` (every listing, live vs new, basis text, "In upload"), `SC_Key_Changes_<tag>.xlsx` (Summary, Going to zero, Moving up from zero, Big drops, Big rises, Sets and combos), `Codes_Moving_Up_From_Zero_<tag>.xlsx`, `Codes_Going_To_Zero_<tag>.xlsx` (codes only, one row per code, de-duplicated across SKU variants - the team double-checks these).

**`--prev-upload` hedge:** if the newest listing is older than your last upload (so you cannot tell whether it went live), pass the previous upload; the new file then also re-includes any SKU whose previous-upload value differs from the new qty. Drop the hedge once a post-upload listing exists.

### 4.3 What to report after each run (key changes)

SKUs in upload; up / down; zero to positive; positive to zero (and codes count); units added / removed; count of big rises / drops (>= 50); examples (first few SKUs going to zero); which stock and listing files were used; whether the retail count was applied; any caveat. Keep it short; the workbook has detail.

### 4.4 The "recommended" slim upload (after the first full upload has gone live)

When the listing already reflects the previous upload, most remaining differences are 1-3 unit drifts. Use `--min-delta 3` (the engine then keeps only rows where `abs(new - live) > 3` or `live == 0` or `new == 0`). Example 28-Nov: 181 changes, of which 154 were small upward drift (not uploaded) and 27 worth uploading (21 from zero, CB001 and CB002 returning via combo logic, counted sets, a few big top-ups).

## 5. Combo / set-code logic (read before any set calculation)

Neel calls these "combo codes", "set codes" or CB codes. An individual book can be in stock while the set code shows nothing, so availability must always be derived from the books. Four structures:

1. **Multi-volume set of different codes** (40): e.g. CB003 = 26 + 27.
2. **Combo of different books** (3): CB001 (10 books), CB002 (10 books), CB014 (139 + 592).
3. **Quantity pack - same book x N copies** (9): CB035 = 10 x 2153; CB048 3 x 787; CB049 3 x 887; CB050 3 x 1349; CB051 3 x 1787; CB052 4 x 1009; CB053 2 x 1953; CB054 3 x 141; CB055 3 x 1349.
4. **Part of a bigger set** (2): CB060 = 1904-1906 (inside CB021), CB062 = 2144-2147 (inside 2360).

Rules:
- Availability = **MIN over all component books** (per-book thresholds first) // copies, **plus the set code's own qualified stock** (CB retail stock, or for numeric set codes 86, 728, 2312, 2360, 2390 their own main/retail stock).
- Use **all** component books, not just one "limiting" book. (An old hard-coded shortcut used only one book for 728 and 2360 and had no entry for 2390; fixing it changed SKU 2390 from 0 to 100.)
- A SKU written as a dashed code list (e.g. `1964-1965-1969`) maps to the set whose book list matches (order-independent). If no set matches, treat it as an unlisted set: min of its books.
- Several codes can share the same books (2312 and CB020; CB027 and CB063; CB050 and CB055 both on book 1349): add all of their own stock; books feeding several sets are one pool - never count the same stock twice in totals.
- Where a book is in several sets (592 in CB001 and CB014; 1904-06 in CB021 and CB060; 2144-47 in 2360 and CB062), each set is computed from the same book stock; do not subtract one set's use from another unless asked.
- **Legacy sets CB036-CB047** appear in earlier reviews but are **not** in the combo file; the engine keeps them as `LEGACY` and flags them. Ask the user to confirm/add them.
- Full table: `reference/combo_table.md`. Machine copy: `data/combo_set_map.json`.

## 6. After the user uploads: processing summary and error check

```
python scripts/sc_engine.py check --summary "<...-processing-summary.xlsm>" \
   --listing "<new listing>" --old-listing "<listing used for the upload>" \
   --template "<template>.xlsm" --tag 30Nov2026
```
Produces `SC_Upload_<tag>_Error_and_Check.xlsx` (sheets: Errors with what-to-do, All vs new listing, Not applied) and a **re-upload** `.xlsm` of SKUs that did not apply and had no Amazon error.

How to interpret:
- `SUCCESS` = accepted. `SUCCESS (OTHER ERROR)` = quantity accepted by the feed but the listing has an unrelated problem; the quantity often **does not take effect** on that listing. Fix those separately.
- **Error codes seen** (also in `data/amazon_error_codes.json`): 8541 catalogue conflict (SKU data differs from the ASIN's catalogue data, or several ASINs match) - the most common; 100037 selling price below minimum price; 18320 main image missing; 18977 counterfeit without test buy; 19084 other listing limitations; 100893 variation child missing attributes.
- Compare the new listing with the upload: `Applied` (live == uploaded), `Not applied (unchanged)` (live == old live), `Differs (sales since upload)`. If the listing was downloaded too soon after the upload (e.g. within the hour), most rows look "not applied" because the report predates the feed: ask the user to re-download after 1-2 hours before re-uploading. On 28-Nov, a 06:17 UTC listing showed only 144 of 470 applied; a 07:05 UTC listing showed 466 applied.
- Present the errors to the user in plain language grouped by fix owner (listing data, image, price, account health).

## 7. Retail count restore ("which ASINs can go back into inventory")

Context: books below 200 retail were taken out of Seller Central. Staff physically counted some of them; the count file lists the Tally retail figure on the count date and the actual count. The difference is a Tally adjustment still to be booked.
- For each counted code (single book, or the limiting book of a set row) set `retail_now = max(retail_now - (tally_at_count - actual), 0)`. A surplus (actual > tally) raises it; a shortage lowers it. Example code 70: tally 59, counted 126 (+67); retail now -18, so -18 + 67 = 49 (main 0).
- The 200-unit test is waived for counted books; the Main >= 100 rule still applies; cap 100.
- A **counted set row** (e.g. `1809-1895` = 101, `1902-...-1906` = 4) uses its counted figure as the set quantity (cap 100); sets counted at 0 stay at 0.
- Uncounted rows are excluded (not restored).
- **Assumption to state every time:** it works only if the Tally adjustment has *not* been booked yet. If it has, the deduction double counts; ask, and drop `--count` if booked. The count ages quickly; flag when it is weeks old.
- What-if: running without `--count` shows how many books would go to zero without the count (28-Nov data: 313 SKUs / 271 codes, about 12,800 units, would drop to zero).
- Deliver: SKUs/ASINs that can go back with quantity; a codes-only list if the team wants to double check.

## 8. Other recurring analyses

### 8.1 Below-100 verification list
`python scripts/sc_engine.py below100 --stock ... --listing ... --combo ... [--count ...] --tag <t>`: codes that are listed and whose **stock-based** qty is 1-99 (not the live qty, which can sit at 95-99 only because a capped 100 sold a few). One row per code with SKUs, ASINs, stock by component, count if any. Smallest quantities (<= 10) are checked first.

### 8.2 MRP audit
`python scripts/mrp_check.py --listing L --stock S --pricechange PC --combo C --out X.xlsx`. Expected MRP = latest Price Change price for the code, else stock Rate; sets = sum of components; packs = unit x N; CB quantity packs = copies x book MRP. Result classes: Match, SC MRP lower / higher than expected, SC MRP blank, MRP ok but price above MRP, No reference MRP. 28-Nov listing: 2,854 match, 46 lower, 28 higher, 168 no reference.

### 8.3 Open PO vs stock (Delhi / Gorakhpur) and PO-wise dispatch
Inputs: Amazon `POItemExport_<date>.xls` (needs `xlrd`), stock files, branch stock (sheet DELHI), the user's shortlist (`From Delhi.xlsx`: codes and quantities available in Delhi), carton sizes (Suchi `Books / Carton`).
1. SKU-wise table: open PO qty by code (sum of open lines), Delhi stock, Gorakhpur main/retail (+ semi-finished when asked), shortfall.
2. **PO-wise allocation with minimum number of POs per book:** for each shortlisted book, sort that book's open PO lines by earliest window end then by largest open qty; fill the biggest/earliest POs first until the available quantity is used, so each book touches the fewest POs. Add per line: PO price/unit from the PO file, value = qty x price, the Amazon SKU as listed for the ordered ASIN (map ASIN -> listing SKU via the Seller Central listing).
3. **Full-carton variant:** per line send `floor(qty_allocated / books_per_carton) x books_per_carton`; never send part cartons; lines smaller than one carton are skipped and reported as "Not sent". Sets/combos: carton size = the carton with minimum volume // volumes, per the Suchi data. Pack SKUs: units per carton = books per carton / pack N.
4. Outputs (see `reference/example_output_Delhi_Dispatch_FullCartons.xlsx`): sheets `PO wise lines`, `PO summary`, `SKU check` (open PO qty, Delhi stock, sendable earlier without carton rule, units per carton, cartons, qty to send, not sent, POs used, value).
5. Zero out nothing in this task; it is dispatch planning only.

## 9. Files shipped with this skill

- `scripts/sc_engine.py` (upload, check, below100; functions `load_stock`, `parse_sku`, `load_sets`, `build_avail`, `calc`), `scripts/mrp_check.py`.
- `data/Combo books and individual codes.xlsx` (set map), `data/combo_set_map.json`, `data/amazon_error_codes.json`, `data/PriceAndQuantity_template_28Nov2026.xlsm` (Amazon template; may be stale), `data/retail_count_example_Nov2026.xlsx`, `data/Suchi_Codewise_carton_and_price_data.xlsx` and `data/Suchi_Codewise_Oct2026_V5.pdf` (books per carton, prices), `data/Price_Change_log_upto_30Oct2026.xlsx`.
- `reference/` (example outputs and inputs, `combo_table.md`).
- Python needs: `pandas`, `openpyxl` (add `xlrd` for old `.xls` PO exports). No other dependencies.

Folder layout on the user's computer: `...\ASIN Management - Master` holds the stock files, set file and count file; `Claude outputs` is where deliverables go; fresh listings and Amazon summaries arrive in `Downloads`.

## 10. Verification checklist before delivering

1. Newest stock and listing files used and named in the reply; listing date >= the date of the last upload when comparing.
2. `unresolvable` SKU count is 0 (or listed); ASIN `B0CKQS1SZQ` absent from the upload.
3. Upload row count equals "In upload" count in the review sheet; quantities are integers 0-100; SKUs are text (not numbers).
4. Spot-check three SKUs by hand: one single book, one set, one pack.
5. State assumptions: retail count applied or not, template age, hedge used or not.
6. Files saved with new names; none overwritten; locked-file fallbacks mentioned.

## 11. Known gotchas

- Set rows in the retail count carry a single actual figure; blank-code rows are uncounted.
- 1735-1776_D was once forced to 0 by the user; the standing rules would give 100. Ask before forcing it again.
- Importing an old run script re-runs the whole pipeline and rewrites outputs; use the engine's CLI instead.
- Combo file lacks CB036-CB047, CB056-CB058, CB064-CB068; ask the user to complete it.
- The stock file lags real sales; always keep the small-drift rule.
- Hindi/English: the user writes in English and Hinglish (Devanagari or Roman). Reply in the language of the last message.
