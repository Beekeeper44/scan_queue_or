// Single RPC endpoint. Function names match the old Apps Script backend,
// so the UI logic carried over unchanged.
const mb = require('../lib/metabase');
const { saveBoxes } = require('../lib/boxsave');
const db = require('../lib/db');

const DEFAULT_SCANNERS = [
  'Connor Kangas', 'Aida Serratos', 'Colin Nichols', 'Garrett Woffinden', 'Eli Myers', 'Daniel Beaton', 'Marissa Figueroa', 'Jose De Los Santos', 'Joseph Carver', 'Jessica Hughes', 'Trevor Hunt', 'KC Johnson', 'Jackie Portillo', 'Dominic Pipkin', 'Isaiah Bird', 'Caleb McLean', 'EOD'
];
const SCANNERS = process.env.SCANNERS
  ? process.env.SCANNERS.split(',').map(s => s.trim()).filter(Boolean)
  : DEFAULT_SCANNERS;
const PIPELINE_SLABPACK = ['slabpack_grade_and_vault'];
const PIPELINE_CUSTOMERS = ['grade_and_vault_paid', 'grade_and_return_paid', 'grade_and_vault_promo', 'grade_and_return_promo'];

async function getWorkflowData() {
  const [orders, rows] = await Promise.all([mb.fetchOrders(), db.getAll()]);
  const assignments = {}, priorities = {}, done = {};
  const seen = {};
  orders.forEach(o => { seen[o.order_number] = true; });
  rows.forEach(r => {
    assignments[r.order_number] = r.scanner;
    if (r.priority) priorities[r.order_number] = r.priority;
    if (r.done) done[r.order_number] = true;
    // Assigned orders that dropped out of the Metabase question stay visible
    // from their saved snapshot, the way they stayed in the old master sheet.
    if (!seen[r.order_number] && r.snapshot) {
      orders.push(Object.assign({}, r.snapshot, { order_number: r.order_number, stale: true }));
      seen[r.order_number] = true;
    }
  });
  // Orders that left the question: look up where they are now (status, boxes, scanned).
  const stale = orders.filter(o => o.stale);
  if (stale.length) {
    try {
      const live = {};
      (await mb.fetchLookup(stale.map(o => o.order_number))).forEach(r => { live[r.order_number] = r; });
      stale.forEach(o => {
        const r = live[String(o.order_number)];
        if (!r) return;
        o.live_status = r.status;
        o.all_scanned = r.all_scanned;
        if (r.total_cards) { o.total_cards = r.total_cards; o.scanned = r.scanned; o.pct_scanned = Math.round(r.scanned * 1000 / r.total_cards) / 10; }
        if (r.boxes_by_bin) o.boxes_by_bin = r.boxes_by_bin;
      });
    } catch (e) { console.error('status lookup failed', e.message); }
  }
  // History: keep today's copy of each assigned order (boxes, statuses) up to date.
  try { await db.snapToday(orders.filter(o => assignments[o.order_number])); } catch (e) { console.error('history snapshot failed', e.message); }
  const kinds = {};
  orders.forEach(o => { if (o.order_kind) kinds[o.order_kind] = true; });
  const allKinds = Object.keys(kinds).sort();
  return {
    orders, scanners: SCANNERS, allKinds,
    slabpackKinds: allKinds.filter(k => PIPELINE_SLABPACK.includes(k)),
    customerKinds: allKinds.filter(k => PIPELINE_CUSTOMERS.includes(k)),
    otherKinds: allKinds.filter(k => !PIPELINE_SLABPACK.includes(k) && !PIPELINE_CUSTOMERS.includes(k)),
    assignments, priorities, done,
    questionId: mb.QID, fetchedAt: new Date().toISOString()
  };
}

const FNS = {
  getWorkflowData,
  assignOrders: async (nums, scanner, snaps) => {
    if (!SCANNERS.includes(scanner)) throw new Error('Unknown scanner: ' + scanner);
    return { success: true, added: await db.assign(nums || [], scanner, snaps) };
  },
  reassignOrder: async (on, from, to) => {
    const n = await db.reassign(on, from, to);
    if (!n) {
      const now = await db.whoHas(on);
      if (now && from === 'EOD') return { error: on + ' was already claimed by ' + now, taken: now };
      return { error: now ? on + ' is now with ' + now : 'Order not found for ' + from, taken: now };
    }
    return { success: true };
  },
  bulkReassignOrders: async (moves, to) => ({ success: true, moved: await db.bulkReassign(moves || [], to) }),
  unassignOrders: async (nums) => ({ success: true, removed: await db.unassign(nums || []) }),
  unassignScanner: async (s) => ({ success: true, removed: await db.unassignScanner(s) }),
  setPriority: async (on, p) => {
    if (p && !['p1', 'p2', 'p3'].includes(p)) throw new Error('Bad priority');
    if (!(await db.setPriority(on, p))) return { error: 'Order not found in assignments' };
    return { success: true };
  },
  setDone: async (on, d) => {
    if (!(await db.setDone(on, d))) return { error: 'Order not found in assignments' };
    return { success: true };
  },
  removeAllAssignments: async () => ({ success: true, removed: await db.removeAll() }),
  getHistory: async (from, to) => {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(from) || !re.test(to)) throw new Error('Bad dates');
    return { rows: await db.getHistory(from, to) };
  },
  getHistoryOrders: async (scanner, from, to) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw new Error('Bad date');
    if (typeof scanner !== 'string' || !scanner) throw new Error('Bad scanner');
    return { rows: await db.getHistoryOrders(scanner, from, to) };
  },
  // One-time fill of a past day (e.g. Dec 7, before box details were saved).
  // Fill a past day: orders from saved assignments, then their current boxes.
  backfillDay: async (day) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) throw new Error('Bad date');
    const r = await db.backfillDay(day);
    const b = await saveBoxes(day, r.orders, false);
    return { success: true, added: r.added, orders: r.orders.length, boxes: b.saved, missing: b.missing, warning: b.warning };
  },
  // Remember the boxes for some orders on a day right now (used when a history order has none).
  saveDayBoxes: async (day, nums) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) throw new Error('Bad date');
    const b = await saveBoxes(day, (nums || []).slice(0, 500), false);
    return { success: true, boxes: b.saved, missing: b.missing, warning: b.warning };
  },
  // Polled every few seconds by every open app: returns the assignments only when they changed.
  getSync: async (v) => {
    const cur = await db.getSync();
    if (cur === v) return { v: cur, same: true };
    const assignments = {}, priorities = {}, done = {};
    (await db.getRows()).forEach(r => { assignments[r.order_number] = r.scanner; if (r.priority) priorities[r.order_number] = r.priority; if (r.done) done[r.order_number] = true; });
    return { v: cur, assignments, priorities, done };
  },
  getProfiles: async () => {
    const out = {};
    (await db.getProfiles()).forEach(r => { out[r.scanner] = { color: r.color, avatar: r.avatar, banner: r.banner }; });
    return out;
  },
  setProfile: async (scanner, p) => {
    if (!SCANNERS.includes(scanner)) throw new Error('Unknown scanner: ' + scanner);
    p = p || {};
    if (p.color && !/^#[0-9a-f]{6}$/i.test(p.color)) throw new Error('Bad color');
    for (const k of ['avatar', 'banner']) {
      if (p[k] && !/^data:image\/(jpeg|png|webp);base64,/.test(p[k])) throw new Error('Bad image');
      if (p[k] && p[k].length > 900000) throw new Error('Image too large');
    }
    return db.setProfile(scanner, p.color, p.avatar, p.banner);
  }
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  const pass = process.env.APP_PASSWORD;
  if (pass && req.headers['x-app-pass'] !== pass) return res.status(401).json({ ok: false, error: 'Password required' });
  if (!mb.configured() || !db.configured()) return res.status(200).json({ demo: true });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const fn = FNS[body && body.fn];
  if (!fn) return res.status(400).json({ ok: false, error: 'Unknown function' });
  try {
    const result = await fn.apply(null, Array.isArray(body.args) ? body.args : []);
    res.status(200).json({ ok: true, result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
