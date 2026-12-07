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
