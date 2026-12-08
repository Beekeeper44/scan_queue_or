// Neon storage for assignments, priorities and done checks.
const { neon } = require('@neondatabase/serverless');
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
let ready = false;

async function init() {
  if (ready) return;
  await sql`CREATE TABLE IF NOT EXISTS sq_assignments (
    order_number text PRIMARY KEY,
    scanner      text NOT NULL,
    priority     text NOT NULL DEFAULT '',
    done         boolean NOT NULL DEFAULT false,
    snapshot     jsonb,
    assigned_at  timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
  )`;
  await sql`CREATE INDEX IF NOT EXISTS sq_assignments_scanner_idx ON sq_assignments (scanner)`;
  // When an order was ticked Done (internal time stamp for History).
  await sql`ALTER TABLE sq_assignments ADD COLUMN IF NOT EXISTS done_at timestamptz`;
  await sql`UPDATE sq_assignments SET done_at = updated_at WHERE done AND done_at IS NULL`;
  // Scanner profile: banner colour, avatar photo, banner photo (small JPEG data URLs).
  await sql`CREATE TABLE IF NOT EXISTS sq_profiles (
    scanner    text PRIMARY KEY,
    color      text NOT NULL DEFAULT '',
    avatar     text NOT NULL DEFAULT '',
    banner     text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  )`;
  // History: one row per order per day it was on someone's list (kept after Clear all).
  // done = ticked Done that day. Orders done on an earlier day are not copied forward.
  await sql`CREATE TABLE IF NOT EXISTS sq_work_log (
    order_number text NOT NULL,
    day          date NOT NULL,
    scanner      text NOT NULL,
    raw          int  NOT NULL DEFAULT 0,
    graded       int  NOT NULL DEFAULT 0,
    bins         text NOT NULL DEFAULT '',
    order_kind   text NOT NULL DEFAULT '',
    done         boolean NOT NULL DEFAULT false,
    done_at      timestamptz,
    assigned_at  timestamptz,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (order_number, day)
  )`;
  await sql`ALTER TABLE sq_work_log ADD COLUMN IF NOT EXISTS done_at timestamptz`;
  await sql`ALTER TABLE sq_work_log ADD COLUMN IF NOT EXISTS assigned_at timestamptz`;
  await sql`CREATE INDEX IF NOT EXISTS sq_work_log_day_idx ON sq_work_log (day)`;
  ready = true;
}

// Copy current assignments into today's work log. Not-done orders are always
// logged for today; done orders only update a row that already exists today.
async function logToday(nums) {
  try { await logTodayRaw(nums); } catch (e) { console.error('work log sync failed', e.message); }
}
async function logTodayRaw(nums) {
  const list = nums ? nums.map(String) : null;
  // Log for today: every order not done yet, plus every order ticked Done today
  // (by its done_at time stamp, Los Angeles time). Orders done on an earlier day stay on that day.
  await sql`INSERT INTO sq_work_log (order_number, day, scanner, raw, graded, bins, order_kind, done, done_at, assigned_at)
    SELECT order_number, (now() AT TIME ZONE 'America/Los_Angeles')::date, scanner,
      COALESCE(NULLIF(snapshot->>'raw','')::numeric::int, 0), COALESCE(NULLIF(snapshot->>'graded','')::numeric::int, 0),
      COALESCE(snapshot->>'total_bins', ''), COALESCE(snapshot->>'order_kind', ''), done, done_at, assigned_at
    FROM sq_assignments WHERE scanner <> '' AND (${list}::text[] IS NULL OR order_number = ANY(${list}::text[]))
      AND (NOT done OR (done_at AT TIME ZONE 'America/Los_Angeles')::date = (now() AT TIME ZONE 'America/Los_Angeles')::date)
    ON CONFLICT (order_number, day) DO UPDATE SET scanner = EXCLUDED.scanner, done = EXCLUDED.done, done_at = EXCLUDED.done_at,
      raw = EXCLUDED.raw, graded = EXCLUDED.graded, bins = EXCLUDED.bins, order_kind = EXCLUDED.order_kind, updated_at = now()`;
}

async function getAll() {
  await init();
  await logToday();
  return sql`SELECT order_number, scanner, priority, done, snapshot FROM sq_assignments`;
}

async function assign(orderNumbers, scanner, snapshots) {
  await init();
  const nums = orderNumbers.map(String);
  const snaps = nums.map(n => JSON.stringify((snapshots && snapshots[n]) || null));
  // Re-assigning keeps the priority but resets done.
  await sql`INSERT INTO sq_assignments (order_number, scanner, snapshot)
    SELECT o, ${scanner}, s::jsonb FROM unnest(${nums}::text[], ${snaps}::text[]) AS t(o, s)
    ON CONFLICT (order_number) DO UPDATE
      SET scanner = EXCLUDED.scanner, done = false,
          snapshot = COALESCE(EXCLUDED.snapshot, sq_assignments.snapshot), updated_at = now()`;
  await logToday(nums);
  return nums.length;
}

async function reassign(order, from, to) {
  await init();
  const r = await sql`UPDATE sq_assignments SET scanner = ${to}, updated_at = now()
    WHERE order_number = ${String(order)} AND scanner = ${from} RETURNING order_number`;
  if (r.length) await logToday([order]);
  return r.length;
}

async function bulkReassign(moves, to) {
  await init();
  const orders = moves.map(m => String(m.order));
  const froms = moves.map(m => String(m.scanner));
  const r = await sql`UPDATE sq_assignments a SET scanner = ${to}, updated_at = now()
    FROM unnest(${orders}::text[], ${froms}::text[]) AS m(o, f)
    WHERE a.order_number = m.o AND a.scanner = m.f RETURNING a.order_number`;
  if (r.length) await logToday(r.map(x => x.order_number));
  return r.length;
}

async function unassignScanner(scanner) {
  await init();
  const r = await sql`DELETE FROM sq_assignments WHERE scanner = ${scanner} RETURNING order_number`;
  await sql`DELETE FROM sq_work_log WHERE scanner = ${scanner} AND NOT done
    AND day = (now() AT TIME ZONE 'America/Los_Angeles')::date`;
  return r.length;
}

async function unassign(orderNumbers) {
  await init();
  const nums = (orderNumbers || []).map(String);
  const r = await sql`DELETE FROM sq_assignments WHERE order_number = ANY(${nums}::text[]) RETURNING order_number`;
  // Taken off a list today and not done: drop it from today's history too.
  await sql`DELETE FROM sq_work_log WHERE order_number = ANY(${nums}::text[]) AND NOT done
    AND day = (now() AT TIME ZONE 'America/Los_Angeles')::date`;
  return r.length;
}

async function setPriority(order, priority) {
  await init();
  const r = await sql`UPDATE sq_assignments SET priority = ${priority || ''}, updated_at = now()
    WHERE order_number = ${String(order)} RETURNING order_number`;
  return r.length;
}

async function setDone(order, done) {
  await init();
  const r = await sql`UPDATE sq_assignments SET done = ${!!done}, updated_at = now(),
      done_at = CASE WHEN ${!!done} THEN now() ELSE NULL END
    WHERE order_number = ${String(order)} RETURNING order_number`;
  if (!r.length) return 0;
  // Ticking Done always lands on today's row (insert it if the order wasn't logged yet).
  await sql`INSERT INTO sq_work_log (order_number, day, scanner, raw, graded, bins, order_kind, done, done_at, assigned_at)
    SELECT order_number, (now() AT TIME ZONE 'America/Los_Angeles')::date, scanner,
      COALESCE(NULLIF(snapshot->>'raw','')::numeric::int, 0), COALESCE(NULLIF(snapshot->>'graded','')::numeric::int, 0),
      COALESCE(snapshot->>'total_bins', ''), COALESCE(snapshot->>'order_kind', ''), done, done_at, assigned_at
    FROM sq_assignments WHERE order_number = ${String(order)}
    ON CONFLICT (order_number, day) DO UPDATE SET done = EXCLUDED.done, done_at = EXCLUDED.done_at, scanner = EXCLUDED.scanner, updated_at = now()`;
  return r.length;
}

// Every logged order between two dates (inclusive, YYYY-MM-DD). The page adds them up.
async function getHistory(from, to) {
  await init();
  return sql`SELECT order_number, to_char(day, 'YYYY-MM-DD') AS day, scanner, raw, graded, bins, order_kind, done, done_at, assigned_at
    FROM sq_work_log WHERE day BETWEEN ${from}::date AND ${to}::date ORDER BY day, scanner`;
}

async function removeAll() {
  await init();
  const r = await sql`DELETE FROM sq_assignments RETURNING order_number`;
  return r.length;
}

async function getProfiles() {
  await init();
  return sql`SELECT scanner, color, avatar, banner FROM sq_profiles`;
}

async function setProfile(scanner, color, avatar, banner) {
  await init();
  if (color) {
    const taken = await sql`SELECT scanner FROM sq_profiles WHERE lower(color) = lower(${color}) AND scanner <> ${scanner}`;
    if (taken.length) return { error: 'That color is already used by ' + taken[0].scanner };
  }
  await sql`INSERT INTO sq_profiles (scanner, color, avatar, banner) VALUES (${scanner}, ${color || ''}, ${avatar || ''}, ${banner || ''})
    ON CONFLICT (scanner) DO UPDATE SET color = EXCLUDED.color, avatar = EXCLUDED.avatar, banner = EXCLUDED.banner, updated_at = now()`;
  return { success: true };
}

module.exports = { getHistory, getProfiles, setProfile, configured: () => !!sql, getAll, assign, reassign, bulkReassign, unassignScanner, unassign, setPriority, setDone, removeAll };
