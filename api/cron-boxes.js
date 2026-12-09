// Scheduled: Monday–Friday at 5:30 PM Los Angeles. Saves today's orders with their
// current boxes and box statuses into History, so past days show the boxes.
const db = require('../lib/db');
const { saveBoxes, laDay } = require('../lib/boxsave');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.CRON_SECRET && req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) return res.status(401).json({ error: 'unauthorized' });
  if (!db.configured()) return res.status(200).json({ skipped: 'no DATABASE_URL' });
  const now = new Date(), day = laDay(now);
  const wd = now.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Los_Angeles' });
  if ((wd === 'Sat' || wd === 'Sun') && !(req.query && req.query.force)) return res.status(200).json({ skipped: 'weekend', day });
  try {
    const r = await db.backfillDay(day);          // make sure every order on a list today is logged
    const b = await saveBoxes(day, r.orders, true); // 5:30 PM picture of the boxes wins
    return res.status(200).json({ day, added: r.added, ...b });
  } catch (e) { console.error('cron-boxes failed', e); return res.status(500).json({ error: e.message }); }
};
