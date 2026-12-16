# Arena Club — Scan Queue

Orders come from Metabase question 2636. Assignments, priorities and Done checks are saved in Neon.

## Setup checklist
1. Push this folder to GitHub, or run `vercel` in it. No build step; Vercel installs `@neondatabase/serverless` from package.json.
2. Vercel → your project → **Storage → Create → Neon** (free) → connect to the project. This adds `DATABASE_URL`.
3. Vercel → **Settings → Environment Variables**:
   - `METABASE_API_KEY` (required): a Metabase API key that can run question 2636
   - `APP_PASSWORD` (recommended): the page asks for it once per browser session
4. **Redeploy** so the new variables load.
5. Open the site. The DEMO DATA badge should be gone and real orders should show. The `sq_assignments` table is created automatically.

### Optional variables (defaults already set)
| Var | Default |
|---|---|
| `METABASE_HOST` | `https://arena-club.metabaseapp.com` |
| `WORKFLOW_QUESTION_ID` | `2636` |
| `WORKFLOW_STATUSES` | `pending_scan,pending_customer_support` (set `*` to keep all) |
| `SCANNERS` | the 16 scanners + EOD, comma list |

## Metabase columns it reads
Matched by name, ignoring case and spaces:
`order_number` (or `number`, required), `total_bins`, `raw`, `graded`, `status`, `full_name`, `order_kind`, `due_date`, `in_process_days`, `category`, `priority` (P1/P2/P3), `url`, scan progress: `scanned`, `total_cards`, `pct_scanned`, `first_scanned_by`, `first_scan_time`, and `boxes_by_bin` (format `#81: 793 (12), 1283 (12) | #82: 2276 (12)`) for the order pop-up. With query v8.7 (`pending_scan_v8.7.sql`) each box reads `2720 (12, 8 scanned, pending_slabbing)` and the pop-up shows the box's admin status pill plus Not started / 8/12 scanned / ✓ Scanned.
`order_kind` decides the pipeline: `slabpack_grade_and_vault` → Slabpack; `grade_and_vault_paid / grade_and_return_paid / grade_and_vault_promo / grade_and_return_promo` → Customers.

## If something's wrong
- **Still shows DEMO DATA:** `METABASE_API_KEY` or `DATABASE_URL` is missing, or you haven't redeployed.
- **Red error about Metabase:** the key can't run question 2636, or the question ID is wrong.
- **0 orders:** the status values in 2636 aren't exactly `pending_scan` / `pending_customer_support`. Set `WORKFLOW_STATUSES` to match, or `*`.

## Refresh
- **⟳ REFRESH** re-runs Metabase question 2636 right then (skips Metabase's cache), keeps your assignments, and tells you how many new orders came in. While it runs the button turns green and says REFRESHING…, then ✓ UPDATED. The **AUTO** toggle next to it (Off / 15 min / 30 min, remembered per browser) refreshes on its own and shows a countdown; it waits while a pop-up or scanner page is open.
- Click any ORDERS column header to sort (▲ then ▼, third click goes back to the default order).

## Scanner profiles
- On a scanner's page, **✎ Edit** next to the name: upload a photo (shown in the circle), pick a banner color (colors other people already use are striped with their initials and can't be picked), or upload a banner photo.
- Saved in Neon table `sq_profiles` (created automatically), so everyone sees it. Photos are shrunk before saving (photo 240px, banner 1600×280). A new banner color is used everywhere that scanner's color shows.

## Orders that left the query
- When an assigned order's status moves on (e.g. pending_slabbing), it drops out of question 2636. The app shows where it is now if you add a second Metabase question:
  1. New SQL question from `order_status_lookup.sql`, with a **Text** variable `order_numbers` (not required).
  2. Add its id in Vercel as `STATUS_LOOKUP_QUESTION_ID` and redeploy.
- Then each left-query order shows **✓ All scanned · Pending Grading** when every card is scanned, otherwise its live status (Pending Slabbing, Pending Customer Support…) with x/y scanned, and its pop-up shows each box's status. Without the variable it just says "left query".

## Order pop-up (scanner page → click an order #)
- Left: each bin and its boxes. Grey = not scanned, green = scanned, scanner's color + OPEN = the box open in admin.
- Right: the camera starts on its own and reads box QR codes and barcodes.
- Each scan opens `https://admin.arenaclub.com/scanning?boxId=<box>` in one admin tab; the next scan replaces that tab's page.
- The camera needs the https Vercel site and camera permission (it's blocked in the artifact preview).
- First scan: if Chrome blocks the pop-up, click **Allow pop-ups for this site** once.
- **↺ Reset scans** clears the green/OPEN marks for that order.
- `public/jsQR.js` and `public/zxing.js` are the bundled QR/barcode readers (they work on iPhone too).

## Tabs
ORDERS · OVERVIEW · SCANNERS (each scanner's page, shareable with `?scanner=Name`) · ASSIGN · TEAM.
**CLEAR ALL ASSIGNMENTS** (top right) resets everything for a new day.

## History
The HISTORY tab (replaces ASSIGN) shows the same stats as OVERVIEW for a Day, Week or Month, added up:
scanners, orders, raw, graded, cards scanned, total cards, bins, top kind and % done, per scanner with a TOTAL row.
Every order on someone's list is logged per day (Los Angeles time) in Neon `sq_work_log`. Ticking Done stamps `done_at`, so an order counts as scanned on the day it was ticked.
An order on a list for several days counts once in a week or month. The log is kept after Clear all assignments.

### Filling a past day
On HISTORY → Day, a past day shows **⤓ Fill this day**. It adds that day's orders from the saved assignments
(using their `assigned_at` / `done_at` time stamps), then pulls each order's boxes and box statuses from the
status lookup question (`STATUS_LOOKUP_QUESTION_ID`). Rows already saved for the day are kept. Box statuses are
today's, not the ones from that day.

### Boxes saved every weekday at 7 PM
`vercel.json` runs `/api/cron-boxes` Monday–Friday at 03:00 UTC (7 PM Pacific in winter, 8 PM in summer).
It logs every order on a list today and saves each order's current bins, boxes and box statuses on today's History row.
Boxes come from question 2636 for orders still pending scan, and from `STATUS_LOOKUP_QUESTION_ID` for the rest,
so set that env var or orders that moved past Pending Scan won't get boxes. Optional: set `CRON_SECRET` in Vercel.
Opening a scanner on HISTORY also saves boxes for any order that has none yet; **⤓ Save boxes now** does it on demand.
Run it by hand: `curl -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron-boxes?force=1`.

### Raw / graded per box (v8.8)
`pending_scan_v8.8.sql` and `order_status_lookup.sql` (v2) add each box's raw and graded counts:
`1745 (2, 0 scanned, 2 raw, 0 graded, pending_scan)`. The order pop-up shows them as RAW (blue) and GRADED (purple)
pills next to the card count. With the older queries the box just shows its card count.

### Live sync
Every open copy of the app checks Neon every 4 seconds (`getSync`, a tiny count + last-change check) and redraws
only when something changed: claims, assigns, reassigns, unassigns, priorities and Done ticks show up on everyone's
screen within a few seconds, with a toast for EOD claims. If two people claim the same EOD order, the second one is
told who already has it. Metabase orders still come in with Refresh / AUTO.

### Scanner page sort
Default order: P1/P2/P3, then IPD (oldest first), then lowest bin. Click **Bins** to sort by bin (▲, ▼, then back to IPD).
An order in two or more bins shows as one amber chip, e.g. `#320 / #330`, and sits between its bins:
320, 320, 320/330, 330, 330/340, 340.
