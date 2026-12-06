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
`order_number` (or `number`, required), `total_bins`, `raw`, `graded`, `status`, `full_name`, `order_kind`, `due_date`, `in_process_days`, `category`, `priority` (P1/P2/P3), `url`, and scan progress: `scanned`, `total_cards`, `pct_scanned`, `first_scanned_by`, `first_scan_time`.
`order_kind` decides the pipeline: `slabpack_grade_and_vault` → Slabpack; `grade_and_vault_paid / grade_and_return_paid / grade_and_vault_promo / grade_and_return_promo` → Customers.

## If something's wrong
- **Still shows DEMO DATA:** `METABASE_API_KEY` or `DATABASE_URL` is missing, or you haven't redeployed.
- **Red error about Metabase:** the key can't run question 2636, or the question ID is wrong.
- **0 orders:** the status values in 2636 aren't exactly `pending_scan` / `pending_customer_support`. Set `WORKFLOW_STATUSES` to match, or `*`.

## Tabs
ORDERS · OVERVIEW · SCANNERS (each scanner's page, shareable with `?scanner=Name`) · ASSIGN · TEAM.
**CLEAR ALL ASSIGNMENTS** (top right) resets everything for a new day.
