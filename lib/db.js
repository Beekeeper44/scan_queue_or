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
  // Scanner profile: banner colour, avatar photo, banner photo (small JPEG data URLs).
  await sql`CREATE TABLE IF NOT EXISTS sq_profiles (
    scanner    text PRIMARY KEY,
    color      text NOT NULL DEFAULT '',
    avatar     text NOT NULL DEFAULT '',
    banner     text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  )`;
  ready = true;
}

async function getAll() {
  await init();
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
  return nums.length;
}

async function reassign(order, from, to) {
  await init();
  const r = await sql`UPDATE sq_assignments SET scanner = ${to}, updated_at = now()
    WHERE order_number = ${String(order)} AND scanner = ${from} RETURNING order_number`;
  return r.length;
}

async function bulkReassign(moves, to) {
  await init();
  const orders = moves.map(m => String(m.order));
  const froms = moves.map(m => String(m.scanner));
  const r = await sql`UPDATE sq_assignments a SET scanner = ${to}, updated_at = now()
    FROM unnest(${orders}::text[], ${froms}::text[]) AS m(o, f)
    WHERE a.order_number = m.o AND a.scanner = m.f RETURNING a.order_number`;
  return r.length;
}

async function unassignScanner(scanner) {
  await init();
  const r = await sql`DELETE FROM sq_assignments WHERE scanner = ${scanner} RETURNING order_number`;
  return r.length;
}

async function unassign(orderNumbers) {
  await init();
  const nums = (orderNumbers || []).map(String);
  const r = await sql`DELETE FROM sq_assignments WHERE order_number = ANY(${nums}::text[]) RETURNING order_number`;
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
  const r = await sql`UPDATE sq_assignments SET done = ${!!done}, updated_at = now()
    WHERE order_number = ${String(order)} RETURNING order_number`;
  return r.length;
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

module.exports = { getProfiles, setProfile, configured: () => !!sql, getAll, assign, reassign, bulkReassign, unassignScanner, unassign, setPriority, setDone, removeAll };
