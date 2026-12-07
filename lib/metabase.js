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

async function fetchOrders() {
  const res = await fetch(`${HOST}/api/card/${QID}/query/json`, {
    method: 'POST',
    headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
    body: '{}'
  });
  if (!res.ok) throw new Error(`Metabase question ${QID} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = await res.json();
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

module.exports = { fetchOrders, configured, QID };
