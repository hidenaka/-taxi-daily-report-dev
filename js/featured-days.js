import { isSummaryOnly } from './chart-helpers.js';
import { FEATURED_CITY_NAMES } from './data/featured-city-names.js';

const INSIDE_AREAS = '千代田区 中央区 港区 新宿区 文京区 台東区 墨田区 江東区 品川区 目黒区 大田区 世田谷区 渋谷区 中野区 杉並区 豊島区 北区 荒川区 板橋区 練馬区 足立区 葛飾区 江戸川区 三鷹市 武蔵野市'.split(' ');
const PREFECTURES = '北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県'.split(' ');
const UNKNOWN_PREFIX = /^(?:不明|未記録|不詳|架空|でたらめ)/u;
const CITY_NAMES = [...FEATURED_CITY_NAMES].sort((a, b) => b.length - a.length);
const COUNTY = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶケー]+?郡([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶケー]+?[町村])/u;
const WARD = /^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶケー]+?区)/u;
const TOWN_OR_VILLAGE = /^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ヶケー]+?[町村])/u;

function cityOf(place) {
  return CITY_NAMES.find(city => place.startsWith(city)) || '';
}

function municipalityOf(place, hasPrefecture = false) {
  if (UNKNOWN_PREFIX.test(place)) return '';
  const clearArea = COUNTY.exec(place)?.[1] || cityOf(place);
  if (clearArea) return clearArea;
  const ward = WARD.exec(place)?.[1];
  // Unknown city-like prefixes must not be reinterpreted as a ward or town.
  if (ward && !ward.includes('市')) return ward;
  // Bare 町/村 labels can be neighborhoods; a station suffix is also insufficient.
  const town = TOWN_OR_VILLAGE.exec(place)?.[1];
  return hasPrefecture && !place.includes('駅') && town && !town.includes('市') ? town : '';
}

// Classify recorded address prefixes only: a bare landmark never implies an area.
export function classifyFeaturedPlace(place) {
  const unknown = { status: 'unknown', area: '' };
  if (typeof place !== 'string') return unknown;
  const normalized = place.normalize('NFKC').replace(/\s+/gu, '').replace(/^(?:〒)?\d{3}-?\d{4}/u, '');
  if (!normalized || UNKNOWN_PREFIX.test(normalized)) return unknown;
  const prefecture = PREFECTURES.find(name => normalized.startsWith(name));
  const address = prefecture ? normalized.slice(prefecture.length) : normalized;
  if (prefecture && prefecture !== '東京都') {
    const municipality = municipalityOf(address, true);
    // A ward without its city is ambiguous; retain the prefecture in that label.
    return { status: 'outside', area: municipality ? (municipality.endsWith('区') ? prefecture + municipality : municipality) : prefecture };
  }
  const city = cityOf(address);
  if (city && address.slice(city.length).startsWith('駅')) return unknown;
  const inside = INSIDE_AREAS.find(area => address.startsWith(area));
  if (inside) return { status: 'inside', area: inside };
  const municipality = municipalityOf(address, Boolean(prefecture));
  return municipality ? { status: 'outside', area: municipality } : unknown;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function clockMinutes(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):([0-5]\d)$/u.exec(value.trim());
  if (!match || Number(match[1]) > 47) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function elapsedMinutes(startClock, endClock) {
  const start = clockMinutes(startClock);
  let end = clockMinutes(endClock);
  if (start === null || end === null) return null;
  while (end < start) end += 1440;
  return end > start ? end - start : null;
}

function positiveFare(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

const newestDateFirst = (a, b) => compareNames(b.date, a.date);
const highestFirst = (a, b) => b.value - a.value || newestDateFirst(a, b);
const lowestFirst = (a, b) => a.value - b.value || newestDateFirst(a, b);

export function buildFeaturedDayRankings(drives, limit = 10) {
  const fare = [], tripDurations = [], durations = [], outside = [];
  const summary = { days: 0, fareUnavailableDays: 0, tripDurationUnavailableDays: 0, durationUnavailableDays: 0, outsideUnavailableDays: 0, unknownPlaceTrips: 0 };
  const seenDates = new Set();
  for (const drive of Array.isArray(drives) ? drives : []) {
    if (!isRecord(drive) || !isValidDate(drive.date) || seenDates.has(drive.date)) continue;
    seenDates.add(drive.date);
    summary.days++;

    const dailyDuration = elapsedMinutes(drive.departureTime, drive.returnTime);
    if (dailyDuration !== null) {
      durations.push({ date: drive.date, value: dailyDuration, departureTime: drive.departureTime, returnTime: drive.returnTime });
    } else summary.durationUnavailableDays++;

    const trips = Array.isArray(drive.trips) ? drive.trips.filter(isRecord) : [];
    if (isSummaryOnly({ ...drive, trips })) {
      summary.fareUnavailableDays++;
      summary.tripDurationUnavailableDays++;
      summary.outsideUnavailableDays++;
      continue;
    }

    let topTrip = null, topFare = 0, longestTrip = null, longestDuration = 0, tripCount = 0, exits = 0, unknownTrips = 0;
    const destinations = new Map();
    for (const trip of trips) {
      if (trip.isCancel) continue;
      tripCount++;
      const amount = positiveFare(trip.amount);
      if (amount !== null && amount > topFare) { topFare = amount; topTrip = trip; }
      const duration = elapsedMinutes(trip.boardTime, trip.alightTime);
      if (duration !== null && duration > longestDuration) { longestDuration = duration; longestTrip = trip; }
      const pickup = classifyFeaturedPlace(trip.boardPlace);
      const dropoff = classifyFeaturedPlace(trip.alightPlace);
      if (pickup.status === 'outside' || dropoff.status === 'inside') continue;
      if (pickup.status === 'inside' && dropoff.status === 'outside') {
        exits++;
        destinations.set(dropoff.area, (destinations.get(dropoff.area) || 0) + 1);
      } else unknownTrips++;
    }
    if (topTrip) fare.push({ date: drive.date, value: topFare, boardPlace: typeof topTrip.boardPlace === 'string' ? topTrip.boardPlace : '', alightPlace: typeof topTrip.alightPlace === 'string' ? topTrip.alightPlace : '' });
    else summary.fareUnavailableDays++;
    if (longestTrip) tripDurations.push({ date: drive.date, value: longestDuration, boardTime: longestTrip.boardTime, alightTime: longestTrip.alightTime, boardPlace: typeof longestTrip.boardPlace === 'string' ? longestTrip.boardPlace : '', alightPlace: typeof longestTrip.alightPlace === 'string' ? longestTrip.alightPlace : '' });
    else summary.tripDurationUnavailableDays++;
    summary.unknownPlaceTrips += unknownTrips;
    if (tripCount > 0 && (exits > 0 || unknownTrips === 0)) {
      outside.push({ date: drive.date, value: exits, unknownTrips, destinations: [...destinations].map(([place, count]) => ({ place, count })).sort((a, b) => b.count - a.count || compareNames(a.place, b.place)) });
    } else summary.outsideUnavailableDays++;
  }
  const count = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 10;
  return { fare: fare.sort(highestFirst).slice(0, count), long: tripDurations.sort(highestFirst).slice(0, count), short: durations.sort(lowestFirst).slice(0, count), outside: outside.sort(highestFirst).slice(0, count), summary };
}
