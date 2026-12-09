// Save each order's current boxes (bins, boxes, box statuses) onto one history day.
// Boxes come from the main Metabase question for orders still pending scan, and from
// the status lookup question (STATUS_LOOKUP_QUESTION_ID) for orders that have moved on.
const mb = require('./metabase');
const db = require('./db');

function laDay(d) { return (d || new Date()).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }

async function saveBoxes(day, orderNumbers, overwrite) {
  const nums = (orderNumbers || []).map(String);
  if (!nums.length) return { orders: 0, saved: 0 };
  const found = {};
  try { (await mb.fetchOrders()).forEach(o => { if (o.boxes_by_bin) found[String(o.order_number)] = o.boxes_by_bin; }); } catch (e) { console.error('boxes: main question failed', e.message); }
  const rest = nums.filter(n => !found[n]);
  let warning = '';
  if (rest.length) {
    if (!mb.LOOKUP_QID) warning = 'STATUS_LOOKUP_QUESTION_ID is not set, so orders that left Pending Scan have no boxes';
    else {
      for (let i = 0; i < rest.length; i += 200) {
        (await mb.fetchLookup(rest.slice(i, i + 200))).forEach(r => { if (r.boxes_by_bin) found[r.order_number] = r.boxes_by_bin; });
      }
    }
  }
  const list = nums.filter(n => found[n]).map(n => ({ order_number: n, boxes_by_bin: found[n] }));
  const saved = await db.setDayBoxes(day, list, overwrite);
  return { orders: nums.length, saved, missing: nums.length - list.length, warning };
}

module.exports = { saveBoxes, laDay };
