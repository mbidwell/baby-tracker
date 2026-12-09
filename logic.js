// Pure logic: no DOM, no storage, no network. Every input is passed in (including "now").
// Loaded as a plain script in the app (window.BTL) and by Node for tests (tests/logic.test.mjs).
(function (root) {
  const MIN = 60000, HR = 3600000, DAY = 86400000;
  const pad2 = (n) => String(n).padStart(2, '0');
  const t = (d) => new Date(d).getTime();

  // "2h 14m" style, minutes padded (live timers)
  function fmtDur(ms) {
    ms = Math.max(0, ms);
    const m = Math.floor(ms / MIN), h = Math.floor(m / 60), r = m % 60;
    if (h > 0) return h + 'h ' + pad2(r) + 'm';
    return m + 'm';
  }
  // "16m", "1h 20m", "2h" (totals, charts, summaries)
  function fmtHM(ms) {
    const m = Math.round(Math.max(0, ms) / MIN), h = Math.floor(m / 60), r = m % 60;
    if (h === 0) return m + 'm';
    return r === 0 ? h + 'h' : h + 'h ' + r + 'm';
  }
  // "in 25m", "in 3d 2h", "1h 05m overdue"
  function fmtCountdown(ms) {
    const a = Math.abs(ms);
    const s = a >= 48 * HR ? Math.floor(a / DAY) + 'd ' + Math.floor((a % DAY) / HR) + 'h' : fmtDur(a);
    return ms >= 0 ? 'in ' + s : s + ' overdue';
  }
  // How long past due: at least "1m", days once it reaches 2 days
  function fmtOver(ms) {
    const m = Math.max(1, Math.floor(ms / MIN));
    if (m >= 2880) return Math.floor(m / 1440) + 'd';
    const h = Math.floor(m / 60), r = m % 60;
    return h > 0 ? h + 'h ' + pad2(r) + 'm' : m + 'm';
  }

  // Typical gap between feeds. events: newest first. Uses the last 8 feeds, kept to 2–4 h
  // so one long overnight gap can't blow up the gauge. Falls back to the target setting.
  function feedGapMs(events, targetHours) {
    const f = events.filter((e) => e.type === 'feed').slice(0, 8);
    if (f.length >= 2) {
      let sum = 0;
      for (let i = 0; i < f.length - 1; i++) sum += t(f[i].started_at) - t(f[i + 1].started_at);
      return Math.min(4 * HR, Math.max(2 * HR, sum / (f.length - 1)));
    }
    return (parseFloat(targetHours) || 3) * HR;
  }

  // Milliseconds of event e inside [from, to). An open event runs until now.
  function overlap(e, from, to, now) {
    const s = t(e.started_at);
    const en = e.ended_at ? t(e.ended_at) : now;
    return Math.max(0, Math.min(en, to) - Math.max(s, from));
  }

  // Totals for one day. Feeds and diapers count by start time; sleep counts the part inside the day.
  function dayStats(events, dayStartMs, now) {
    const from = dayStartMs, to = from + DAY;
    const evs = events.filter((e) => { const s = t(e.started_at); return s >= from && s < to; });
    const feeds = evs.filter((e) => e.type === 'feed');
    const diapers = evs.filter((e) => e.type === 'diaper');
    return {
      feeds: feeds.length,
      oz: feeds.reduce((a, e) => a + (+e.amount_oz || 0), 0),
      wet: diapers.filter((e) => e.diaper_kind === 'wet' || e.diaper_kind === 'both').length,
      dirty: diapers.filter((e) => e.diaper_kind === 'dirty' || e.diaper_kind === 'both').length,
      sleepMs: events.filter((e) => e.type === 'sleep').reduce((a, e) => a + overlap(e, from, to, now), 0)
    };
  }

  // Next due time for a repeating task, always after now. null for one-off tasks.
  function nextDue(task, now) {
    if (task.recurrence === 'none') return null;
    const step = task.recurrence === 'daily' ? DAY : task.recurrence === 'weekly' ? 7 * DAY : (task.interval_hours || 4) * HR;
    let d = t(task.due_at) + step;
    while (d <= now) d += step;
    return new Date(d);
  }

  function recurLabel(task) {
    if (task.recurrence === 'daily') return 'Daily';
    if (task.recurrence === 'weekly') return 'Weekly';
    if (task.recurrence === 'every_n_hours') return 'Every ' + (task.interval_hours || '?') + ' h';
    return '';
  }

  // Calendar file (.ics) pieces
  const icsStamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  function rruleFor(task) {
    if (task.recurrence === 'daily') return 'FREQ=DAILY';
    if (task.recurrence === 'weekly') return 'FREQ=WEEKLY';
    if (task.recurrence === 'every_n_hours') return 'FREQ=HOURLY;INTERVAL=' + (task.interval_hours || 4);
    return '';
  }
  const icsEsc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

  // A finished sleep worth celebrating: at least 3 hours, and longer than every earlier finished sleep.
  // Returns its length in ms, or 0. Deleted rows never count.
  const RECORD_MIN = 3 * HR;
  function sleepRecord(events, sleep) {
    if (!sleep || sleep.type !== 'sleep' || !sleep.ended_at || sleep.deleted_at) return 0;
    const len = t(sleep.ended_at) - t(sleep.started_at);
    if (len < RECORD_MIN) return 0;
    for (const e of events) {
      if (e === sleep || e.id === sleep.id || e.type !== 'sleep' || !e.ended_at || e.deleted_at) continue;
      if (t(e.ended_at) - t(e.started_at) >= len) return 0;
    }
    return len;
  }

  const L = { MIN, HR, DAY, pad2, fmtDur, fmtHM, fmtCountdown, fmtOver, feedGapMs, overlap, dayStats, nextDue, recurLabel, icsStamp, rruleFor, icsEsc, sleepRecord };
  if (typeof module === 'object' && module.exports) module.exports = L;
  else root.BTL = L;
})(this);
