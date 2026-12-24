import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { test, assert } from './run.js';
import { getPlannedVehicle, isRosterDayOff, isValidVehicle } from '../js/planned-shifts.js';
import { calcDailySales } from '../js/payroll.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(resolve(here, '../index.html'), 'utf8');

function renderCalendarSource() {
  const start = html.indexOf('function renderCalendar(drives, range, rosterDriveDates) {');
  const end = html.indexOf('\nfunction formatNextShift(', start);
  assert.notEqual(start, -1, 'renderCalendar must exist');
  assert.notEqual(end, -1, 'renderCalendar must end before formatNextShift');
  return html.slice(start, end);
}

test('home sales cells follow the recorded vehicle, including when it differs from the plan', () => {
  const dates = ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'];
  const card = { style: {} };
  const config = {shifts: {expandedDates: dates, plannedVehicles: {
    [dates[0]]: 'premium', [dates[1]]: 'japantaxi', [dates[2]]: 'premium',
    [dates[3]]: 'japantaxi', [dates[4]]: 'premium',
  }}};
  const scope = {
    config, document: {getElementById: () => card}, eachDateInRange: () => dates,
    todayIso: () => dates[0], isHoliday: () => false, formatNextShift: d => d,
    getPlannedVehicle, isValidVehicle, calcDailySales, isRosterDayOff,
    pickWeatherIcon: () => '', shortYen: String,
  };
  const render = new Function(...Object.keys(scope), renderCalendarSource() + '\nreturn renderCalendar;')(...Object.values(scope));
  render(['japantaxi', 'premium', undefined].map((vehicleType, i) =>
    ({date: dates[i], vehicleType, totalSales: 90000 + i})), {start:dates[0], end:dates[4]}, []);
  const cells = card.innerHTML.split('<div class="cal-cell ').slice(1).filter(s => !s.startsWith('dim'));
  assert.match(cells[0], /^actual japantaxi today".*detail\.html\?date=2026-12-24.*>J<\/span>.*>90000</);
  assert.match(cells[1], /^actual premium".*>P<\/span>.*>90001</);
  assert.match(cells[2], /^actual".*>90002</);
  assert.doesNotMatch(cells[2], /vt-badge/);
  assert.match(cells[3], /^planned japantaxi".*予定/);
  assert.match(cells[4], /^planned premium".*予定/);
});

function renderSource() {
  // 引数の有無で壊れないように「関数名まで」で探す。
  // 2026-09-01: render が引数を取るようになり(async function render(drivesPromise))、
  // 'async function render() {' の完全一致で探していたこのテストが常に赤になっていた。
  // 実装の不具合ではなくテストの追従漏れだったが、赤が居座ると本物の退行に気づけない。
  // 期間の並行読み込みは fetchRenderDrives() へ切り出されたので、そこから含めて見る
  // (render 本体は await (drivesPromise || fetchRenderDrives()) を呼ぶだけになった)。
  const start = html.indexOf('function fetchRenderDrives()');
  const end = html.indexOf('\nfunction selectedMetricIds()', start);
  assert.notEqual(start, -1, 'fetchRenderDrives / render must exist');
  assert.notEqual(end, -1, 'render must end before selectedMetricIds');
  return html.slice(start, end);
}

test('home calendar renders automatic roster days off without changing existing states', () => {
  const calendar = renderCalendarSource();
  const render = renderSource();

  assert.match(
    html,
    /import\s*{[^}]*\bisRosterDayOff\b[^}]*}\s*from\s*'\.\/js\/planned-shifts\.js';/,
    'imports isRosterDayOff from planned-shifts.js',
  );
  // 当月度と前後月度を同時に取り、前後だけは失敗しても空配列に落とす。
  // 取得の並びは fetchRenderDrives() へ、受け取りは render() へ分かれたので、
  // 「どの関数に書いてあるか」ではなく「その形になっているか」で見る。
  assert.match(
    render,
    /Promise\.all\(\[\s*getDrivesForMonth\(viewPeriod\),\s*getDrivesForMonth\(shiftBillingPeriod\(viewPeriod, -1\)\)\.catch\(\(\) => \[\]\),\s*getDrivesForMonth\(shiftBillingPeriod\(viewPeriod, 1\)\)\.catch\(\(\) => \[\]\),\s*\]\)/s,
    'loads current and adjacent billing periods concurrently while only adjacent failures degrade to empty arrays',
  );
  assert.match(
    render,
    /const \[rawDrives, previousRosterDrives, nextRosterDrives\] = await /,
    'render receives the three period results',
  );
  assert.match(
    render,
    /const rosterDriveDates = \[\.\.\.new Set\(\[\.\.\.previousRosterDrives, \.\.\.rawDrives, \.\.\.nextRosterDrives\]\.map\(d => d\.date\)\)\];/,
    'deduplicates previous, current, and next actual dates for roster boundaries',
  );
  assert.match(render, /renderCalendar\(drives, range, rosterDriveDates\);/, 'passes roster evidence separately from current-period drives');
  assert.match(html, /function renderCalendar\(drives, range, rosterDriveDates\) \{/, 'accepts roster boundary dates separately');
  assert.match(calendar, /for \(const d of drives\) driveByDate\[d\.date\] = d;/, 'builds actual cells from current-period drives only');
  assert.match(
    calendar,
    /const isPlanned = plannedSet\.has\(iso\) && iso >= today;/,
    'uses a future-only planned predicate for calendar UI state',
  );
  assert.match(
    calendar,
    /const isDayOff = !drive && !isPaid && !isPlanned\s*&& isRosterDayOff\(iso, rosterDriveDates, plannedSet, today\);/,
    'checks public holiday eligibility using today as the past-plan cutoff',
  );

  const actualIndex = calendar.indexOf("cls.push('actual')");
  const paidIndex = calendar.indexOf("cls.push('paid')");
  const plannedIndex = calendar.indexOf("cls.push('planned')");
  const dayOffIndex = calendar.indexOf("cls.push('roster-day-off')");
  assert.ok(actualIndex < paidIndex && paidIndex < plannedIndex && plannedIndex < dayOffIndex, 'keeps actual, paid, planned, then day-off precedence');
  assert.match(calendar, /else if \(isPlanned\) \{\s*cls\.push\('planned'\);/, 'uses the planned UI predicate for classes');
  assert.match(calendar, /else if \(isPlanned\) \{\s*inner = `<div class="\$\{dayCls\}">\$\{day\}<\/div><div class="tag">予定<\/div>`;/, 'uses the planned UI predicate for labels');
  assert.doesNotMatch(calendar, /isPlanned && iso >= today/, 'does not apply a redundant future check after defining isPlanned');
  assert.match(calendar, /else if \(isDayOff\) \{\s*cls\.push\('roster-day-off'\);/, 'applies roster-day-off class');
  assert.match(calendar, /else if \(isDayOff\) \{\s*inner = `<div class="\$\{dayCls\}">\$\{day\}<\/div><div class="tag">公休<\/div>`;/, 'renders the 公休 label');

  assert.match(html, /\.cal-cell\.roster-day-off\s*\{[^}]*background:\s*#fff1f1;[^}]*border-color:\s*#e6a7a7;/s, 'has the thin red public-holiday cell style');
  assert.match(html, /\.cal-cell\.roster-day-off \.tag\s*\{[^}]*color:\s*#8f3434;/s, 'has the thin red public-holiday tag style');
  assert.match(html, /公休（自動判定）/, 'includes the automatic public-holiday legend');

  const onclick = calendar.match(/const onclick = [^\n]+;/)?.[0] || '';
  const cursor = calendar.match(/const cursor = [^\n]+;/)?.[0] || '';
  assert.match(onclick, /drive[^\n]*isPlanned \|\| isPaid/, 'keeps click behavior limited to actual, planned, and paid cells');
  assert.match(cursor, /drive \|\| isPlanned \|\| isPaid/, 'keeps pointer cursor limited to actual, planned, and paid cells');
  assert.doesNotMatch(onclick + cursor, /isDayOff/, 'keeps public-holiday cells noninteractive');
});

test('adjacent-period actual shifts bound roster days off on the home calendar', () => {
  const rosterDriveDates = ['2026-07-14'];
  const plannedSet = new Set(['2026-07-19']);

  assert.equal(isRosterDayOff('2026-07-15', rosterDriveDates, plannedSet), false, 'the day after an outside-current actual shift is ake');
  assert.equal(isRosterDayOff('2026-07-16', rosterDriveDates, plannedSet), true, 'the first displayed day can be a roster day off');
});
