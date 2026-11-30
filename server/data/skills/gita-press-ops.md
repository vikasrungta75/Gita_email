---
name: gita-press-ops
description: Gita Press (Gobind Bhawan Karyalaya) operations playbook for Neel Ratan Chandgothia - Amazon Vendor Central DF and Seller Central stock uploads (Gorakhpur GZMT, Hyderabad HEMO, Kolkata HKTS), combo/set/pack stock rules, SKU and MRP checks, India Post international tariff tables with GST, plus ASIN master, PO, print-priority, branch-stock and Kindle work. Use for any Gita Press inventory, Amazon listing, stock-file or postage-rate task.
---

# Gita Press operations (portable bundle)

Owner of the rules: Neel (Trustee and General Secretary, Gita Press / Gobind Bhawan Karyalaya, Gorakhpur). When what he says today conflicts with a rule here, he wins; then update this skill. Last consolidated 30-Nov-2026 (last stock cycle: 28-Nov-2026).

## 0. What is in this bundle and how to set it up on a new system

```
gita-press-ops-skill/
  SKILL.md                      this file (rules, runbook, router)
  references/                   detail: rules-and-thresholds, vc-cycle-runbook, sets-packs-duplicates, source-file-formats,
                                amazon-upload-formats, india-post-tariff, adhoc-tasks-log, kindle-project,
                                amazon-master-playbook (the full older playbook, T1-T12, which already folds in the original project-memory notes)
  scripts/                      engine.py calc.py combos.py run_vc_cycle.py add_sku_spec.py requirements.txt
                                india_post/ (workbook builder scripts)
  data/                         sku_spec.json  vc_listing_map.csv  kolkata_candidate_skus.csv  Combo books and individual codes.xlsx
                                Price Change 01-04-2024 (3).xlsx  All Vendor central DF listing 19 Nov 26_SKU_filled_from_SC.xlsm
                                Kannada_Books_Code_Title_MRP_Weight.xlsx  inputs_latest/ (24-27 Nov stock + amazon-inventory (47).csv)
                                outputs_latest/ (23 and 28 Nov upload files + audit)  india_post/ (tariff source data + latest workbook)
```
Setup: install the skill folder where the assistant loads skills (name `gita-press-ops`), keep `scripts/` and `data/` next to it, `pip install -r scripts/requirements.txt` (pandas, openpyxl; Python 3.10+). Put each cycle's fresh files in one working folder (e.g. `ASIN Management - Master`) and pass their paths to the scripts. Nothing is hard-coded to a drive letter. Proof of portability: running `run_vc_cycle.py` on the files in `data/inputs_latest/` reproduces the delivered 28-Nov-2026 upload files byte for byte.

## 1. Task router

| The user says | Do this |
|---|---|
| "new stock files are there, give an update file" / "VC stock upload" | Section 2 (run `scripts/run_vc_cycle.py`), details in `references/vc-cycle-runbook.md` |
| "Seller Central inventory update" | Section 4 rules + `references/amazon-upload-formats.md` (needs a fresh Amazon .xlsm template each cycle) |
| set / combo / CB code / pack / duplicate listing question | `references/sets-packs-duplicates.md` |
| stock of one code, "when did price of code X change", MRP check | `references/source-file-formats.md` (Price Change log: latest dated row wins) |
| India Post / postal rates / portal tariff | `references/india-post-tariff.md` (workbook in `data/india_post/`) |
| ASIN master, ISBN, gap lists, hero ASIN, PO and appointment reconciliation, print priority, excess stock, recall, Amazon sales analysis, Tally reconciliation | `references/amazon-master-playbook.md` (T1-T12) and `references/project-memory/` |
| Kindle / Publish to Kindle | `references/kindle-project.md` |
| one-off analyses from Nov 2026 (Kannada table, duplicates, SKU fill, combos view) | `references/adhoc-tasks-log.md` |

## 2. VC (Direct Fulfilment) stock-upload cycle - quick run

Inputs the user drops in the folder each cycle: the Gorakhpur file `MAIN STOCK RETAIL STOCK & SEMI FINISHED <dates>.xlsx` (sheets SEMI FINISHED, MAIN STOCK, RETAIL STOCK), the `BRANCH STOCK <dates>.xlsx` (one sheet per branch, must include HYDERABAD and KOLKATA) and the newest Vendor Central download `amazon-inventory (<n>).csv` (all three warehouses). Pick the newest of each by date; say which was used. Filenames drift (e.g. `BRANCH-STOCK 24-11-2026 TO 27-11-2026.xlsx`), so match by pattern.

```
cd scripts
python run_vc_cycle.py --main "<MAIN STOCK file>" --branch "<BRANCH STOCK file>" --inventory "<amazon-inventory n.csv>" \
   --tag 05Dec2026 --out "<folder>/Claude outputs" \
   --prev-gz  "<previous>/amazon_df_inv_bulk_VC_upload_<prevtag>.csv" \
   --prev-hyd "<previous>/amazon_df_inv_bulk_VC_upload_HYD_<prevtag>.csv" [--kol-buffer 100]
```
Outputs (all UTF-8 with BOM, LF line endings, SKU wrapped as `="1061"`): `amazon_df_inv_bulk_VC_upload_<tag>.csv` (Gorakhpur), `..._upload_HYD_<tag>.csv`, `..._upload_KOL_<tag>.csv`, `..._ZERO_<tag>.csv`, `..._ZERO_HYD_<tag>.csv`, `..._ZERO_KOL_<tag>.csv`, `..._ALL_3_WAREHOUSES_<tag>.csv` (every upload + zero row in one file) and `VC_Update_Audit_<tag>.xlsx` (row by row: components, stock per component, MRP and source, decision, previous upload).
Then: report rows per file, number changed vs the previous upload, and how many listings from the previous upload Amazon actually applied (compare `amazon-inventory` units to the previous upload; 28-Nov: 417 of 468 Gorakhpur and 237 of 238 Hyderabad matched, the rest were sales since). Tell Neel where the files are. Say if the inventory download is older than the stock files and offer a fresh one.

## 3. VC rules (current, as of 28-Nov-2026)

- **Gorakhpur (GZMT):** Main Stock counts only if the book has >= 100; Retail Stock counts only if >= 20; the two qualifying amounts are summed; cap 500 per listing.
- **Hyderabad (HEMO):** branch stock counts only if >= 3 (was 20 until 19-Oct-2026); cap 500.
- **Kolkata (HKTS, from 13-Nov-2026):** single-book listings only; units = Kolkata stock minus a buffer (100 on 15-Nov; Neel tested 50, `--kol-buffer 50`), only if stock exceeds the buffer; MRP >= 80; cap 500; divided across duplicate listings of the same book. Open issue: on 23 and 28 Nov every Kolkata listing still showed 0 units on Amazon, so the uploads were not applied. Ask Neel to check the Vendor Central upload report for the HKTS rows (warehouse/location enablement) before concluding it is a data problem.
- **MRP gate:** listing MRP >= Rs 80 (80 inclusive); unknown MRP = excluded and flagged. MRP source: Price Change log latest-dated price first, then closing-balance `Rate.3` (max across Main, Retail and all branches). Sets = sum of book MRPs x copies; packs = MRP x pack.
- **No one-off exceptions** (13-Nov): earlier hand-set quantities (1630, 2209, 1931, CB052, Kalyan Shatabdi Ank) were removed; every SKU follows the rules. Hand-set values apply only when Neel gives them for that cycle (13-Nov: Kalyan Shatabdi Ank, SKU 2365, = 50 at Gorakhpur).
- **Zero rather than omit (standing rule, Neel):** a SKU with no qualifying stock but live Amazon units > 0 goes in the ZERO file (MRP >= 80 only). Upload files carry only qty > 0 rows. A VC bulk file is a partial update: an omitted SKU keeps its Amazon quantity; a 0 row zeroes it.
- **Negative stock** (e.g. code 2280 = -2566): clamp to 0; Amazon rejects negatives (error 90114).
- **Same books under two or more listings** (e.g. 26-27 x2, 1966-68, 1369-70, 1577-1744, 1897-98 x3, 979-980, CB050/CB055, 2312/2156-60, 728/B0FP97CZ92, 1831-32, 2223-24, 1739-40 x3): compute the stock once and DIVIDE it across the listings (remainder to the first), cap 500 each. (Changed 13-Nov; replaces "add both codes".)
- **Sets, CB codes, packs:** see `references/sets-packs-duplicates.md`. Availability = min over component books (per-book thresholds first, then // copies per pack) + stock held under the set code itself. Authoritative list: `data/Combo books and individual codes.xlsx` (55 codes, 17-Nov-2026).
- Diaries: 2278 Hindi Deluxe, 2279 Hindi pocket, 2280 Bengali, 2281 Odia (12,191 at Gorakhpur on 13-Nov; no VC listing found), 2282 Telugu. Dainandini titles are excluded from print-priority work unless asked.

## 4. Seller Central (FBM) quantity rules (standing from 4-Nov-2026)

Main Stock counts only if >= 100; Retail Stock only if >= 200; the two are summed; cap 100 (not 500). Applied per component book for sets and to the set code's own retail stock; then pack // N. Changed SKUs only. Upload in Amazon's current "Price & Quantity" `.xlsm` template (sheet `Template`, feedType=256; data from row 7: A seller-sku, B "Fulfillment by Merchant (Default)", C quantity; row 6 is the example row). Ask Neel to download a fresh template each cycle (Seller Central > Inventory > Add products via upload > Price & Quantity) because old versions are rejected. Fill by editing the sheet XML (inline strings) so macros survive. Details and past results: `references/amazon-upload-formats.md`.

## 5. Source-file parsing (full detail in references/source-file-formats.md)

Stock files (Tally closing summary): find the header row holding both `Code` and `Product Name`; Code = column 1; closing Qty = column 16 and closing Rate = column 17 (same for branch files); sum across batch rows per code; blank Code is recovered from BatchName text before the first `_`; keep only codes matching `^\d+$|^CB\d+$`; non-numeric Qty such as "x" = 0. The Price Change log has 2 sheets (Date, Code, Name, Prev, Cur); latest-dated row per code wins; it is a change log, not a full catalogue. Re-check each cycle whether Neel supplied a newer one.

## 6. Verification before delivering anything

1. State the as-of date and file name of every source; confirm the newest file was used.
2. Print counts at each step (rows in, upload, zero, excluded by MRP, unresolved) and reconcile them.
3. Byte-check every VC CSV: BOM present, no CRLF, SKU wrapped (the runner prints this; a wrong format was rejected by Amazon on 28-Sep with "file format is bad").
4. Compare with the previous cycle's upload and with the live inventory download.
5. Never present Excel-locked or half-written files; save under a revised name if locked.

## 7. India Post international tariff (summary; full detail in references/india-post-tariff.md)

A workbook for the portal's developers: `data/india_post/India_Post_International_Air_Parcel_Tariff_27Nov2026.xlsx` with Air Parcel Rates (219 countries), ITPS Rates (135, per 50 g since 6-Feb-2026), EMS Rates (114 rows with per-country weight limits), Calculator, US-UK-AU Comparison, one-page tariff sheets for UK, USA and Australia, One Page - Incl GST, Rules & Other Charges and the domestic parcel tariff (31-Jul-2026 circular). GST rate (18%) is a single input cell. Key facts: postage = first-slab + additional-slab x ceil((weight - slab) / slab); slabs 250 g (air parcel, EMS), 50 g (ITPS), 100 g (small packet), 20 g (letter, printed paper); rates are per destination country, never by state or zip; the latest circular (31-Jul-2026) is domestic only; website size limits (1.05 m / 2 m) conflict with the Dec-2024 regulation (1.5 m / 3 m) for air parcel.

## 8. Working style Neel expects

Brief outcome summary (file name and folder, key numbers), not a recap of every step. State assumptions and unknowns plainly and ask once for a new rule (new branch, new threshold). Prefer one consolidated file plus a clear audit. Label the authentic ISBN column "Gita Press correct ISBN". Dates are Indian format; files named `<Topic>_<DDMonYYYY>`; never overwrite a previous cycle's file. Deliverables go in the `Claude outputs` subfolder of the working folder.

## 9. Open items (30-Nov-2026)

Kolkata units not applied on Amazon (see section 3); one listing ASIN (SKU 116 / B01N380CIW) is missing from the inventory download; letter-post by-air surcharge on small packets assumed per 20 g; ITPS max weight 5 kg (website) vs 2 kg (Dec-2024 regulation); EMS destination weight limits are on the website only; GST treatment of letter-post and air parcel assumed 18% (stated by India Post for ITPS and EMS); Kindle upload backlog (see kindle-project.md); the 17 false positives in `GKP_MRP80plus_NOT_on_VC_21Sep2026.xlsx` still to be removed if that file is raised again.
