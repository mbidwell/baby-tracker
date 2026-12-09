// Run from the repo folder: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import L from '../logic.js';

const { MIN, HR, DAY } = L;
const at = (ms) => new Date(ms).toISOString();
const NOW = Date.parse('2026-03-10T12:00:00Z');

test('fmtDur pads minutes once there are hours', () => {
  assert.equal(L.fmtDur(0), '0m');
  assert.equal(L.fmtDur(-5 * MIN), '0m');
  assert.equal(L.fmtDur(59 * MIN + 59000), '59m');
  assert.equal(L.fmtDur(2 * HR + 4 * MIN), '2h 04m');
});

test('fmtHM rounds to the minute and drops zero minutes', () => {
  assert.equal(L.fmtHM(16 * MIN), '16m');
  assert.equal(L.fmtHM(80 * MIN), '1h 20m');
  assert.equal(L.fmtHM(2 * HR), '2h');
  assert.equal(L.fmtHM(119.6 * MIN), '2h');
});

test('fmtCountdown says in / overdue and switches to days at 48h', () => {
  assert.equal(L.fmtCountdown(25 * MIN), 'in 25m');
  assert.equal(L.fmtCountdown(-(65 * MIN)), '1h 05m overdue');
  assert.equal(L.fmtCountdown(47 * HR), 'in 47h 00m');
  assert.equal(L.fmtCountdown(3 * DAY + 2 * HR), 'in 3d 2h');
});

test('fmtOver is at least 1m and shows days from 2 days', () => {
  assert.equal(L.fmtOver(0), '1m');
  assert.equal(L.fmtOver(90 * MIN), '1h 30m');
  assert.equal(L.fmtOver(2 * DAY + 5 * HR), '2d');
});

test('feedGapMs averages recent feeds, kept between 2 and 4 hours', () => {
  const feeds = (gapH, n) => Array.from({ length: n }, (_, i) => ({ type: 'feed', started_at: at(NOW - i * gapH * HR) }));
  assert.equal(L.feedGapMs(feeds(3, 5), 3), 3 * HR);
  assert.equal(L.feedGapMs(feeds(1, 5), 3), 2 * HR);
  assert.equal(L.feedGapMs(feeds(6, 5), 3), 4 * HR);
});

test('feedGapMs ignores other events and only looks at the last 8 feeds', () => {
  const evs = [];
  for (let i = 0; i < 8; i++) evs.push({ type: 'feed', started_at: at(NOW - i * 2.5 * HR) }, { type: 'diaper', started_at: at(NOW - i * 2.5 * HR) });
  evs.push({ type: 'feed', started_at: at(NOW - 100 * HR) });
  assert.equal(L.feedGapMs(evs, 3), 2.5 * HR);
});

test('feedGapMs falls back to the target with fewer than 2 feeds', () => {
  assert.equal(L.feedGapMs([], '2.5'), 2.5 * HR);
  assert.equal(L.feedGapMs([{ type: 'feed', started_at: at(NOW) }], null), 3 * HR);
});

test('overlap clips to the window and runs open events to now', () => {
  const e = { started_at: at(NOW - 3 * HR), ended_at: at(NOW - 1 * HR) };
  assert.equal(L.overlap(e, NOW - 2 * HR, NOW, NOW), HR);
  assert.equal(L.overlap(e, NOW - 10 * HR, NOW - 5 * HR, NOW), 0);
  assert.equal(L.overlap({ started_at: at(NOW - 30 * MIN) }, NOW - HR, NOW + HR, NOW), 30 * MIN);
});

test('dayStats counts feeds, oz, diapers and sleep across midnight', () => {
  const day = Date.parse('2026-03-09T00:00:00Z');
  const evs = [
    { type: 'feed', started_at: at(day + 2 * HR), amount_oz: '2.5' },
    { type: 'feed', started_at: at(day + 5 * HR), amount_oz: null },
    { type: 'feed', started_at: at(day - MIN), amount_oz: 9 },
    { type: 'diaper', started_at: at(day + HR), diaper_kind: 'wet' },
    { type: 'diaper', started_at: at(day + 3 * HR), diaper_kind: 'both' },
    { type: 'diaper', started_at: at(day + 4 * HR), diaper_kind: 'dirty' },
    { type: 'sleep', started_at: at(day - HR), ended_at: at(day + HR) },
    { type: 'sleep', started_at: at(day + DAY - 30 * MIN), ended_at: at(day + DAY + HR) }
  ];
  assert.deepEqual(L.dayStats(evs, day, NOW), { feeds: 2, oz: 2.5, wet: 2, dirty: 2, sleepMs: 90 * MIN });
});

test('nextDue skips past missed times and is always after now', () => {
  assert.equal(L.nextDue({ recurrence: 'none', due_at: at(NOW) }, NOW), null);
  assert.equal(L.nextDue({ recurrence: 'daily', due_at: at(NOW - 3 * DAY - HR) }, NOW).getTime(), NOW + DAY - HR);
  assert.equal(L.nextDue({ recurrence: 'weekly', due_at: at(NOW + HR) }, NOW).getTime(), NOW + HR + 7 * DAY);
  assert.equal(L.nextDue({ recurrence: 'every_n_hours', interval_hours: 3, due_at: at(NOW - 4 * HR) }, NOW).getTime(), NOW + 2 * HR);
  assert.equal(L.nextDue({ recurrence: 'every_n_hours', due_at: at(NOW) }, NOW).getTime(), NOW + 4 * HR);
});

test('repeat labels and calendar rules match', () => {
  assert.equal(L.recurLabel({ recurrence: 'every_n_hours', interval_hours: 6 }), 'Every 6 h');
  assert.equal(L.recurLabel({ recurrence: 'none' }), '');
  assert.equal(L.rruleFor({ recurrence: 'daily' }), 'FREQ=DAILY');
  assert.equal(L.rruleFor({ recurrence: 'every_n_hours' }), 'FREQ=HOURLY;INTERVAL=4');
  assert.equal(L.rruleFor({ recurrence: 'none' }), '');
});

test('ics text is escaped and stamped in UTC', () => {
  assert.equal(L.icsEsc('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.equal(L.icsEsc(null), '');
  assert.equal(L.icsStamp('2026-03-10T12:05:09.123Z'), '20260310T120509Z');
});

test('sleepRecord: only a 3h+ sleep longer than every earlier one', () => {
  const sl = (id, startH, lenMin, extra = {}) => ({ id, type: 'sleep', started_at: at(NOW + startH * HR), ended_at: at(NOW + startH * HR + lenMin * MIN), ...extra });
  const old = [sl('a', -48, 150), sl('b', -24, 200)];
  assert.equal(L.sleepRecord(old, sl('c', 0, 170)), 0, 'under 3h never counts');
  assert.equal(L.sleepRecord(old, sl('c', 0, 190)), 0, 'shorter than the record (200m)');
  assert.equal(L.sleepRecord(old, sl('c', 0, 200)), 0, 'a tie is not a new record');
  assert.equal(L.sleepRecord(old, sl('c', 0, 241)), 241 * MIN);
  const c = sl('c', 0, 241);
  assert.equal(L.sleepRecord([...old, c], c), 241 * MIN, 'the sleep itself in the list is ignored');
  assert.equal(L.sleepRecord([sl('d', -5, 300, { deleted_at: at(NOW) })], c), 241 * MIN, 'deleted sleeps do not hold the record');
  assert.equal(L.sleepRecord(old, { ...c, ended_at: null }), 0, 'an open sleep is not finished');
  assert.equal(L.sleepRecord(old, { ...c, type: 'tummy' }), 0);
});
