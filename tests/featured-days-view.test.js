import { test, assert } from './run.js';
import { renderFeaturedDayRanking } from '../js/featured-days-view.js';

function model(overrides = {}) {
  return {
    fare: [], long: [], short: [], outside: [],
    summary: { days: 1, fareUnavailableDays: 0, durationUnavailableDays: 0,
      outsideUnavailableDays: 0, unknownPlaceTrips: 0 },
    ...overrides
  };
}

test('最高単価は金額・乗降地・選んだ日の日報リンクを表示する', () => {
  const html = renderFeaturedDayRanking(model({ fare: [{ date: '2026-12-12', value: 29800,
    boardPlace: '新宿区新宿', alightPlace: '千葉県成田市' }] }), 'fare');
  assert.match(html, /29,800/);
  assert.match(html, /12\/12/);
  assert.match(html, /土/);
  assert.match(html, /新宿区新宿/);
  assert.match(html, /千葉県成田市/);
  assert.match(html, /href="detail\.html\?date=2026-12-12"/);
  assert.match(html, /この日の日報を見る/);
  assert.match(html, /1乗車/);
});

test('1日の営業時間は出庫から日またぎの帰庫までを時間と分で表示する', () => {
  const row = { date: '2026-12-10', value: 1160, departureTime: '07:00', returnTime: '02:20' };
  const html = renderFeaturedDayRanking(model({ short: [row] }), 'short');
  assert.match(html, /19(?:<[^>]*>)*時間/);
  assert.match(html, /20(?:<[^>]*>)*分/);
  assert.match(html, /出庫 7:00/);
  assert.match(html, /帰庫 翌2:20/);
  assert.match(html, /休憩を含む/);
  assert.match(html, /1日の営業時間/);
});

test('1回の実車時間は乗降時刻と場所を表示し出庫帰庫と混同しない', () => {
  const html = renderFeaturedDayRanking(model({ long: [{ date: '2026-12-10', value: 90,
    boardTime: '23:40', alightTime: '01:10', boardPlace: '新宿区新宿', alightPlace: '横浜市西区' }] }), 'long');
  assert.match(html, /1(?:<[^>]*>)*時間.*30(?:<[^>]*>)*分/);
  assert.match(html, /1回の実車時間/);
  assert.match(html, /乗車 23:40.*降車 翌1:10/);
  assert.match(html, /新宿区新宿 → 横浜市西区/);
  assert.match(html, /各日の最も長い1乗車/);
  assert.match(html, /detail\.html\?date=2026-12-10/);
  assert.doesNotMatch(html, /出庫|帰庫|拘束時間/);
});

test('26:00という帰庫時刻も翌2:00と読める形で表示する', () => {
  const html = renderFeaturedDayRanking(model({ short: [{ date: '2026-12-10', value: 1140,
    departureTime: '07:00', returnTime: '26:00' }] }), 'short');
  assert.match(html, /帰庫 翌2:00/);
  assert.doesNotMatch(html, /翌26:00/);
});

test('エリア外回数は行き先の内訳を表示する', () => {
  const html = renderFeaturedDayRanking(model({ outside: [{ date: '2026-12-12', value: 3,
    unknownTrips: 0, destinations: [{ place: '府中市', count: 2 }, { place: '横浜市', count: 1 }] }] }), 'outside');
  assert.match(html, /3(?:<[^>]*>)*回/);
  assert.match(html, /府中市 2回/);
  assert.match(html, /横浜市 1回/);
  assert.match(html, /三鷹市/);
  assert.match(html, /武蔵野市/);
});

test('住所不明を含む回数は下限と不明件数を併記する', () => {
  const m = model({ outside: [{ date: '2026-12-12', value: 3, unknownTrips: 2,
    destinations: [{ place: '府中市', count: 3 }] }],
    summary: { days: 1, outsideUnavailableDays: 0, unknownPlaceTrips: 2 } });
  const html = renderFeaturedDayRanking(m, 'outside');
  assert.match(html, /回以上/);
  assert.match(html, /場所不明2件/);
});

test('全乗車の行き先が判明した0回の日は0回を表示できる', () => {
  const html = renderFeaturedDayRanking(model({ outside: [{ date: '2026-12-12', value: 0,
    unknownTrips: 0, destinations: [] }] }), 'outside');
  assert.match(html, /0(?:<[^>]*>)*回/);
  assert.match(html, /エリア外への乗車なし/);
});

test('データがないときは各指標の記録条件を説明する', () => {
  assert.match(renderFeaturedDayRanking(model(), 'fare'), /乗車明細/);
  assert.match(renderFeaturedDayRanking(model(), 'long'), /乗車.*降車/);
  assert.match(renderFeaturedDayRanking(model(), 'short'), /出庫.*帰庫/);
  const html = renderFeaturedDayRanking(model({ summary: {
    days: 2, outsideUnavailableDays: 2, unknownPlaceTrips: 7
  } }), 'outside');
  assert.match(html, /乗降地/);
  assert.match(html, /不明.*7件/);
  assert.doesNotMatch(html, /featured-day-link/);
});

test('住所や行き先に含まれるHTMLは実行可能なタグにしない', () => {
  const dangerous = '<img src=x onerror="alert(1)">';
  const fare = renderFeaturedDayRanking(model({ fare: [{ date: '2026-12-12', value: 29800,
    boardPlace: dangerous, alightPlace: '<script>alert(2)</script>' }] }), 'fare');
  assert.doesNotMatch(fare, /<img|<script/);
  assert.match(fare, /&lt;img/);
  const long = renderFeaturedDayRanking(model({ long: [{ date: '2026-12-12', value: 30,
    boardTime: '08:00', alightTime: '08:30', boardPlace: dangerous, alightPlace: dangerous }] }), 'long');
  assert.doesNotMatch(long, /<img/);
  assert.match(long, /&lt;img/);
  const outside = renderFeaturedDayRanking(model({ outside: [{ date: '2026-12-12', value: 1,
    unknownTrips: 0, destinations: [{ place: dangerous, count: 1 }] }] }), 'outside');
  assert.doesNotMatch(outside, /<img/);
  assert.match(outside, /&lt;img/);
});

test('金額が記録されていれば住所欠損を補完せず説明する', () => {
  const html = renderFeaturedDayRanking(model({ fare: [{ date: '2026-12-12', value: 29800 }] }), 'fare');
  assert.match(html, /乗車地未記録/);
  assert.match(html, /降車地未記録/);
});

test('不正な指標キーは最高単価へ戻し表示を壊さない', () => {
  for (const metric of ['constructor', '__proto__', 'missing']) {
    const html = renderFeaturedDayRanking(model({ fare: [{ date: '2026-12-12', value: 29800 }] }), metric);
    assert.match(html, /29,800/);
    assert.match(html, /1乗車/);
  }
});
