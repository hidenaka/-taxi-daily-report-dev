// 各社の発表対象期間だけ使う。日付は羽田の予定到着日(JST)、深夜の実到着日ではない。
// https://press.jal.co.jp/ja/items/uploads/7267dfd38b677a563e8875bf9fe9e5efd199dbef.pdf pp.2–3
// https://www.airdo.jp/corporate/release/2026/release-10759.html
// https://flyteam.jp/news/article/146964 (ANAは国内・国際の期間平均のみ)
const peak = {
  first: '2026-12-25', last: '2027-01-03',
  jal: [58.8,69.9,63.0,66.6,79.3,79.4,72.7,65.4,75.7,80.3],
  jalIntl: [76.0,76.7,74.3,73.1,74.7,78.0,71.8,72.7,82.3,85.2],
  airdo: [70.2,88.2,84.8,85.0,93.8,93.4,90.3,86.0,90.9,91.4],
  ana: 76.7, anaIntl: 82.0
};

// 羽田の共同運航表示 (HD44/NH4744 等)。データ配信側はANAの便名で収録。
export function operatingNumber(number) {
  return number?.replace(/^NH(47|38|24)(\d\d)$/, (_, group, digits) =>
    ({47:'HD',38:'7G',24:'6J'})[group] + Number(digits));
}

function booking(f, day) {
  if (!day || day < peak.first || day > peak.last) return null;
  const i = (Date.parse(day) - Date.parse(peak.first)) / 86400000;
  if (!Number.isInteger(i)) return null;
  const code = operatingNumber(f.flightNumber);
  if (/^HD\d+$/.test(code) && !f.isInternational && /^(CTS|AKJ|HKD|MMB|OBO|KUH)$/.test(f.from))
    return [peak.airdo[i], 'AIRDO 北海道発・日別'];
  if (/^JL\d+$/.test(code)) return f.isInternational
    ? [peak.jalIntl[i], 'JAL 日本着・日別'] : [peak.jal[i], 'JAL 国内上り・日別'];
  if (/^NH\d+$/.test(code)) return f.isInternational
    ? [peak.anaIntl, 'ANA 国際・期間平均'] : [peak.ana, 'ANA 国内・期間平均'];
  return null;
}

function setPassengers(f, n) {
  if (!Object.hasOwn(f, 'estimatedPaxModel')) {
    f.estimatedPaxModel = f.estimatedPax ?? null;
  }
  f.estimatedPax = n;
  // 配信元 taxi-estimator の時間帯・遅延・天候補正と40%上限を保持する。
  if (Number.isFinite(f.taxiBaseRate)) {
    const rate = f.taxiBaseRate * (f.taxiBoost ?? 1) * (f.taxiDelayBoost ?? 1) * (f.taxiLightningBoost ?? 1);
    f.estimatedTaxiPax = Math.round(n * Math.min(0.4, rate));
  }
}

export function applyPassengerEstimate(f, day, observed) {
  if (f.status === '欠航') return;
  // https://www.airdo.jp/service/fleet/boeing73d/
  if (f.aircraftCode === '73D' && /^HD\d+$/.test(operatingNumber(f.flightNumber))) {
    f.seatCount = 144;
    if (f.paxSource !== 'notice' && f.loadFactor > 0) setPassengers(f, Math.round(144 * f.loadFactor));
  }
  if (observed) {
    applyPassengerEstimate(f, day);
    return setNoticePassengers(f, observed);
  }
  if (f.paxSource === 'notice') return;
  const b = booking(f, day);
  if (!b?.[0] || !(f.seatCount > 0)) return;
  f.bookingScope = b[1];
  f.paxSource = 'booking';
  f.loadFactorSource = 'booking';
  f.loadFactor = b[0] / 100;
  setPassengers(f, Math.round(f.seatCount * b[0] / 100));
}

export function setNoticePassengers(f, nf) {
  if (!Number.isInteger(nf.pax) || nf.pax <= 0 || f.status === '欠航') return;
  if (f.paxSource === 'notice' && f.paxApprox === false && nf.paxApprox !== false) return;
  if (f.paxSource !== 'notice') f.beforeNoticePax = f.estimatedPax;
  if (nf.history || nf.updatedAt) f.paxHistory = nf.history ?? [nf];
  setPassengers(f, nf.pax);
  f.paxSource = 'notice';
  f.paxApprox = nf.paxApprox !== false;
  f.loadFactorSource = 'notice';
  f.loadFactor = f.seatCount >= nf.pax ? nf.pax / f.seatCount : null;
}

// 既存の配信は「時刻」の約だけを構造化する。人数の「約」は同じ便の原文で見る。
// 原文が無い、または人数が一意に特定できないときも概算扱い。
export function passengerNotice(nf, notice) {
  if (typeof nf.paxApprox === 'boolean' || !nf.pax) return nf;
  const text = (notice.liveText || notice.flightNoticeText || '').normalize('NFKC').replace(/\s/g, '');
  const name = String(nf.name || '').normalize('NFKC').replace(/\s/g, '');
  const pos = text.indexOf(name);
  if (!name || pos < 0) return nf;
  const block = text.slice(pos + name.length, pos + name.length + 90)
    .split(/(?:ANA|JAL|SKY|ADO|SFJ|SNA|全日空|日本航空|エアドゥ|スカイマーク)\d|第\d乗り場|[●・]/)[0];
  const m = (name + block).match(/(約|およそ|概ね)?(\d+)(?:人|名)(程度|前後|ほど|程|くらい|位)?/);
  return { ...nf, paxApprox: !m || Number(m[2]) !== nf.pax || !!(m[1] || m[3]) };
}
