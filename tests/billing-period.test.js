import { test, assert } from './run.js';
import { getBillingPeriod, getBillingPeriodRange, shiftBillingPeriod } from '../js/app.js';

test('2027年1月度はシフト表どおり12/16〜1/14', () => {
  assert.deepEqual(getBillingPeriodRange('2027-01'), {
    start: '2026-12-16', end: '2027-01-14'
  });
});

test('2027年2月度はシフト表どおり1/15〜2/13', () => {
  assert.deepEqual(getBillingPeriodRange('2027-02'), {
    start: '2027-01-15', end: '2027-02-13'
  });
});

test('2027年1月15日の出番・実績は2月度に入る', () => {
  const cases = [
    ['2026-12-15', '2026-12'],
    ['2026-12-16', '2027-01'],
    ['2027-01-14', '2027-01'],
    ['2027-01-15', '2027-02'],
    ['2027-01-16', '2027-02'],
    ['2027-02-13', '2027-02'],
    ['2027-02-14', '2027-03'],
    ['2027-03-15', '2027-03'],
    ['2027-03-16', '2027-04']
  ];
  for (const [date, period] of cases) {
    assert.equal(getBillingPeriod(date), period, date);
  }
});

test('写真で指定されていない年度の区切りを変えない', () => {
  for (const year of [2025, 2026, 2028]) {
    assert.deepEqual(getBillingPeriodRange(`${year}-01`), {
      start: `${year - 1}-12-16`, end: `${year}-01-15`
    });
    assert.deepEqual(getBillingPeriodRange(`${year}-02`), {
      start: `${year}-01-16`, end: `${year}-02-13`
    });
    assert.equal(getBillingPeriod(`${year}-01-15`), `${year}-01`);
    assert.equal(getBillingPeriod(`${year}-01-16`), `${year}-02`);
  }
});

test('2026〜2028年の全月度に日付の抜け・重複や判定との矛盾がない', () => {
  for (let year = 2026; year <= 2028; year++) {
    for (let month = 1; month <= 12; month++) {
      const period = `${year}-${String(month).padStart(2, '0')}`;
      const { start, end } = getBillingPeriodRange(period);
      const date = new Date(`${start}T00:00:00Z`);
      while (date.toISOString().slice(0, 10) <= end) {
        const iso = date.toISOString().slice(0, 10);
        assert.equal(getBillingPeriod(iso), period, iso);
        date.setUTCDate(date.getUTCDate() + 1);
      }
      assert.equal(
        date.toISOString().slice(0, 10),
        getBillingPeriodRange(shiftBillingPeriod(period, 1)).start,
        `${period}の翌月度開始日`
      );
    }
  }
});
