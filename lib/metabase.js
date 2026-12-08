// Pulls the Workflow orders from a saved Metabase question and normalises
// the columns to the field names the UI expects.
const HOST = (process.env.METABASE_HOST || 'https://arena-club.metabaseapp.com').replace(/\/+$/, '');
const KEY = process.env.METABASE_API_KEY || '';
const QID = process.env.WORKFLOW_QUESTION_ID || '2636';

const ALIASES = {
  order_number: ['order_number', 'number', 'order', 'order_no'],
  total_bins: ['total_bins', 'bins', 'bin'],
  raw: ['raw', 'raw_cards'],
  graded: ['graded', 'graded_cards'],
  status: ['status', 'order_status'],
  full_name: ['full_name', 'name', 'customer'],
  order_kind: ['order_kind', 'kind'],
  due_date: ['due_date', 'due'],
  purchase_location: ['purchase_location', 'location'],
  in_process_days: ['in_process_days', 'ipd'],
  category: ['category', 'sport'],
  url: ['url', 'link'],
  boxes_by_bin: ['boxes_by_bin', 'boxes'],
  box_count: ['box_count'],
  boxes_scanned: ['boxes_scanned'],
  boxes_started: ['boxes_started'],
  scanned: ['scanned', 'cards_scanned'],
  total_cards: ['total_cards'],
  pct_scanned: ['pct_scanned', 'percent_scanned'],
  first_scanned_by: ['first_scanned_by', 'scanned_by'],
  first_scan_time: ['first_scan_time', 'first_scanned_at'],
  priority: ['priority', 'priority_flag', 'prio']
};

function norm(k) { return String(k).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); }
function num(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function str(v) { return v == null ? '' : String(v).trim(); }
function fmtDate(v) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return str(v);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function normPri(v) {
  const m = String(v == null ? '' : v).trim().toLowerCase().match(/^p?\s*([1-3])$/);
  return m ? 'p' + m[1] : '';
}

function configured() { return !!(HOST && KEY); }

// Always runs the question fresh (ignore_cache), so Refresh picks up orders that just came in.
async function queryFresh() {
  const res = await fetch(`${HOST}/api/card/${QID}/query`, {
    method: 'POST', cache: 'no-store',
    headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ignore_cache: true })
  });
  if (!res.ok) throw new Error(`Metabase question ${QID} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  if (j.status && j.status !== 'completed') throw new Error('Metabase query failed: ' + String(j.error || j.status).slice(0, 200));
  const cols = ((j.data && j.data.cols) || []).map(c => c.name || c.display_name);
  const data = (j.data && j.data.rows) || [];
  // The regular query endpoint stops at 2,000 rows; fall back to the export (no limit) if we hit it.
  if (data.length >= 2000) return null;
  return data.map(r => { const o = {}; cols.forEach((c, i) => { o[c] = r[i]; }); return o; });
}
async function queryExport() {
  const res = await fetch(`${HOST}/api/card/${QID}/query/json`, {
    method: 'POST', cache: 'no-store',
    headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
    body: '{}'
  });
  if (!res.ok) throw new Error(`Metabase question ${QID} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function fetchOrders() {
  let rows = await queryFresh();
  if (!rows) rows = await queryExport();
  if (!Array.isArray(rows)) throw new Error('Metabase returned an unexpected shape: ' + JSON.stringify(rows).slice(0, 200));

  // Defaults to the two Scan Queue statuses; set WORKFLOW_STATUSES=* to keep every status.
  const rawFilter = process.env.WORKFLOW_STATUSES || 'pending_scan,pending_customer_support';
  const statusFilter = rawFilter.trim() === '*' ? [] : rawFilter.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const out = [];
  for (const r of rows) {
    const n = {};
    for (const k of Object.keys(r)) n[norm(k)] = r[k];
    const get = f => { for (const a of ALIASES[f]) if (n[a] !== undefined) return n[a]; return undefined; };
    const order = str(get('order_number'));
    if (!order) continue;
    const status = str(get('status'));
    if (statusFilter.length && statusFilter.indexOf(status.toLowerCase()) === -1) continue;
    out.push({
      order_number: order,
      total_bins: str(get('total_bins')),
      raw: num(get('raw')),
      graded: num(get('graded')),
      status,
      full_name: str(get('full_name')),
      order_kind: str(get('order_kind')),
      due_date: fmtDate(get('due_date')),
      purchase_location: str(get('purchase_location')),
      in_process_days: num(get('in_process_days')),
      category: str(get('category')),
      url: str(get('url')),
      boxes_by_bin: str(get('boxes_by_bin')),
      box_count: num(get('box_count')),
      boxes_scanned: num(get('boxes_scanned')),
      boxes_started: num(get('boxes_started')),
      scanned: num(get('scanned')),
      total_cards: num(get('total_cards')),
      pct_scanned: num(get('pct_scanned')),
      first_scanned_by: str(get('first_scanned_by')),
      first_scan_time: str(get('first_scan_time')),
      priority: normPri(get('priority'))
    });
  }
  return out;
}

// Orders that left the Pending Scan question: their live status and box progress,
// from a second question with a Text variable {{order_numbers}} (comma separated).
const LOOKUP_QID = process.env.STATUS_LOOKUP_QUESTION_ID || '';
async function fetchLookup(numbers) {
  if (!LOOKUP_QID || !numbers || !numbers.length) return [];
  const res = await fetch(`${HOST}/api/card/${LOOKUP_QID}/query`, {
    method: 'POST', cache: 'no-store',
    headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ignore_cache: true, parameters: [{ type: 'category', target: ['variable', ['template-tag', 'order_numbers']], value: numbers.map(String).join(',') }] })
  });
  if (!res.ok) throw new Error(`Metabase lookup question ${LOOKUP_QID} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  const cols = ((j.data && j.data.cols) || []).map(c => String(c.name || c.display_name).toLowerCase());
  return ((j.data && j.data.rows) || []).map(r => {
    const o = {}; cols.forEach((c, i) => { o[c] = r[i]; });
    return {
      order_number: String(o.order_number || ''), status: String(o.status || '').toLowerCase(),
      total_cards: Number(o.total_cards) || 0, scanned: Number(o.scanned) || 0,
      all_scanned: o.all_scanned === true || o.all_scanned === 'true' || o.all_scanned === 1,
      boxes_by_bin: o.boxes_by_bin == null ? '' : String(o.boxes_by_bin)
    };
  });
}

module.exports = { fetchOrders, fetchLookup, configured, QID, LOOKUP_QID };
