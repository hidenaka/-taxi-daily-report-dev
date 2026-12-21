import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHeaderBoxes } from './header-ocr.js';

// Actual OCR coordinates from the two supplied photos; labels/numbers only, no personal data.
const photo1 = [
  {"text": "実車KM", "bbox": [1304, 434, 1458, 478]},
  {"text": "走行KM", "bbox": [1540, 434, 1696, 483]},
  {"text": "走行時間", "bbox": [1763, 440, 1942, 486]},
  {"text": "運賃", "bbox": [2037, 442, 2137, 491]},
  {"text": "運賃", "bbox": [3655, 447, 3765, 497]},
  {"text": "83,140", "bbox": [3921, 442, 4067, 495]},
  {"text": "今回", "bbox": [424, 501, 526, 551]},
  {"text": "481564", "bbox": [1351, 509, 1492, 546]},
  {"text": "893551", "bbox": [1588, 510, 1724, 551]},
  {"text": "9979", "bbox": [1865, 514, 1963, 554]},
  {"text": "21270050", "bbox": [2018, 518, 2197, 555]},
  {"text": "9,000", "bbox": [3949, 518, 4073, 568]},
  {"text": "前回", "bbox": [422, 565, 524, 614]},
  {"text": "481411", "bbox": [1350, 571, 1488, 612]},
  {"text": "893297", "bbox": [1588, 572, 1729, 617]},
  {"text": "9222", "bbox": [1865, 578, 1965, 619]},
  {"text": "21187100", "bbox": [2019, 582, 2196, 618]},
  {"text": "差引", "bbox": [418, 625, 523, 678]},
  {"text": "92,140", "bbox": [3932, 595, 4076, 644]},
  {"text": "152", "bbox": [1412, 632, 1497, 681]},
  {"text": "253", "bbox": [1648, 636, 1733, 682]},
  {"text": "757", "bbox": [1886, 639, 1968, 684]},
  {"text": "82950", "bbox": [2080, 643, 2200, 684]},
  {"text": "92,140", "bbox": [3934, 672, 4079, 721]}
];
const photo2 = [
  {"text": "実車KM", "bbox": [1215, 455, 1377, 504]},
  {"text": "走行KM", "bbox": [1463, 460, 1627, 510]},
  {"text": "走行時間", "bbox": [1695, 465, 1884, 515]},
  {"text": "運賃", "bbox": [1981, 466, 2089, 520]},
  {"text": "運賃", "bbox": [3670, 466, 3786, 521]},
  {"text": "106,190", "bbox": [3930, 464, 4097, 513]},
  {"text": "今回", "bbox": [299, 534, 399, 583]},
  {"text": "219", "bbox": [1327, 531, 1415, 577]},
  {"text": "341", "bbox": [1574, 534, 1662, 584]},
  {"text": "638", "bbox": [1823, 540, 1910, 586]},
  {"text": "106190", "bbox": [2009, 546, 2151, 587]},
  {"text": "12,500", "bbox": [3959, 542, 4105, 592]},
  {"text": "前回", "bbox": [294, 598, 397, 648]},
  {"text": "159", "bbox": [1329, 595, 1414, 644]},
  {"text": "453", "bbox": [1577, 600, 1664, 649]},
  {"text": "608", "bbox": [1825, 607, 1909, 652]},
  {"text": "87850", "bbox": [2028, 612, 2152, 653]},
  {"text": "118,690", "bbox": [3940, 621, 4110, 671]},
  {"text": "差引", "bbox": [290, 661, 396, 714]},
  {"text": "59", "bbox": [1346, 659, 1417, 712]},
  {"text": "-112", "bbox": [1555, 669, 1665, 715]},
  {"text": "30", "bbox": [1844, 669, 1912, 722]},
  {"text": "18340", "bbox": [2031, 677, 2153, 718]},
  {"text": "118,690", "bbox": [3942, 699, 4116, 749]}
];

const km = boxes => parseHeaderBoxes(boxes).totalKm;
const replace = (boxes, from, to) => boxes.map(b => b.text === from ? {...b, text:to} : b);

test('cumulative report reads printed difference 253, not current 893551 or recomputed 254', () => {
  assert.equal(km(photo1), 253);
});

test('daily report reads current 341, not previous 453 or difference -112', () => {
  assert.equal(km(photo2), 341);
});

test('row choice depends on the report values, not radio number or vehicle identity', () => {
  const boxes = replace(replace(replace(photo1, '893551', '600'), '893297', '500'), '253', '100');
  assert.equal(km(boxes), 100);
});

test('changing OCR box order cannot change selected row or column', () => {
  assert.equal(km([...photo1].reverse()), 253);
  assert.equal(km([...photo2].reverse()), 341);
});

test('distance selection follows shifted and scaled table coordinates', () => {
  for (const scale of [0.6, 1.5]) {
    const boxes = photo1.map(b => ({...b, bbox:b.bbox.map((v,i) => v*scale+(i%2 ? 130 : 70))}));
    assert.equal(km(boxes), 253);
  }
});

test('unreadable daily fare leaves multirow distance unknown instead of importing an odometer', () => {
  assert.equal(km(photo1.filter(b => b.text !== '83,140')), null);
});

test('a missing value in the selected distance row cannot fall back to current or previous', () => {
  assert.equal(km(photo1.filter(b => b.text !== '253')), null);
});

test('negative and malformed distance values are unavailable', () => {
  assert.equal(km(replace(photo2, '341', '-341')), null);
  assert.equal(km(replace(photo2, '341', '34l')), null);
});

test('an unrelated daily fare cannot establish which distance row is current', () => {
  assert.equal(km(replace(photo2, '106,190', '50,000')), null);
});

test('two matching fare rows with different distances remain ambiguous', () => {
  assert.equal(km(replace(photo2, '18340', '106190')), null);
});

test('two matching rows can return the same unambiguous printed distance', () => {
  const boxes = replace(replace(photo2, '18340', '106190'), '-112', '341');
  assert.equal(km(boxes), 341);
});

test('currency commas and fullwidth digits are normalized for row matching', () => {
  const boxes = replace(replace(photo1, '82950', '８２，９５０'), '253', '２５３');
  assert.equal(km(boxes), 253);
});

test('a single value without readable row names is not enough to auto-fill distance', () => {
  assert.equal(km([
    {text:'走行KM',bbox:[1554,444,1700,475]},
    {text:'実車KM',bbox:[1329,449,1470,480]},
    {text:'309',bbox:[1655,512,1720,543]},
    {text:'170',bbox:[1431,518,1496,549]},
  ]), null);
});

test('unlabelled multiple values never fall back to the first odometer reading', () => {
  assert.equal(km(photo1.filter(b => !['今回','前回','差引'].includes(b.text))), null);
});

test('unreadable row names and only the previous distance left never import 453', () => {
  const boxes = photo2.filter(b => !['今回','前回','差引','341','-112'].includes(b.text));
  assert.equal(km(boxes), null);
});

test('the previous row cannot be selected even if its fare matches the daily summary', () => {
  assert.equal(km(replace(photo2, '106,190', '87,850')), null);
});

test('all three row names must be readable before selecting a distance', () => {
  for (const name of ['今回','前回','差引']) {
    assert.equal(km(photo2.filter(b => b.text !== name)), null, name);
  }
});

test('swapped current and previous row labels cannot establish a valid row order', () => {
  const boxes = replace(photo2, '106,190', '87,850').map(b => ({...b,
    text:b.text === '今回' ? '前回' : b.text === '前回' ? '今回' : b.text}));
  assert.equal(km(boxes), null);
});

test('a duplicate row name is ambiguous even if a fare matches', () => {
  const previous = photo2.find(b => b.text === '前回');
  assert.equal(km([...photo2, {...previous, text:'今回'}]), null);
});

test('a tall previous-distance OCR box cannot overlap into the current row', () => {
  const boxes = photo2.filter(b => b.text !== '341').map(b => b.text === '453'
    ? {...b, bbox:[1577,569,1664,678]} : b);
  assert.equal(km(boxes), null);
});

test('a previous-distance box spanning two rows is rejected even if its center moves toward current', () => {
  for (const [top,bottom] of [[518,660],[532,620],[560,620],[545,630]]) {
    const boxes = photo2.filter(b => b.text !== '341').map(b => b.text === '453'
      ? {...b, bbox:[1577,top,1664,bottom]} : b);
    assert.equal(km(boxes), null, `${top}..${bottom}`);
  }
});

test('dropping row labels or distance values can never turn 341 into the previous 453', () => {
  const removable = ['今回','前回','差引','341','453','-112'];
  for (let mask=0; mask<2**removable.length; mask++) {
    const removed = removable.filter((_,i) => mask & (1<<i));
    const result = km(photo2.filter(b => !removed.includes(b.text)));
    assert.ok(result === 341 || result === null, `mask=${mask}, distance=${result}`);
  }
});

// OCR positions from a tilted daily report. Only the relevant table cells are retained.
const tilted = [
  ['指数',371,583,471,632], ['実車KM',1211,559,1363,608],
  ['走行KM',1440,553,1592,602], ['走行時間',1657,550,1831,595],
  ['運賃',1921,543,2022,593], ['運賃',3530,480,3648,539], ['95,960',3804,453,3961,512],
  ['今回',370,649,466,699], ['194',1316,629,1399,675], ['349',1544,622,1626,667],
  ['761',1772,617,1854,663], ['95960',1966,616,2080,656],
  ['前回',367,709,463,758], ['156',1319,691,1398,735], ['260',1544,683,1629,729],
  ['617',1776,680,1855,725], ['85950',1966,678,2081,718],
  ['差引',363,770,462,816], ['38',1333,750,1400,799], ['89',1563,743,1628,792],
  ['144',1776,741,1858,787], ['10010',1968,739,2084,780],
].map(([text, ...bbox]) => ({text, bbox}));

test('tilted daily report matches both fares and selects 349, never 260 or 89', () => {
  assert.equal(km(tilted), 349);
  assert.equal(km([...tilted].reverse()), 349);
  assert.equal(km(tilted.filter(b => b.text !== '349')), null);
  assert.equal(km(replace(tilted, '95,960', '85,950')), null);
  assert.equal(km(tilted.filter(b => b.text !== '今回')), null);
});

test('opposite tilt still selects the printed difference for a cumulative meter', () => {
  const cumulative = [...photo1, {text:'指数',bbox:[424,428,526,478]}];
  const slanted = cumulative.map(({text, bbox:[x,y,right,bottom]}) => {
    const dy = ((x + right) / 2 - 475) * 0.024;
    return {text,bbox:[x,y+dy,right,bottom+dy]};
  });
  assert.equal(km(slanted), 253);
  assert.equal(km(slanted.filter(b => b.text !== '253')), null);
});

test('a fare label recognized as 運貨 still requires the separate matching daily fare', () => {
  // The photo used by the optional integration test is not in the repository.
  const misread = [
    ['指数',505,461,603,510], ['走行KM',1554,444,1705,490],
    ['運貨',2032,432,2131,481], ['運賃',3649,393,3764,448], ['89,100',3923,390,4071,443],
    ['今回',502,527,597,577], ['309',1655,512,1739,561], ['89100',2069,504,2192,550],
    ['前回',498,588,593,637], ['376',1656,578,1738,623], ['104180',2056,569,2190,613],
    ['差引',493,648,591,694], ['-67',1654,638,1741,692], ['-15080',2051,633,2192,674],
  ].map(([text, ...bbox]) => ({text, bbox}));
  assert.equal(km(misread), 309);
  assert.equal(km(replace(misread, '89,100', '104,180')), null);
  assert.equal(km(misread.filter(b => b.text !== '309')), null);
  assert.equal(km(replace(misread, '運貨', '料金')), null);
});
