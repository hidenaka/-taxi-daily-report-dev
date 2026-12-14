import { test, assert } from './run.js';
import { classifyFeaturedPlace, buildFeaturedDayRankings } from '../js/featured-days.js';

const trip = (overrides = {}) => ({ amount: 1000, boardTime: '08:00', alightTime: '08:30', boardPlace: '新宿区新宿', alightPlace: '渋谷区渋谷', ...overrides });
const drive = (date, overrides = {}) => ({ date, departureTime: '07:00', returnTime: '20:00', trips: [trip()], ...overrides });

test('all Tokyo 23 wards and the two included cities are inside', () => {
  const areas = '千代田区 中央区 港区 新宿区 文京区 台東区 墨田区 江東区 品川区 目黒区 大田区 世田谷区 渋谷区 中野区 杉並区 豊島区 北区 荒川区 板橋区 練馬区 足立区 葛飾区 江戸川区 三鷹市 武蔵野市'.split(' ');
  for (const area of areas) {
    assert.deepEqual(classifyFeaturedPlace(area + '1丁目'), { status: 'inside', area });
    assert.deepEqual(classifyFeaturedPlace('東京都' + area), { status: 'inside', area });
  }
});

test('normalizes full width characters, whitespace and postal prefixes', () => {
  assert.deepEqual(classifyFeaturedPlace(' 〒１６０－００２２　東京 都　新宿 区 新宿 ３丁目 '), { status: 'inside', area: '新宿区' });
});

test('outside city and prefecture prefixes win over overlapping Tokyo ward names', () => {
  for (const [place, area] of [
    ['千葉市中央区', '千葉市'], ['大阪市北区梅田', '大阪市'], ['京都市北区', '京都市'],
    ['神奈川県横浜市西区', '横浜市'], ['北海道札幌市中央区', '札幌市'],
    ['福岡県福岡市中央区', '福岡市'], ['京都府京都市北区', '京都市'],
    ['東京都西東京市田無町', '西東京市'], ['西東京市田無町', '西東京市'],
  ]) assert.deepEqual(classifyFeaturedPlace(place), { status: 'outside', area });
});

test('recognizes outside prefectures without guessing a landmark location', () => {
  assert.deepEqual(classifyFeaturedPlace('千葉県舞浜'), { status: 'outside', area: '千葉県' });
  assert.deepEqual(classifyFeaturedPlace('京都府'), { status: 'outside', area: '京都府' });
  assert.deepEqual(classifyFeaturedPlace('大阪府'), { status: 'outside', area: '大阪府' });
});

test('county and prefecture context establishes outside towns and villages', () => {
  for (const [place, area] of [
    ['西多摩郡瑞穂町箱根ケ崎', '瑞穂町'], ['東京都瑞穂町箱根ケ崎', '瑞穂町'],
    ['足柄下郡箱根町湯本', '箱根町'], ['神奈川県箱根町湯本', '箱根町'],
    ['南都留郡忍野村', '忍野村'], ['東京都檜原村', '檜原村'],
    ['神奈川県葉山町', '葉山町'], ['東京都神津島村', '神津島村'],
  ]) assert.deepEqual(classifyFeaturedPlace(place), { status: 'outside', area });
});

test('municipality-form recorded addresses are recognized across Japan', () => {
  for (const [place, area] of [
    ['東かがわ市三本松', '東かがわ市'], ['四日市市諏訪町', '四日市市'],
    ['廿日市市宮島町', '廿日市市'], ['野々市市本町', '野々市市'],
    ['南佐久郡南牧村', '南牧村'], ['東京都大島町元町', '大島町'], ['西区', '西区'],
  ]) assert.deepEqual(classifyFeaturedPlace(place), { status: 'outside', area });
});

test('bare landmarks, invalid inputs and fictional municipalities stay unknown', () => {
  for (const place of ['', null, undefined, 123, {}, '東京駅', '羽田空港', '成田空港', '新宿', '謎の場所', '架空市', 'でたらめ県中央区', '架空郡架空町', '東京都']) {
    assert.equal(classifyFeaturedPlace(place).status, 'unknown', String(place));
  }
});

test('bare station names and ambiguous town or village labels remain unknown', () => {
  for (const place of ['浜松町駅', '神保町駅', '田町駅', '新富町', '浜松町', '葉山町', '神津島村', '瑞穂町箱根ケ崎', '東京都浜松町駅', '東京都神保町駅', '東京都田町駅']) {
    assert.equal(classifyFeaturedPlace(place).status, 'unknown', place);
  }
  assert.deepEqual(classifyFeaturedPlace('横浜市横浜駅'), { status: 'outside', area: '横浜市' });
  assert.deepEqual(classifyFeaturedPlace('東京都港区浜松町駅'), { status: 'inside', area: '港区' });
});

test('ambiguous town and station dropoffs cannot establish any confirmed exits', () => {
  const places = ['浜松町駅', '神保町駅', '田町駅', '新富町', '葉山町', '東京都浜松町駅'];
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: places.map(alightPlace => trip({ alightPlace })) })]);
  assert.deepEqual(result.outside, []);
  assert.equal(result.summary.outsideUnavailableDays, 1);
  assert.equal(result.summary.unknownPlaceTrips, places.length);
});

test('city-like station and market names stay unknown without outside prefecture context', () => {
  for (const place of ['四日市駅', '八日市場駅', '茨木市駅', '茨木市駅南口', '伊勢市駅前', '横浜市駅', '築地市場', '夢見市', '夢見市中央区', '東京都茨木市駅']) {
    assert.equal(classifyFeaturedPlace(place).status, 'unknown', place);
  }
  assert.deepEqual(classifyFeaturedPlace('大阪府茨木市駅'), { status: 'outside', area: '茨木市' });
  assert.deepEqual(classifyFeaturedPlace('三重県伊勢市駅前'), { status: 'outside', area: '伊勢市' });
});

test('real national city names and explicit city plus landmark addresses remain outside', () => {
  for (const [place, area] of [
    ['四日市市', '四日市市'], ['四日市市四日市駅', '四日市市'], ['横浜市横浜駅', '横浜市'],
    ['あま市', 'あま市'], ['いちき串木野市', 'いちき串木野市'], ['四国中央市', '四国中央市'],
  ]) assert.deepEqual(classifyFeaturedPlace(place), { status: 'outside', area });
});

test('clear ward and contextual town prefixes survive 市 appearing later in the address', () => {
  assert.deepEqual(classifyFeaturedPlace('西区市場通り'), { status: 'outside', area: '西区' });
  assert.deepEqual(classifyFeaturedPlace('東京都大島町市場通り'), { status: 'outside', area: '大島町' });
});

test('city-like bare landmarks cannot create false confirmed exits', () => {
  const places = ['四日市駅', '八日市場駅', '茨木市駅', '築地市場'];
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: places.map(alightPlace => trip({ alightPlace })) })]);
  assert.deepEqual(result.outside, []);
  assert.equal(result.summary.outsideUnavailableDays, 1);
  assert.equal(result.summary.unknownPlaceTrips, places.length);
});

test('highest fare uses one trip rather than the average or daily total', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { trips: [trip({ amount: 5000 }), trip({ amount: 5000 })] }),
    drive('2026-12-02', { trips: [trip({ amount: 7000, boardPlace: '港区赤坂', alightPlace: '横浜市西区' })] }),
  ]);
  assert.deepEqual(result.fare, [
    { date: '2026-12-02', value: 7000, boardPlace: '港区赤坂', alightPlace: '横浜市西区' },
    { date: '2026-12-01', value: 5000, boardPlace: '新宿区新宿', alightPlace: '渋谷区渋谷' },
  ]);
});

test('fare accepts finite positive numeric strings and rejects invalid amounts', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    ...[0, -1, NaN, Infinity, -Infinity, '', ' ', 'NaN', 'Infinity', '1200円', null, true, {}, []].map(amount => trip({ amount })),
    trip({ amount: ' 3200 ' }), trip({ amount: 2800 }),
  ] })]);
  assert.equal(result.fare[0].value, 3200);
  assert.equal(result.summary.fareUnavailableDays, 0);
});

test('cancelled trips are excluded from fare, trip time, exits and unknown counts', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    trip(), trip({ amount: 99000, alightTime: '20:00', alightPlace: '横浜市', isCancel: true }),
    trip({ boardPlace: '', alightPlace: '', isCancel: true }),
  ] })]);
  assert.equal(result.fare[0].value, 1000);
  assert.equal(result.long[0].value, 30);
  assert.equal(result.outside[0].value, 0);
  assert.equal(result.summary.unknownPlaceTrips, 0);
});

test('each summary-only marker excludes detailed metrics while allowing real shift times', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { _summaryOnly: true }),
    drive('2026-12-02', { _importedFrom: 'spreadsheet' }),
    drive('2026-12-03', { trips: [trip({ _periodCount: 5 })] }),
  ]);
  assert.deepEqual(result.fare, []);
  assert.deepEqual(result.outside, []);
  assert.deepEqual(result.long, []);
  assert.equal(result.short.length, 3);
  assert.deepEqual(result.summary, { days: 3, fareUnavailableDays: 3, tripDurationUnavailableDays: 3, durationUnavailableDays: 0, outsideUnavailableDays: 3, unknownPlaceTrips: 0 });
});

test('long ranking compares the longest single passenger trip per day, not shift length or summed trips', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { returnTime: '06:00', trips: [
      trip({ boardTime: '08:00', alightTime: '09:30' }),
      trip({ boardTime: '12:00', alightTime: '13:00' }),
    ] }),
    drive('2026-12-02', { returnTime: '15:00', trips: [
      trip({ boardTime: '10:00', alightTime: '12:00', boardPlace: '港区赤坂', alightPlace: '横浜市西区' }),
    ] }),
  ]);
  assert.deepEqual(result.long, [
    { date: '2026-12-02', value: 120, boardTime: '10:00', alightTime: '12:00', boardPlace: '港区赤坂', alightPlace: '横浜市西区' },
    { date: '2026-12-01', value: 90, boardTime: '08:00', alightTime: '09:30', boardPlace: '新宿区新宿', alightPlace: '渋谷区渋谷' },
  ]);
  assert.deepEqual(result.short.map(row => row.value), [480, 1380]);
});

test('single trip time needs only recorded boarding and alighting clocks, independent of fare or shift clocks', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', {
    departureTime: '', returnTime: '', trips: [trip({ amount: null, boardPlace: null, alightPlace: null })],
  })]);
  assert.deepEqual(result.long, [{ date: '2026-12-01', value: 30,
    boardTime: '08:00', alightTime: '08:30', boardPlace: '', alightPlace: '' }]);
  assert.deepEqual(result.short, []);
  assert.equal(result.summary.tripDurationUnavailableDays, 0);
});

test('single passenger trips handle midnight and explicit next-day clocks', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { trips: [trip({ boardTime: '23:40', alightTime: '01:10' })] }),
    drive('2026-12-02', { trips: [trip({ boardTime: '23:30', alightTime: '25:30' })] }),
    drive('2026-12-03', { trips: [trip({ boardTime: '26:00', alightTime: '27:00' })] }),
    drive('2026-12-04', { trips: [trip({ boardTime: '47:30', alightTime: '00:15' })] }),
  ]);
  assert.deepEqual(result.long.map(row => row.value), [120, 90, 60, 45]);
});

test('missing, malformed and zero-length passenger times never fall back to shift duration', () => {
  const clocks = [['', '09:00'], ['08:00', null], ['08:00', '08:00'], ['08:00', '48:00'],
    ['08:60', '09:00'], ['-1:00', '09:00'], ['08:00', '9:0'], [800, '09:00']];
  const result = buildFeaturedDayRankings(clocks.map(([boardTime, alightTime], i) =>
    drive(`2026-12-${String(i + 1).padStart(2, '0')}`, { trips: [trip({ boardTime, alightTime })] })));
  assert.deepEqual(result.long, []);
  assert.equal(result.short.length, clocks.length);
  assert.equal(result.summary.tripDurationUnavailableDays, clocks.length);
});

test('daily business time spans departure to return without subtracting rest', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', {
    departureTime: '7:00', returnTime: '02:20', rests: [{ startTime: '12:00', endTime: '14:00' }],
  })]);
  assert.deepEqual(result.short, [{ date: '2026-12-01', value: 1160, departureTime: '7:00', returnTime: '02:20' }]);
  assert.equal(result.long[0].value, 30);
});

test('explicit next-day hours are accepted up to 47', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { returnTime: '26:00' }),
    drive('2026-12-02', { departureTime: '26:00', returnTime: '27:00' }),
    drive('2026-12-03', { departureTime: '46:00', returnTime: '47:59' }),
  ]);
  assert.deepEqual(result.short.map(({ value }) => value), [60, 119, 1140]);
});

test('late explicit departure hours roll return clocks forward to the next matching day', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { departureTime: '47:00', returnTime: '00:00' }),
    drive('2026-12-02', { departureTime: '47:00', returnTime: '01:00' }),
  ]);
  assert.deepEqual(result.short.map(({ value }) => value), [60, 120]);
  assert.equal(result.summary.durationUnavailableDays, 0);
});

test('missing clocks, invalid clocks and nonpositive durations are unavailable', () => {
  const invalid = [
    ['', '20:00'], ['07:00', null], ['07:00', '07:00'], ['07:00', '48:00'],
    ['07:60', '20:00'], ['-1:00', '20:00'], ['07:00', '20:99'],
    ['07:00', '8:0'], ['seven', '20:00'], [700, '20:00'],
  ];
  const result = buildFeaturedDayRankings(invalid.map(([departureTime, returnTime], i) => drive(`2026-12-${String(i + 1).padStart(2, '0')}`, { departureTime, returnTime })));
  assert.equal(result.long.length, invalid.length);
  assert.deepEqual(result.short, []);
  assert.equal(result.summary.durationUnavailableDays, invalid.length);
});

test('only an inside pickup followed by an outside dropoff counts as an exit', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    trip({ alightPlace: '横浜市西区' }), trip({ boardPlace: '横浜市西区', alightPlace: '川崎市川崎区' }),
    trip({ boardPlace: '横浜市西区', alightPlace: '港区赤坂' }), trip(),
  ] })]);
  assert.deepEqual(result.outside, [{ date: '2026-12-01', value: 1, unknownTrips: 0, destinations: [{ place: '横浜市', count: 1 }] }]);
});

test('outside pickup or inside dropoff rules out exits even with an unknown other endpoint', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    trip({ boardPlace: '横浜市', alightPlace: '' }),
    trip({ boardPlace: '', alightPlace: '新宿区' }),
  ] })]);
  assert.equal(result.outside[0].value, 0);
  assert.equal(result.outside[0].unknownTrips, 0);
  assert.equal(result.summary.unknownPlaceTrips, 0);
});

test('zero exits with unknown trips are excluded from the ranking', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    trip({ alightPlace: '東京駅' }), trip({ boardPlace: '', alightPlace: '横浜市' }), trip({ boardPlace: '', alightPlace: '' }),
  ] })]);
  assert.deepEqual(result.outside, []);
  assert.equal(result.summary.outsideUnavailableDays, 1);
  assert.equal(result.summary.unknownPlaceTrips, 3);
});

test('confirmed exits with unknown trips remain a lower bound with grouped destinations', () => {
  const result = buildFeaturedDayRankings([drive('2026-12-01', { trips: [
    trip({ alightPlace: '神奈川県横浜市西区' }), trip({ alightPlace: '横浜市港北区' }),
    trip({ alightPlace: '千葉県浦安市' }), trip({ alightPlace: '川崎市中原区' }),
    trip({ alightPlace: '羽田空港' }),
  ] })]);
  assert.deepEqual(result.outside, [{ date: '2026-12-01', value: 4, unknownTrips: 1, destinations: [
    { place: '横浜市', count: 2 }, { place: '川崎市', count: 1 }, { place: '浦安市', count: 1 },
  ] }]);
  assert.equal(result.summary.outsideUnavailableDays, 0);
  assert.equal(result.summary.unknownPlaceTrips, 1);
});

test('known zero exits rank while empty or all cancelled days are unavailable', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01'), drive('2026-12-02', { trips: [] }),
    drive('2026-12-03', { trips: [trip({ isCancel: true })] }),
  ]);
  assert.deepEqual(result.outside, [{ date: '2026-12-01', value: 0, unknownTrips: 0, destinations: [] }]);
  assert.equal(result.summary.outsideUnavailableDays, 2);
  assert.equal(result.summary.fareUnavailableDays, 2);
});

test('skips invalid and nonexistent ISO dates but accepts leap days', () => {
  const result = buildFeaturedDayRankings([
    null, [], {}, drive(''), drive('2026-02-29'), drive('2026-13-01'), drive('2026-04-31'),
    drive('2026-1-01'), drive('2026-12-01T00:00:00Z'), drive('2024-02-29'),
  ]);
  assert.equal(result.summary.days, 1);
  assert.equal(result.fare[0].date, '2024-02-29');
});

test('first valid record for each ISO date wins without mixing metrics from duplicates', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { trips: [], returnTime: '' }),
    drive('2026-12-01', { trips: [trip({ amount: 99000, alightPlace: '横浜市' })] }),
    drive('2026-12-02'), drive('2026-12-02', { trips: [trip({ amount: 88000 })] }),
  ]);
  assert.equal(result.summary.days, 2);
  assert.deepEqual(result.fare.map(({ date, value }) => ({ date, value })), [{ date: '2026-12-02', value: 1000 }]);
  assert.equal(result.summary.durationUnavailableDays, 1);
  assert.equal(result.summary.outsideUnavailableDays, 1);
});

test('ties use newest ISO date first for every metric and limits do not change summaries', () => {
  const drives = ['2026-12-01', '2026-12-03', '2026-12-02'].map(date => drive(date));
  const result = buildFeaturedDayRankings(drives, 2);
  for (const metric of ['fare', 'long', 'short', 'outside']) assert.deepEqual(result[metric].map(row => row.date), ['2026-12-03', '2026-12-02']);
  assert.deepEqual(result.summary, { days: 3, fareUnavailableDays: 0, tripDurationUnavailableDays: 0, durationUnavailableDays: 0, outsideUnavailableDays: 0, unknownPlaceTrips: 0 });
  assert.equal(buildFeaturedDayRankings(drives, 0).fare.length, 0);
  assert.equal(buildFeaturedDayRankings(drives, 0).summary.days, 3);
});

test('default limit is ten and numeric metrics determine ranking order', () => {
  const result = buildFeaturedDayRankings(Array.from({ length: 12 }, (_, i) => drive(`2026-12-${String(i + 1).padStart(2, '0')}`, {
    returnTime: `${8 + i}:00`, trips: Array.from({ length: i + 1 }, () => trip({ amount: i + 1, alightTime: `${9 + i}:00`, alightPlace: '横浜市' })),
  })));
  assert.equal(result.fare.length, 10);
  assert.equal(result.long.length, 10);
  assert.equal(result.outside.length, 10);
  assert.equal(result.long[0].value, 720);
  assert.equal(result.short[0].value, 60);
  assert.equal(result.fare[0].value, 12);
  assert.equal(result.outside[0].value, 12);
  assert.equal(result.summary.days, 12);
});

test('sanitizes malformed trip arrays and trip elements safely', () => {
  const result = buildFeaturedDayRankings([
    drive('2026-12-01', { trips: {} }), drive('2026-12-02', { trips: null }),
    drive('2026-12-03', { trips: [null, undefined, false, 100, 'trip', [], trip()] }),
    drive('2026-12-04', { trips: [null, trip({ _periodCount: 2 })] }),
  ]);
  assert.equal(result.fare.length, 1);
  assert.equal(result.fare[0].date, '2026-12-03');
  assert.equal(result.outside.length, 1);
  assert.equal(result.summary.fareUnavailableDays, 3);
  assert.equal(result.summary.unknownPlaceTrips, 0);
  assert.equal(buildFeaturedDayRankings(null).summary.days, 0);
});

test('does not mutate frozen source records or their arrays', () => {
  const source = [drive('2026-12-02', { trips: [trip({ alightPlace: '横浜市' })] }), drive('2026-12-01')];
  const snapshot = structuredClone(source);
  for (const record of source) {
    for (const item of record.trips) Object.freeze(item);
    Object.freeze(record.trips);
    Object.freeze(record);
  }
  Object.freeze(source);
  buildFeaturedDayRankings(source);
  assert.deepEqual(source, snapshot);
});
