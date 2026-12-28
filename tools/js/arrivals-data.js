import { applyPassengerEstimate, operatingNumber, passengerNotice, setNoticePassengers } from './arrivals-pax.js';

export async function loadArrivals() {
  // GitHub Pages の CDN キャッシュもバイパスするため URL に時刻クエリを付与
  const res = await fetch(`./data/arrivals.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  try {
    // 開発画面も本番で一度だけ収集した補完データを使う。
    const preview = globalThis.location?.pathname?.startsWith('/-taxi-daily-report-dev/');
    const url = preview
      ? 'https://raw.githubusercontent.com/hidenaka/taxi-daily-report/main/tools/data/haneda-sky.json'
      : './data/haneda-sky.json';
    const opts = {cache:'no-store', signal:AbortSignal.timeout(2500)};
    let sky = await fetch(url, opts);
    if (preview && sky.status === 404) sky = await fetch('./data/haneda-sky.json', opts);
    if (sky.ok) mergeSky(data, await sky.json());
  } catch { /* 補完停止時もODPTは表示する */ }
  return normalizeArrivals(data);
}

// ODPT が時刻未確定便で返す "to be determined" を null に正規化する。
// nullish coalescing (`??`) のフォールバックは文字列を素通しするため、ここで吸収する。
// 予定を過ぎても着陸の証拠にはならない。
export function normalizeArrivals(data, now = new Date()) {
  if (!Array.isArray(data?.flights)) return data;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const day = dataDayOf(data);
  const previous = isStaleForToday(data, now);
  const expired = previous && dataDayOf(data) !== shiftDay(jstDayString(now), -1);
  for (const f of data.flights) {
    for (const key of ['estimatedTime', 'scheduledTime', 'actualTime']) {
      if (f[key] === 'to be determined') f[key] = null;
    }
    const t = flightTime(f);
    // 23時台に取得済みの「翌0時到着実績」は、その前の運航日の同名便。
    // 深夜の再照会で得た実績だけが、元の時刻表の翌日に属する。
    const priorArrival = f.actualTime && crossesMidnight(f, t) && day && !f.overnightActual;
    const observed = !priorArrival && data.noticePassengers?.[f.flightNumber];
    applyPassengerEstimate(f, priorArrival ? shiftDay(day, -1) : day, observed);
    if (isLaneNo(observed?.stall) && f.status !== '欠航') {
      f.poolLaneModel = f.poolLane;
      f.poolLane = observed.stall;
      f.laneSource = 'notice';
    }
    if (expired || priorArrival) {
      f.previousService = true;
    } else if (previous && !crossesMidnight(f, t)) f.previousService = true;
    if (f.status === '欠航') continue;
    if (f.actualTime) f.status = '到着';
    else if (f.status === '不明') {
      const diff = flightOffset(f, nowMin, t);
      f.status = diff !== null && diff <= 0 ? '到着未確認' : '飛行中';
    }
  }
  return data;
}

// 同じ遅延を 00:42 と返す会社と 24:42 と返す会社がある。
function crossesMidnight(f, time) {
  const m = minutesOfDay(time);
  return isPastMidnightTime(time) || (m != null && m < CARRIED_OVER_UNTIL_HOUR * 60
    && (timeToMinutes(f.scheduledTime) >= 12 * 60 || f.noticePending));
}

export function flightTime(f) {
  return f.actualTime || f.estimatedTime || f.scheduledTime;
}

function flightOffset(f, nowMin, t = flightTime(f)) {
  const m = timeToMinutes(t);
  if (!Number.isFinite(m)) return null;
  if (f.previousService && crossesMidnight(f, t)) return m % 1440 - 1440 - nowMin;
  if (crossesMidnight(f, t)) {
    const extended = m < 1440 ? m + 1440 : m;
    return extended - (nowMin < 720 ? 1440 : 0) - nowMin;
  }
  if (f.previousService) return m - 1440 - nowMin;
  return minutesFromNow(t, nowMin);
}

export function filterByTerminals(arrivals, terminals) {
  const set = new Set(terminals);
  return arrivals.flights.filter(f => set.has(f.terminal));
}

// poolLane(乗り場号 1-4) で便を絞る。lane が 0/falsy なら全件(フィルタ無し)。
export function filterByLane(flights, lane) {
  if (!lane) return flights || [];
  return (flights || []).filter(f => f.poolLane === lane);
}

// 「到着の谷間」検出: ロビーに出る時刻(遅延込み=lobbyExitTime優先)を15分ビンで並べ、
// ロビー客がぐっと減る区間(=次にタクシー需要が手薄になる時間帯)を返す。
// 遅延で便が後ろにずれてできた空白も lobbyExitTime で見るので自動的に拾える。
// 判定: ビンのロビー出 pax が「直近の中央値×lowRatio」と下限 lowFloor の大きい方を下回る or 便0 → 手薄。
//       手薄が連続し、その後に通常の到着が戻る(末尾の本日終了は除外)区間を「谷間/手薄」とする。
// 返り値: { kind:'gap'(>=minGapMin) | 'lull', startMin, endMin, durationMin } または null。
export function detectArrivalGap(flights, nowMin, opts = {}) {
  const BIN = opts.binMin ?? 15;
  const lookahead = opts.lookaheadMin ?? 240;
  const minGap = opts.minGapMin ?? 30;
  const lowRatio = opts.lowRatio ?? 0.4;
  const lowFloor = opts.lowFloor ?? 350;
  const upcoming = [];
  for (const f of (flights || [])) {
    if (f.status === '欠航') continue;
    const diff = flightOffset(f, nowMin, f.lobbyExitTime ?? flightTime(f));
    const tm = diff == null ? null : nowMin + diff;
    if (tm == null || tm < nowMin || tm > nowMin + lookahead) continue;
    upcoming.push({ tm, pax: typeof f.estimatedPax === 'number' ? f.estimatedPax : 0 });
  }
  if (upcoming.length === 0) return null;
  const lastMin = Math.max(...upcoming.map((u) => u.tm));
  const bins = new Map();
  for (const u of upcoming) {
    const b = Math.floor(u.tm / BIN) * BIN;
    const cur = bins.get(b) || { pax: 0, count: 0 };
    cur.pax += u.pax; cur.count += 1; bins.set(b, cur);
  }
  const paxVals = [...bins.values()].map((b) => b.pax).sort((a, b) => a - b);
  const ref = paxVals.length ? paxVals[Math.floor(paxVals.length / 2)] : 0;
  const threshold = Math.max(lowFloor, ref * lowRatio);
  const isLull = (slot) => { const b = bins.get(slot); return !b || b.count === 0 || b.pax < threshold; };
  const startSlot = Math.floor(nowMin / BIN) * BIN;
  const lastSlot = Math.floor(lastMin / BIN) * BIN;
  for (let slot = startSlot; slot <= lastSlot; slot += BIN) {
    if (!isLull(slot)) continue;
    let run = slot;
    while (run + BIN <= lastSlot && isLull(run + BIN)) run += BIN;
    if (run < lastSlot) { // run の後に通常の到着が戻る(=末尾の本日終了ではない)
      const durationMin = (run + BIN) - slot;
      return { kind: durationMin >= minGap ? 'gap' : 'lull', startMin: slot, endMin: run + BIN, durationMin };
    }
    break; // 末尾の空白(以降便なし)は谷間にしない
  }
  return null;
}

export function filterByTimeWindow(flights, nowDate, pastMinutes = 30, futureMinutes = 180) {
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  return flights.filter(f => {
    const diff = flightOffset(f, nowMin);
    return f.noticePending || (diff !== null && diff >= -pastMinutes && diff <= futureMinutes);
  });
}

// 混雑の色分けのしきい値。30分コマの定員(座席数)合計で見る。
// 実測(7日ぶん・T1+T2・30分コマ): 25% 2100 / 中央 2900 / 75% 3600。
// 昼は3000〜4400、深夜は200〜500と10倍以上ひらく。
// 三等分になる 2500/3500 に置いた(実測で 少ない31% / 普通39% / 多い31%)。
// 以前は 430/860 で、実値のはるか下にあったため ほぼ全部が「多い」に振り切れ、
// 色を見ても空いている時間帯が分からなかった。
export const DENSITY_HIGH = 3500;
export const DENSITY_MID = 2500;

function classifyDensity(value) {
  if (value >= DENSITY_HIGH) return 'high';
  if (value >= DENSITY_MID) return 'mid';
  return 'low';
}

// 同じ判定を外からも使えるように(テスト・他画面用)
export function classifyDensityFor(value) {
  return classifyDensity(value);
}

export function aggregateHeatmapClient(flights) {
  const bins = new Map();
  for (const f of flights) {
    const t = f.estimatedTime ?? f.scheduledTime;
    if (!t) continue;
    const [h, m] = t.split(':').map(Number);
    const binMin = m < 30 ? '00' : '30';
    const key = `${String(h).padStart(2, '0')}:${binMin}`;
    if (!bins.has(key)) {
      bins.set(key, {
        bin: key, totalPax: 0, internationalPax: 0,
        flightCount: 0, unknownCount: 0, delayedCount: 0, internationalCount: 0,
        reachNoneCount: 0, cancelledCount: 0
      });
    }
    const b = bins.get(key);
    // 欠航便は降客をもたらさない。降客数には含めず別計上する。
    if (f.status === '欠航') { b.cancelledCount += 1; continue; }
    b.flightCount += 1;
    // 人数は座席数(定員)で数える。以前は搭乗率0.7を掛けた推定降客数だったが、
    // その率は実測ではなく決め打ちだった(本人指示「実数は表示」)。
    const seats = (typeof f.seatCount === 'number' && f.seatCount > 0) ? f.seatCount : null;
    if (seats === null) b.unknownCount += 1;
    else {
      b.totalPax += seats;
      if (f.isInternational) b.internationalPax += seats;
    }
    if (f.isInternational) b.internationalCount += 1;
    if (isDelayedFlight(f)) b.delayedCount += 1;
    if (f.reachTier === 'none') b.reachNoneCount += 1;
  }
  const arr = Array.from(bins.values()).sort((a, b) => a.bin.localeCompare(b.bin));
  return arr.map(b => ({
    ...b,
    densityTier: classifyDensity(b.totalPax)
  }));
}

export function summarizeFlights(flights, opts = {}) {
  const windowHours = opts.windowHours ?? 3.5;
  const windowLabel = opts.windowLabel ?? '直近3時間';
  // 欠航便は降客をもたらさないので集計から除外し、別途 cancelledCount で数える。
  const cancelledCount = flights.filter(f => f.status === '欠航').length;
  const operating = flights.filter(f => f.status !== '欠航');
  // 座席数(定員)の合計。推定の降客数ではない。
  const seatsOf = (f) => (typeof f.seatCount === 'number' && f.seatCount > 0) ? f.seatCount : 0;
  const totalPax = operating.reduce((s, f) => s + seatsOf(f), 0);
  const internationalPax = operating
    .filter(f => f.isInternational)
    .reduce((s, f) => s + seatsOf(f), 0);
  const totalFlights = operating.length;
  const internationalCount = operating.filter(f => f.isInternational).length;
  const delayedCount = operating.filter(f => f.noticePending || isDelayedFlight(f)).length;
  const unknownCount = operating.filter(f => !(typeof f.seatCount === 'number' && f.seatCount > 0)).length;
  const hourlyAvg = totalFlights > 0 ? Math.round(totalPax / windowHours) : 0;
  const reachNoneCount = operating.filter(f => f.reachTier === 'none').length;
  return {
    totalPax, internationalPax,
    totalFlights, internationalCount,
    delayedCount, unknownCount, hourlyAvg,
    windowLabel,
    reachNoneCount, cancelledCount
  };
}

function timeToMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function sortFlightsByTime(flights) {
  return [...flights].sort((a, b) => {
    const ta = timeToMinutes(a.estimatedTime ?? a.scheduledTime) ?? Infinity;
    const tb = timeToMinutes(b.estimatedTime ?? b.scheduledTime) ?? Infinity;
    return ta - tb;
  });
}

// 乗り場(号)別 到着見込み。これから windowMin 分以内にロビー出口へ出てくる便を号別に集計。
// 欠航は除外。時刻は lobbyExitTime 優先(無ければ estimatedTime/scheduledTime)。
// poolLane(1-4) が未確定の便(出口未割当)は undetermined として別数える。
export const NORIBA_LABELS = { 1: 'T1 南', 2: 'T1 北', 3: 'T2 北', 4: 'T2 南・国際' };

// 21時以降は「最終便」を明確に出すための基準時刻(JST 時)。
export const LATE_NIGHT_FROM_HOUR = 21;

export function summarizeByNoriba(arrivals, nowDate, windowMin) {
  const lanes = {};
  for (const n of [1, 2, 3, 4]) {
    lanes[n] = { lane: n, label: NORIBA_LABELS[n], count: 0, taxiPax: 0, seatSum: 0, seatUnknown: 0, flights: [], lastFlight: null, _lastDiff: -1 };
  }
  let undetermined = 0;
  const isLateNight = nowDate.getHours() >= LATE_NIGHT_FROM_HOUR;
  if (!arrivals || !Array.isArray(arrivals.flights)) {
    return { lanes: [lanes[1], lanes[2], lanes[3], lanes[4]], undetermined, windowMin, isLateNight };
  }
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  for (const f of arrivals.flights) {
    if (f.status === '欠航') continue;
    const t = f.lobbyExitTime ?? flightTime(f);
    const diff = flightOffset(f, nowMin, t);
    if (diff === null) continue;
    if (diff < 0) continue; // 既に過ぎた便は対象外
    if (!Number.isInteger(f.poolLane) || f.poolLane < 1 || f.poolLane > 4) {
      if (diff <= windowMin) undetermined++;
      continue;
    }
    const lane = lanes[f.poolLane];
    const seat = (typeof f.seatCount === 'number' && f.seatCount > 0) ? f.seatCount : null;
    // 最終便: これから到着する便のうち最も遅い到着(窓に関係なく当日全体)
    if (diff > lane._lastDiff) {
      lane._lastDiff = diff;
      lane.lastFlight = { time: f.estimatedTime ?? f.scheduledTime ?? t, fromName: f.fromName, flightNumber: f.flightNumber, seatCount: seat };
    }
    // 窓内の集計
    if (diff <= windowMin) {
      lane.count += 1;
      lane.taxiPax += (typeof f.estimatedTaxiPax === 'number' ? f.estimatedTaxiPax : 0);
      if (seat !== null) lane.seatSum += seat; else lane.seatUnknown += 1;
      lane.flights.push({ time: t, fromName: f.fromName, flightNumber: f.flightNumber, taxiPax: f.estimatedTaxiPax ?? null, seatCount: seat });
    }
  }
  for (const n of [1, 2, 3, 4]) {
    lanes[n].flights.sort((a, b) => (timeToMinutes(a.time) ?? 0) - (timeToMinutes(b.time) ?? 0));
    delete lanes[n]._lastDiff;
  }
  return { lanes: [lanes[1], lanes[2], lanes[3], lanes[4]], undetermined, windowMin, isLateNight };
}

// 遅れとみなす下限(分)。時間帯別グラフのバッジと集計で共通。
export const DELAY_MIN = 15;

// その便が何分遅れたか。数えられなければ null。
//
// 実際に着いた時刻(actualTime)を優先する。確定後のデータは estimatedTime が
// 定刻のまま残り、実際の到着だけ actualTime に入るため(実データで確認:
// 9/8 JL914 定刻18:15 / 予定18:15 / 実際18:44)。まだ着いていない便は
// actualTime が無いので、到着予定(estimatedTime)で数える。
// 早着はマイナスにせず0分あつかい。日またぎは wrapHalfDay で補正する。
export function delayMinutesOf(f) {
  if (!f) return null;
  const sched = timeToMinutes(f.scheduledTime);
  const ref = timeToMinutes(f.actualTime ?? f.estimatedTime ?? null);
  if (sched === null || ref === null) return null;
  return Math.max(0, wrapHalfDay(ref - sched));
}

// 15分以上の遅れか。欠航は数えない(そもそも到着しない)。
export function isDelayedFlight(f) {
  if (!f || f.status === '欠航') return false;
  const d = delayMinutesOf(f);
  return d !== null && d >= DELAY_MIN;
}

// 大幅遅延とみなす遅延分数の下限。
export const BIG_DELAY_MIN = 30;

// 到着予定がこの分数より過去の便は「大幅遅延」枠に出さない
// (羽田APIが国際便のstatusを「到着」に更新しないまま何時間も残る実例があり、
//  とっくに着いた便が到着予定として居座って下の便リストとズレる 2026-08-08報告)。
export const TOPIC_PAST_GRACE_MIN = 30;

// 日またぎ補正: HH:MM同士の引き算を [-720, 720) 分に正規化する。
// 例) 定刻23:50→予定0:40 は -1390 ではなく +50分遅延。
function wrapHalfDay(diffMin) {
  if (diffMin < -720) return diffMin + 1440;
  if (diffMin >= 720) return diffMin - 1440;
  return diffMin;
}

// 大幅遅延便（予定より BIG_DELAY_MIN 分以上遅れている未到着便）を抽出する。
// nowMinutes (0:00からの分) を渡すと、到着予定が TOPIC_PAST_GRACE_MIN 分より
// 過去の便を除外し、並び順も「今から近い順」(日またぎ考慮) になる。
//
// opts.includeNotice=true で「現地掲示に載っている便」も遅れ幅に関係なく拾う。
// 掲示は羽田タクシーセンターの【遅れ便情報】そのもので、乗り場が確定している
// 唯一の情報源。実データ(2026-06-26の掲示14便)では掲示便の多くが遅れ30分未満で、
// 遅れ幅だけで切ると「確定情報が消えて推定だけが残る」逆転が起きていた。
export function detectTopics(flights, nowMinutes = null, opts = {}) {
  const includeNotice = opts.includeNotice === true;
  const topics = [];
  for (const f of flights) {
    if (f.previousService || f.status === '到着' || f.status === '欠航') continue;
    const posted = includeNotice && (f.laneSource === 'notice' || f.noticePending);
    const sched = timeToMinutes(f.scheduledTime);
    // 掲示に出ている便は掲示の到着予定を正とする。APIが定刻のまま更新されていない
    // ことがあり(実データ: JL920 定刻22:00のまま/掲示23:37)、遅れ幅も掲示から数え直す。
    const displayTime = (posted && f.noticeEta) ? f.noticeEta : (f.estimatedTime ?? f.scheduledTime);
    const disp = timeToMinutes(displayTime);
    const est = timeToMinutes(f.estimatedTime ?? f.scheduledTime);
    const ref = (posted && disp !== null) ? disp : est;
    const delayMin = (sched !== null && ref !== null)
      ? Math.max(0, wrapHalfDay(ref - sched))
      : 0;
    if (delayMin < BIG_DELAY_MIN && !posted) continue;
    if (nowMinutes !== null && disp !== null) {
      const rel = wrapHalfDay(disp - nowMinutes);
      if (!f.noticePending && rel < -TOPIC_PAST_GRACE_MIN) continue; // 30分以上過去=表示しない
    }
    topics.push({
      flightNumber: f.flightNumber,
      fromName: f.fromName,
      terminal: f.terminal,
      poolLane: f.poolLane ?? null,
      scheduledTime: f.scheduledTime,
      estimatedTime: f.estimatedTime ?? f.scheduledTime,
      displayTime,
      delayMin,
      estimatedPax: f.estimatedPax ?? null,
      paxSource: f.paxSource ?? null,
      paxApprox: f.paxApprox,
      laneSource: f.laneSource ?? null,
      poolLaneModel: f.poolLaneModel ?? null,
      noticeEta: f.noticeEta ?? null,
      laneActual: f.laneActual ?? null,
      laneActualDiffers: f.laneActualDiffers ?? false
    });
  }
  const sortKey = (t) => {
    const m = timeToMinutes(t.displayTime ?? t.estimatedTime);
    if (m === null) return Infinity;
    return nowMinutes !== null ? wrapHalfDay(m - nowMinutes) : m;
  };
  topics.sort((a, b) => sortKey(a) - sortKey(b));
  return topics;
}

// --- 遅延便の「並ぶ乗り場」ガイド (2026-08-15 本人要望) ---------------------
// 遅れた便は通常と違う号に着くことがある。実測(現地掲示で号が確定した27便)では
// 6便=22% が静的推定と違う号だった。しかも食い違いは必ず同じターミナル内の隣同士
// (T1: 1↔2 / T2: 3↔4) で起きるので、ターミナルだけ見て並ぶと外れる。
// 便を時刻順に並べただけでは「どこに並ぶか」が読み取れないため、号でまとめ直す。

const isLaneNo = (n) => Number.isInteger(n) && n >= 1 && n <= 4;

// 1便の「並ぶ号」を根拠の強い順に決める。決まらなければ null(当てずっぽうで出さない)。
//   notice   … 今夜の現地掲示で確定
//   actual   … 同じ便・同じ時間帯で実際に着いた実績(＝遅れた日の過去の傾向)
//   estimate … 到着口からの静的推定(＝通常時の号)
//
// 3つの見方(通常時 / 遅れた日の傾向 / 今夜の確定)を潰さずに全部返す。乗務員が
// 「ふだんはここだが遅れると向こう、今夜は掲示で確定」を自分で読めるようにするため
// (2026-08-15 本人要望)。決定に使った1つだけ返すと比較ができない。
export function resolveTopicLane(t) {
  if (!t) return null;
  // 通常時の号 = 静的推定。掲示が上書きしていれば退避した poolLaneModel が元の値。
  const normalLane = isLaneNo(t.poolLaneModel) ? t.poolLaneModel
    : (t.laneSource === 'notice' ? (isLaneNo(t.poolLane) ? t.poolLane : null)
      : (isLaneNo(t.poolLane) ? t.poolLane : null));
  // 遅れた日の過去の傾向(実績は現地掲示の履歴＝遅延便のみから学習している)
  const trend = (t.laneActual && isLaneNo(t.laneActual.stall))
    ? { lane: t.laneActual.stall, n: t.laneActual.n ?? null, share: t.laneActual.share ?? null }
    : null;
  // 今夜の確定
  const confirmedLane = (t.laneSource === 'notice' && isLaneNo(t.poolLane)) ? t.poolLane : null;

  const base = { normalLane, trend, confirmedLane };
  if (confirmedLane != null) return { ...base, lane: confirmedLane, basis: 'notice', basisN: null };
  if (trend) return { ...base, lane: trend.lane, basis: 'actual', basisN: trend.n };
  if (isLaneNo(t.poolLane)) return { ...base, lane: t.poolLane, basis: 'estimate', basisN: null };
  return null;
}

// pool-status から1号ぶんの待機車両(量の目安)を作る。号別カードと遅延便ガイドの共通規則。
// fillRate(全レーン埋まり率0-1)が主系 — 旧 occ/実スロット数は前列のみで遠景の満車を
// 過小評価していた(満車でも「並」)。fillRate が無いデータは従来 occ にフォールバック。
// typicalFillRate があれば「その号のいつも」との比較も付ける(号ごとに普段が大きく違う)。
export function laneOccupancy(poolStatus, lane) {
  const st = poolStatus && poolStatus.stalls ? poolStatus.stalls['stall' + lane] : null;
  if (st && typeof st.fillRate === 'number') {
    const segments = fillRateSegments(st.fillRate);
    const out = { segments, label: occupancyLabel(segments), vehicles: st.occ ?? null, fillPct: Math.round(st.fillRate * 100) };
    if (typeof st.typicalFillRate === 'number' && st.typicalFillRate > 0) {
      out.typicalPct = Math.round(st.typicalFillRate * 100);
      out.vsTypical = compareToTypical(st.fillRate, st.typicalFillRate);
    }
    return out;
  }
  if (st && typeof st.occ === 'number') {
    const segments = occupancySegments(st.occ, STALL_CAPACITY[lane] || 16);
    return { segments, label: occupancyLabel(segments), vehicles: st.occ };
  }
  return { segments: 0, label: null, vehicles: null };
}

// ガイドに載せる先の長さ。ページ既定の表示窓(+180分)に合わせる。
// 「今どこに並ぶか」の材料なので、10時間先の遅延便を混ぜると読めなくなる
// (実データ: 20:10定刻→24:43予定の便が昼のうちから出ていた)。落とした件数は必ず表示する。
export const DELAY_GUIDE_HORIZON_MIN = 180;

/**
 * detectTopics の結果を「号」ごとにまとめる。号の並びは到着が近い順(topics の順)。
 * @param {Array} topics detectTopics の戻り値
 * @param {object|null} poolStatus pool-status.json (待機車両の量を添えるため。無くても動く)
 * @param {{nowMinutes?:number|null, horizonMin?:number|null}} opts nowMinutes を渡すと先の便を laterCount へ回す
 * @returns {{lanes:Array, unresolved:Array, total:number, laterCount:number}}
 */
export function buildDelayLaneGuide(topics, poolStatus = null, opts = {}) {
  const nowMinutes = opts.nowMinutes ?? null;
  const horizonMin = opts.horizonMin === undefined ? DELAY_GUIDE_HORIZON_MIN : opts.horizonMin;
  const all = Array.isArray(topics) ? topics : [];
  const list = [];
  let laterCount = 0;
  for (const t of all) {
    if (nowMinutes !== null && horizonMin !== null) {
      const est = timeToMinutes(t.displayTime ?? t.estimatedTime);
      if (est !== null && wrapHalfDay(est - nowMinutes) > horizonMin) { laterCount += 1; continue; }
    }
    list.push(t);
  }
  const byLane = new Map();
  const unresolved = [];
  for (const t of list) {
    const r = resolveTopicLane(t);
    if (!r) { unresolved.push(t); continue; }
    if (!byLane.has(r.lane)) byLane.set(r.lane, []);
    byLane.get(r.lane).push({ ...t, ...r });
  }
  // 号は常に 1→4 の順に並べる。乗り場は動かないので、見るたび同じ位置にある方が探しやすく、
  // 上の「乗り場の状況」カード(1〜4号)とも突き合わせやすい。便は号の中で到着が近い順。
  const lanes = [...byLane.entries()].sort((a, b) => a[0] - b[0]).map(([lane, flights]) => ({
    lane,
    terminal: lane <= 2 ? 'T1' : 'T2',
    count: flights.length,
    pax: flights.reduce((s, f) => s + (typeof f.estimatedPax === 'number' ? f.estimatedPax : 0), 0),
    // 号のうち1便でも掲示/実績で裏が取れていれば、その号の確度として持ち上げる
    strongest: flights.some((f) => f.basis === 'notice') ? 'notice'
      : (flights.some((f) => f.basis === 'actual') ? 'actual' : 'estimate'),
    occupancy: laneOccupancy(poolStatus, lane),
    flights,
  }));
  return { lanes, unresolved, total: list.length, laterCount };
}

export function minutesSince(isoString) {
  const t = new Date(isoString);
  return Math.floor((Date.now() - t.getTime()) / 60000);
}

const STALENESS_WARN_MIN = 30;
const STALENESS_CRITICAL_MIN = 90;
const SUPPRESS_BEFORE_JST_HOUR = 5;

function jstHour(date) {
  const jstStr = date.toLocaleString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', hour12: false });
  return parseInt(jstStr, 10);
}

// 便配列から「出発地別の便数」リストを返す純関数。
// 便数降順、同点は fromName 昇順。
// fromName が無い便は除外。
export function listOriginOptions(flights) {
  if (!Array.isArray(flights) || flights.length === 0) return [];
  const map = new Map();
  for (const f of flights) {
    if (!f.fromName) continue;
    map.set(f.fromName, (map.get(f.fromName) || 0) + 1);
  }
  return [...map.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .map(([fromName, count]) => ({ fromName, count }));
}

export function classifyStaleness(updatedAtIso, now) {
  if (!updatedAtIso) return { level: 'suppressed', ageMinutes: null };
  if (jstHour(now) < SUPPRESS_BEFORE_JST_HOUR) {
    return { level: 'suppressed', ageMinutes: null };
  }
  const ageMinutes = Math.floor((now.getTime() - new Date(updatedAtIso).getTime()) / 60000);
  if (ageMinutes < STALENESS_WARN_MIN) return { level: 'fresh', ageMinutes };
  if (ageMinutes <= STALENESS_CRITICAL_MIN) return { level: 'warn', ageMinutes };
  return { level: 'critical', ageMinutes };
}

// 乗り場(号)の実績パターン(lane-patterns.json)を取得。失敗時は null(実績表示なしで安全劣化)。
export async function loadLanePatterns() {
  try {
    const res = await fetch(`./data/lane-patterns.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// --- 実績パターンの適用 (2026-08-14) ---------------------------------------
// 遅延便は通常と違う号に着くことがある。現地掲示で確定した過去の実績から
// 「この便・この時間帯なら実際はこの号」を出す。推定と食い違うときだけ意味を持つ。
// 判定順: 便×時間帯 → 便 → 時間帯×航空会社。実績が無ければ何も言わない。

const LANE_DECISIVE_SHARE = 0.7;

/** "0:48"/"23:59" → 時間帯バンド。深夜は翌日側に送る(計測側 lane-actuals.mjs と同じ規則)。 */
export function laneTimeBand(text) {
  const m = String(text ?? '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return 'unknown';
  const h = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (h > 29 || mm > 59) return 'unknown';
  // 翌日側に送るのは 0:00-4:59 だけ。h<12 にしていたため朝6時の便が
  // 「深夜1時以降」に分類され、深夜便の実績が朝の便に当たっていた(2026-08-14 本人指摘)。
  const min = (h < 5 ? h + 24 : h) * 60 + mm;
  if (min < 22 * 60) return 'day';
  if (min < 23 * 60) return 'late22';
  if (min < 24 * 60) return 'late23';
  if (min < 25 * 60) return 'mid00';
  return 'mid01+';
}

const laneNormFn = (s) => {
  const m = String(s ?? '').replace(/\s/g, '').toUpperCase().match(/^([A-Z0-9]{2})0*(\d+)$/);
  return m ? m[1] + m[2] : null;
};

function lanePick(entry, basis) {
  return { stall: entry.stall, share: entry.share, n: entry.n, basis };
}

/**
 * 1便に実績パターンを当てる。無ければ null。
 *
 * 表示に使う根拠は「便×時間帯」だけに絞る (2026-08-14 本人指摘で厳格化):
 *  - 便別(byFlight)は時間帯を無視するため、同じ便が時刻で号を変える実態と矛盾する
 *    (NH84: 23:59着→3号 / 0:48着→4号)。22時台の便に0時台の実績を当ててしまう。
 *  - 時間帯×航空会社(byPattern)は粗すぎる。実データで late23|NH は 3号2回/4号2回の
 *    share=0.5(まったく傾向なし)なのに、23時台のANA便すべてに「4号」と出ていた。
 * どちらも学習の材料としては残すが、断定表示の根拠にはしない。
 * 拮抗(share<0.7)する組合せも表示しない — 迷っている情報を断定で見せない。
 */
export function lookupLaneActual(flight, patterns) {
  if (!flight || !patterns) return null;
  const fno = laneNormFn(flight.flightNumber);
  if (!fno) return null;
  // 掲示があればその到着予定で時間帯を判定する(APIが定刻のまま更新されない便があるため)
  const band = laneTimeBand(flight.noticeEta ?? flight.estimatedTime ?? flight.scheduledTime ?? null);
  if (band === 'unknown' || band === 'day') return null; // 実績はすべて深夜帯の掲示由来
  const fb = patterns.byFlightBand?.[`${fno}|${band}`];
  if (!fb || fb.n < 2 || fb.share < LANE_DECISIVE_SHARE) return null;
  return lanePick(fb, 'flight-band');
}

/**
 * 便配列に「遅れた日の過去の傾向」(laneActual)を付ける。
 *
 * 今夜の掲示で確定済み(laneSource==='notice')の便にも付ける。号を決めるのは掲示だが、
 * 「通常はどこ・遅れた日はどこ・今夜の確定はどこ」を並べて見せるための材料になる
 * (2026-08-15 本人要望)。掲示便では laneActualDiffers を立てない — 便一覧の
 * 「実績◯号」タグは掲示が決着済みの便に出す意味がないため。
 * @returns 推定と食い違った件数(掲示便は数えない)
 */
export function applyLaneActuals(flights, patterns) {
  if (!Array.isArray(flights) || !patterns) return 0;
  let n = 0;
  for (const f of flights) {
    if (f.status === '到着' || f.status === '欠航') continue;
    const hit = lookupLaneActual(f, patterns);
    if (!hit) continue;
    f.laneActual = hit;
    const decided = f.laneSource === 'notice';
    const est = decided ? f.poolLaneModel ?? f.poolLane : f.poolLane;
    if (!decided && est != null && hit.stall !== est) {
      f.laneActualDiffers = true;   // 推定と食い違う=乗務員に伝える価値がある
      n += 1;
    }
  }
  return n;
}

// 羽田プール現地案内(pool-notice.json)を取得。失敗時は null(バナー非表示で安全劣化)。
export async function loadPoolNotice() {
  try {
    const res = await fetch(`./data/pool-notice.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// 号(乗り場)の表示文字列。確定号があり推定と異なれば "4→3"、同じなら確定号、確定なしは推定号。
export function formatLaneDisplay(estimate, confirmed) {
  if (confirmed == null) return estimate != null ? String(estimate) : '';
  if (estimate != null && Number(estimate) !== Number(confirmed)) return `${estimate}→${confirmed}`;
  return `${confirmed}`;
}

// ── 乗り場アクティビティ（号別の今） ──────────────────────────────
function minutesToHHMM(min) {
  const h = Math.floor(min / 60) % 24, m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// 通常比: 今日の実測 ÷ この時間帯の通常。基準が小さすぎる(≈0)時は非表示。
export function classifyNormalRatio(actual, baseline) {
  if (actual == null || !(baseline > 0.3)) return { ratio: null, dir: null };
  const ratio = actual / baseline;
  const dir = ratio > 1.25 ? 'up' : (ratio < 0.75 ? 'down' : 'eq');
  return { ratio, dir };
}

// 活発はいつまで: 予測がピークの50%を下回る最初の時刻。直近で下回れば 'soon'、窓内ずっと高ければ 'long'。
export function findActiveUntil(forward, peak) {
  if (!Array.isArray(forward) || forward.length === 0 || !(peak > 0)) return null;
  const thr = peak * 0.5;
  if (forward[0].val < thr) return 'soon';
  for (let i = 1; i < forward.length; i++) {
    if (forward[i].val < thr) return i === 1 ? 'soon' : minutesToHHMM(forward[i].min);
  }
  return 'long';
}

// 号別の待機スロット総数（占有→段数スケールの容量。前列台数rowWidthではなく実スロット数）。
export const STALL_CAPACITY = { 1: 16, 2: 14, 3: 16, 4: 12 };
// 占有(待機車両数)→0..5段。容量(その号の実スロット総数)比でスケール。
export function occupancySegments(occ, capacity) {
  if (typeof occ !== 'number' || !(capacity > 0)) return 0;
  return Math.max(0, Math.min(5, Math.round((occ / capacity) * 5)));
}
// 全レーン埋まり率(0-1)→0..5段。前列のみのoccでなく、後列まで含む全レーンの埋まり具合を反映。
export function fillRateSegments(ratio) {
  if (typeof ratio !== 'number' || ratio < 0) return 0;
  return Math.max(0, Math.min(5, Math.round(ratio * 5)));
}
// 段数→短い量の言葉(評価でなく量の目安)。
export function occupancyLabel(segments) {
  if (segments == null) return null;
  return segments <= 1 ? '少なめ' : (segments <= 3 ? '並程度' : '多め');
}

// 今の埋まり率と「その号・その時間帯の普段」を比べた言葉。
// 差(パーセントポイント)で判定する — 比率だと普段が小さい号(4号)で過敏になるため。
export function compareToTypical(fillRate, typical) {
  if (typeof fillRate !== 'number' || typeof typical !== 'number' || typical <= 0) return null;
  const diff = (fillRate - typical) * 100;
  if (diff >= 15) return 'いつもより多い';
  if (diff <= -15) return 'いつもより少ない';
  return 'いつもどおり';
}

// 号別アクティビティ: 需要(summarizeByNoriba) ＋ 待機車両(pool-status) ＋ 動き(advance-forecast)。
export function buildNoribaActivity(arrivals, forecast, poolStatus, now = new Date()) {
  const demand = summarizeByNoriba(arrivals, now, 60).lanes; // [lane1..4]
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const nowBin = Math.floor(nowMin / 15);
  const fc = (forecast && Array.isArray(forecast.slots) && forecast.slots.length >= 96) ? forecast : null;
  return demand.map((d) => {
    const lane = d.lane;
    const out = {
      lane,
      terminal: lane <= 2 ? 'T1' : 'T2',
      demand: {
        flights60: d.count,
        pax60: d.taxiPax,
        planeIcons: Math.min(d.count, 5),
        morePlanes: d.count > 5,
        nextFlight: d.flights[0] || null,
        lastFlight: d.lastFlight || null,
      },
      detailFlights: d.flights,
      occupancy: { segments: 0, label: null, vehicles: null },
      movement: { level: null, normalRatio: null, ratioDir: null, activeUntil: null, sparkFuture: [], curve: null },
    };
    // 待機車両(占有)は laneOccupancy に集約(遅延便ガイドと同じ規則を2か所に持たないため)。
    out.occupancy = laneOccupancy(poolStatus, lane);
    if (!fc) return out;
    const key = 'stall' + lane;
    const dayVals = fc.slots.map((s) => (s.stalls && typeof s.stalls[key] === 'number') ? s.stalls[key] : 0);
    const peak = Math.max(...dayVals, 0);
    const bn = Math.min(nowBin, dayVals.length - 1);
    const baselineNow = dayVals[bn] || 0;
    const actualNow = (fc.current && fc.current.stalls && typeof fc.current.stalls[key] === 'number')
      ? fc.current.stalls[key] : baselineNow;
    const { ratio, dir } = classifyNormalRatio(actualNow, baselineNow);
    let level = null;
    if (peak > 0) { const r = actualNow / peak; level = r >= 0.66 ? '速い' : (r >= 0.33 ? '普通' : '遅い'); }
    const forward = [];
    for (let i = bn; i < dayVals.length; i++) forward.push({ min: i * 15, val: dayVals[i] });
    let activeUntil = findActiveUntil(forward, peak);
    // 活発untilは「今活発な時」だけ意味がある。弱い/不明の時は出さない(閑散時に「まもなく落ち着く」と誤解させない)。
    if (level !== '速い' && level !== '普通') activeUntil = null;
    const cStart = Math.max(0, bn - 8), cEnd = Math.min(dayVals.length - 1, bn + 8);
    const todayMap = {};
    if (Array.isArray(fc.actualsToday)) for (const a of fc.actualsToday) {
      if (a.stalls && typeof a.stalls[key] === 'number') todayMap[a.time] = a.stalls[key];
    }
    const normal = [], today = [], forecastArr = [];
    for (let i = cStart; i <= cEnd; i++) {
      normal.push(dayVals[i]);
      const hhmm = minutesToHHMM(i * 15);
      if (i <= bn) { today.push(todayMap[hhmm] ?? null); forecastArr.push(null); }
      else { today.push(null); forecastArr.push(dayVals[i]); }
    }
    const fillPct = peak > 0 ? Math.max(0, Math.min(100, Math.round((actualNow / peak) * 100))) : 0;
    const normalMarkerPct = (peak > 0 && baselineNow > 0.3) ? Math.max(0, Math.min(100, Math.round((baselineNow / peak) * 100))) : null;
    out.movement = {
      level, normalRatio: ratio, ratioDir: dir, activeUntil, fillPct, normalMarkerPct,
      sparkFuture: dayVals.slice(bn, bn + 6),
      curve: {
        start: minutesToHHMM(cStart * 15), now: minutesToHHMM(bn * 15), end: minutesToHHMM(cEnd * 15),
        active: (typeof activeUntil === 'string' && /^\d/.test(activeUntil)) ? activeUntil : null,
        normal, today, forecast: forecastArr, nowIndex: bn - cStart,
      },
    };
    return out;
  });
}


// ── 現地掲示(lateFlights)による便情報の上書き ─────────────────────────
// pool-notice.json の lateFlights (タクシーセンター掲示の自動構造化・2026-08-08〜) を
// 到着便データに突き合わせる。深夜遅延便は静的推定より現地掲示が正:
// 実測35便で推定搭乗人数のMAEは97人(振替集約/分散で±200人級のズレ)、号も掲示が確定情報。

const NOTICE_CARRIER_TO_IATA = {
  'JAL': 'JL', '日本航空': 'JL',
  'ANA': 'NH', '全日空': 'NH',
  'SKY': 'BC', 'スカイマーク': 'BC',
  'ADO': 'HD', 'エアドゥ': 'HD',
  'SFJ': '7G', 'スターフライヤー': '7G',
  'ソラシド': '6J', 'SNA': '6J',
};

// 掲示の便名 ("ANA84 札幌便"/"JAL920 沖縄便"/"ソラシド26 沖縄便") → IATA便名 ("NH84")。
// 便番号が無い名前 ("全日空 深圳便") は null。
export function noticeNameToFlightNumber(name) {
  const m = String(name ?? '').match(/(JAL|日本航空|ANA|全日空|SKY|スカイマーク|ADO|エアドゥ|SFJ|スターフライヤー|ソラシド|SNA)\s*(\d{1,4})/);
  if (!m) return null;
  const iata = NOTICE_CARRIER_TO_IATA[m[1]];
  return iata ? iata + String(parseInt(m[2], 10)) : null;
}

const normalizeFlightNumber = (s) => {
  const m = String(s ?? '').replace(/\s/g, '').match(/^([A-Z0-9]{2})0*(\d+)$/);
  return m ? operatingNumber(m[1] + m[2]) : null;
};

// 深夜の現地掲示は05:00の運航日切替前まで前日扱い。
function noticeDay(notice) {
  const ts = Date.parse(notice?.updatedAt);
  return Number.isFinite(ts) ? jstDayString(new Date(ts - 5 * 3600000)) : null;
}

function sameFlight(f, number, name) {
  if (normalizeFlightNumber(f.flightNumber) !== normalizeFlightNumber(number)) return false;
  if (f.from && /札幌|千歳/.test(name) && f.from !== 'CTS') return false;
  if (f.from && /沖縄|那覇/.test(name) && f.from !== 'OKA') return false;
  return true;
}

// 履歴には人数のみを残す。到着済みの便を未着に戻さない。
export function collectNoticePassengers(data, notice, saved = {}) {
  const result = { ...saved };
  if (!noticeDay(notice) || noticeDay(notice) !== dataDayOf(data)) return result;
  for (const nf of notice.lateFlights?.flights ?? []) {
    const name = String(nf.name || '').normalize('NFKC');
    const number = noticeNameToFlightNumber(name);
    if (!number || !Number.isInteger(nf.pax) || nf.pax <= 0) continue;
    const candidates = data.flights.filter(f => sameFlight(f, number, name) && f.status !== '欠航'
      && !(f.actualTime && crossesMidnight(f, f.actualTime) && !f.overnightActual));
    if (candidates.length !== 1) continue;
    const key = candidates[0].flightNumber;
    const paxApprox = passengerNotice(nf, notice).paxApprox !== false;
    const old = result[key];
    if (old && ((!old.paxApprox && paxApprox) || (old.paxApprox === paxApprox
      && Date.parse(old.updatedAt) >= Date.parse(notice.updatedAt)))) continue;
    result[key] = { pax: nf.pax, paxApprox, updatedAt: notice.updatedAt };
    if (isLaneNo(nf.stall)) result[key].stall = nf.stall;
  }
  return result;
}

// 掲示にしかいない便を補う。掲示は短周期で更新されるため、古い未着情報は再利用しない。
export function applyLiveNotices(flights, notice, now = new Date(), day = null) {
  if (day && day !== noticeDay(notice)) return false;
  const late = notice?.lateFlights;
  const age = now.getTime() - Date.parse(notice?.updatedAt);
  if (!Array.isArray(late?.flights) || late.allClear || late.summary?.allClear
    || !Number.isFinite(age) || age < -5 * 60000 || age > 30 * 60000) return false;
  for (const raw of late.flights) {
    const nf = passengerNotice(raw, notice);
    const name = String(nf.name || '').normalize('NFKC');
    const number = noticeNameToFlightNumber(name);
    const eta = nf.eta?.text;
    const terminal = Number(nf.terminal) || (nf.stall ? (nf.stall <= 2 ? 1 : 2) : null);
    const sameNumber = number ? flights.filter(x => sameFlight(x, number, name)) : [];
    // 同じ共同運航番号でも出発地が矛盾するときは推定便を追加しない。
    if (number && !sameNumber.length && flights.some(x => normalizeFlightNumber(x.flightNumber) === normalizeFlightNumber(number))) continue;
    let f = sameNumber.find(x => !x.actualTime && x.status !== '欠航' && x.status !== '到着') || sameNumber[0];
    if (nf.arrived || f?.actualTime || f?.status === '到着') {
      if (f && !f.previousService && f.status !== '欠航') setNoticePassengers(f, nf);
      continue;
    }
    if (!f && /^[0-2]?\d:[0-5]\d$/.test(eta) && [1,2,3].includes(terminal)) {
      const carrier = Object.keys(NOTICE_CARRIER_TO_IATA).find(c => name.includes(c));
      const origin = name.match(/札幌|新千歳|千歳|那覇|沖縄|福岡|大阪|伊丹|関西|北九州|鹿児島|熊本|長崎|宮崎|函館|旭川|広島|神戸|名古屋|小松|高松|松山|大分|石垣|宮古/)?.[0];
      const route = origin === '札幌' || origin === '新千歳' ? '千歳' : origin === '沖縄' ? '那覇' : origin;
      const airline = NOTICE_CARRIER_TO_IATA[carrier];
      const key = [terminal, carrier, route, eta, nf.pax].join('/');
      if (!number) {
        if (!carrier || !route) continue;
        f = flights.find(x => x.noticeKey === key);
        const matches = flights.filter(x => x.terminal === 'T' + terminal && x.fromName === route
          && x.flightNumber?.startsWith(airline) && !x.actualTime && !['到着','欠航'].includes(x.status)
          && Math.abs(wrapHalfDay(timeToMinutes(flightTime(x)) - timeToMinutes(eta))) <= 90);
        if (!f && matches.length === 1) f = matches[0];
        if (!f && matches.length > 1) continue; // 複数の候補に同じ人数を足さない
      }
      if (!f) {
        f = { flightNumber: number || carrier, airline: carrier || number.slice(0,2),
          fromName: origin || '出発地未定', terminal: 'T' + terminal, aircraftCode: null,
          noticeOnly: true, noticeKey: key };
        flights.push(f);
      }
    }
    if (!f || f.actualTime || ['到着','欠航'].includes(f.status)) continue;
    if (number) applyNoticeOverrides([f], { flights: [nf] });
    else {
      setNoticePassengers(f, nf);
      if ([1,2,3,4].includes(nf.stall)) { f.poolLane = nf.stall; f.laneSource = 'notice'; }
    }
    f.noticePending = true;
    f.previousService = false;
    f.status = '未着（現地掲示）';
    if (/^[0-2]?\d:[0-5]\d$/.test(eta)) {
      f.estimatedTime = eta.padStart(5, '0');
      f.noticeApprox = !!nf.eta.approx;
      // 古いロビー時刻のまま需要を過去に落とさない。
      f.lobbyExitTime = null;
    }
  }
  return true;
}

// 掲示の未着便を便番号でマッチさせ、搭乗人数(f.estimatedPax)と号(f.poolLane)を上書きする。
// 上書きした便には f.paxSource='notice' / f.noticeEta を付け、元の値は f.estimatedPaxModel /
// f.poolLaneModel に退避する(表示側が「現地掲示」バッジと差分表示に使う)。到着済み掲示は無視。
// 返り値: 上書きした便数。
export function applyNoticeOverrides(flights, lateFlights) {
  if (!Array.isArray(flights) || !lateFlights || !Array.isArray(lateFlights.flights)) return 0;
  const byNumber = new Map();
  for (const nf of lateFlights.flights) {
    if (nf.arrived) continue;
    const fno = noticeNameToFlightNumber(String(nf.name || '').normalize('NFKC'));
    if (fno) byNumber.set(normalizeFlightNumber(fno), nf);
  }
  if (byNumber.size === 0) return 0;
  let count = 0;
  for (const f of flights) {
    if (f.actualTime || f.status === '到着' || f.status === '欠航') continue;
    const fno = normalizeFlightNumber(f.flightNumber);
    const nf = fno ? byNumber.get(fno) : null;
    if (!nf) continue;
    setNoticePassengers(f, nf);
    // 掲示に号があれば、推定と一致していても laneSource='notice'(=確定)を立てる。
    // 一致時に立てないと「掲示に載っている便」を後段で見分けられず、遅延便ガイドで
    // 確定情報が落ちて推定だけが残る(2026-06-26の掲示14便で再現。8便中1便しか出なかった)。
    if (Number.isInteger(nf.stall) && nf.stall >= 1 && nf.stall <= 4) {
      if (f.poolLane !== nf.stall) f.poolLaneModel = f.poolLane ?? null;
      f.poolLane = nf.stall;
      f.laneSource = 'notice';
    }
    if (nf.eta && nf.eta.text) f.noticeEta = nf.eta.text;
    count += 1;
  }
  return count;
}

// 号別カードに出す現地掲示サマリ {1..4: {pendingPax, pendingFlights, nextEta, queue}}。
// 掲示が無ければ {}。summary.byStall(未着集計) と queue(客列人数) を号別にまとめる。
export function buildLaneNoticeMap(lateFlights) {
  const out = {};
  const summary = lateFlights && lateFlights.summary;
  if (!summary) return out;
  for (const [k, v] of Object.entries(summary.byStall || {})) {
    const lane = parseInt(k, 10);
    if (!Number.isInteger(lane) || lane < 1 || lane > 4) continue;
    out[lane] = {
      pendingPax: v.pendingPax || 0,
      pendingFlights: v.pendingFlights || 0,
      nextEta: v.nextEta || null,
      queue: null,
    };
  }
  for (const [k, q] of Object.entries(summary.queue || {})) {
    const lane = parseInt(k, 10);
    if (!Number.isInteger(lane) || lane < 1 || lane > 4) continue;
    if (!out[lane]) out[lane] = { pendingPax: 0, pendingFlights: 0, nextEta: null, queue: null };
    out[lane].queue = q;
  }
  return out;
}

// =============================================================================
// 日付切り替え
//
// updatedAt は時刻表の営業日を保持する。深夜の再確認時刻は表示・鮮度判定だけに使う。
// 過去日は tools/data/arrivals-days/<date>.json に日1本で残してある。
// =============================================================================

const DOW_JA = ['日', '月', '火', '水', '木', '金', '土'];

// JST の日付文字列 'YYYY-MM-DD' を Date から作る
function jstDayString(date) {
  const t = new Date(date.getTime() + 9 * 3600 * 1000);
  return t.toISOString().slice(0, 10);
}

export function latestArrivalUpdate(data) {
  const { updatedAt, overnightUpdatedAt } = data ?? {};
  return Date.parse(overnightUpdatedAt) > Date.parse(updatedAt) ? overnightUpdatedAt : updatedAt;
}

// そのデータが何日ぶんか。updatedAt は +09:00 付きなので先頭10文字がそのまま JST の日付。
export function dataDayOf(data) {
  const u = data && data.updatedAt;
  if (!u) return null;
  const s = String(u).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// 最新ファイルの中身が、実際の今日より前の日のものか（＝今日ぶんはまだ来ていない）
export function isStaleForToday(data, now = new Date()) {
  const day = dataDayOf(data);
  if (!day) return false;
  return day !== jstDayString(now);
}

// 'YYYY-MM-DD' を n 日ずらす。月・年・うるう年をまたいでも正しい。
export function shiftDay(day, n) {
  const [y, m, d] = String(day).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

// 「◀ ▶」で動ける範囲。
// 上限は最新ファイルの日(liveDay)。過去日を見ている間も liveDay は変わらないので、
// いつでも今日へ戻れる。ここを「いま画面に出ているデータの日」で計算していたため、
// 前日に移ると今日が範囲外になり戻れなくなっていた(2026-09-09 修正)。
// 今日ぶんのスナップショットは 23:55 まで作られないので、availableDays には
// 当日が入らない。liveDay を必ず候補に混ぜる。
export function dayNavRange({ availableDays = [], liveDay = null, viewDay = null }) {
  const all = [...new Set([...(availableDays || []), liveDay].filter(Boolean))].sort();
  const oldest = all[0];
  const newest = all[all.length - 1];
  return {
    canPrev: Boolean(oldest && viewDay && viewDay > oldest),
    canNext: Boolean(newest && viewDay && viewDay < newest),
  };
}

// どの日を見せるか。
// requested が無い、または最新ファイルと同じ日なら、最新ファイルをそのまま使う(isLive)。
// 戻り値: { day, isLive, isToday }
export function resolveViewDay({ data, requested, now = new Date() }) {
  const liveDay = dataDayOf(data);
  const today = jstDayString(now);
  const day = requested || liveDay || today;
  return { day, isLive: !!liveDay && day === liveDay, isToday: day === today };
}

// 画面に出す日付ラベル。実際の今日/昨日は言葉を添える(深夜に見て混乱しないように)。
export function formatDayLabel(day, now = new Date()) {
  const [y, m, d] = String(day).split('-').map(Number);
  const dow = DOW_JA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const base = `${m}/${d}(${dow})`;
  const today = jstDayString(now);
  if (day === today) return `今日 ${base}`;
  if (day === shiftDay(today, -1)) return `昨日 ${base}`;
  return base;
}

// 見られる日の一覧(日付別スナップショットのインデックス)。無ければ空。
export async function loadArrivalDays() {
  try {
    const res = await fetch(`./data/arrivals-days/index.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return { days: [] };
    const j = await res.json();
    return { days: Array.isArray(j.days) ? j.days : [] };
  } catch {
    return { days: [] };
  }
}

// 指定した日のスナップショットを読む。
export async function loadArrivalsForDay(day) {
  const res = await fetch(`./data/arrivals-days/${day}.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeArrivals(await res.json());
}

// =============================================================================
// 日付をまたぐ深夜の便
//
// 前日分の時刻表で、日付をまたいだ遅延便は「24:33」のように
// 24時を超えた表記で入る(実データ: 9/8 NH4738 千歳 定刻22:40 → 24:33 号3)。
// 0時を過ぎるとこの便こそが乗務中に必要な情報だが、"24:33" を素直に読むと
// 1473分となり「23時間後の便」に化けて埋もれていた。
// 逆に当日朝の便(4:25 等)は、深夜0時台の乗務には要らない。
// =============================================================================

// 深夜モードとみなす時間帯(この間は「持ち越し便」を分けて見せる)
export const OVERNIGHT_FROM_HOUR = 22;   // 22時〜
export const OVERNIGHT_TO_HOUR = 5;      // 〜5時
// 持ち越しとみなす到着の上限(翌朝6時)。実データに "39:20"(翌日15:20・20時間40分遅れ)が
// あり、そこまで持ち越しに混ぜると深夜の画面が使えなくなるため区切る。
export const CARRIED_OVER_UNTIL_HOUR = 6;
// 深夜に見たとき「前の晩の便」とみなす開始時刻
export const EVENING_FROM_HOUR = 18;
// 深夜の一覧で、直前に着いた便をどこまでさかのぼるか(分)。
// 長くすると 0時台に20便近く並んで、肝心の遅延便が埋もれる。
export const JUST_LANDED_WITHIN_MIN = 60;

// "24:33" → 33(翌0:33)。"23:45" → 1425。読めなければ null。
export function minutesOfDay(hhmm) {
  if (!hhmm) return null;
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const raw = Number(m[1]) * 60 + Number(m[2]);
  return raw >= 24 * 60 ? raw - 24 * 60 : raw;
}

// 24時を超えた表記か(＝日付をまたいで着く便)
export function isPastMidnightTime(hhmm) {
  if (!hhmm) return false;
  const m = String(hhmm).match(/^(\d{1,2}):/);
  return !!m && Number(m[1]) >= 24;
}

// いまから何分後か。24時超え表記の便だけ日またぎを考える。
// 当日朝の便は「昨日の朝」なので、深夜に見ても未来には回さない。
export function minutesFromNow(hhmm, nowMin) {
  const t = minutesOfDay(hhmm);
  if (t == null) return null;
  if (isPastMidnightTime(hhmm) && nowMin >= 12 * 60) {
    // まだ日付が変わる前(23:50 等)に、翌0:33 の便を見ている
    return t + 24 * 60 - nowMin;
  }
  // 日付が変わった直後(0時台)に、前の晩の便(23:55 等)を見ている。
  // そのまま引くと 1425分後 になり、15分前に着いたばかりの便が未来へ飛んでいた。
  if (!isPastMidnightTime(hhmm) && nowMin < OVERNIGHT_TO_HOUR * 60 && t >= EVENING_FROM_HOUR * 60) {
    return t - 24 * 60 - nowMin;
  }
  return t - nowMin;
}

// 深夜に見ているとき、「前日から持ち越した便」と「当日朝の便」を分ける。
// carriedOver: 24時を超えて着く便(定刻からの遅れ delayMin 付き・時刻順)
// morning:     当日朝(5時まで)の便
export function splitOvernight(flights, now = new Date()) {
  const h = now.getHours();
  const isOvernight = h >= OVERNIGHT_FROM_HOUR || h < OVERNIGHT_TO_HOUR;
  if (!isOvernight || !Array.isArray(flights)) {
    return { isOvernight: false, carriedOver: [], morning: [] };
  }
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const carriedOver = [];
  const morning = [];
  for (const f of flights) {
    if (f.status === '欠航') continue;
    const t = flightTime(f);
    if (f.previousService && crossesMidnight(f, t)) continue;
    const diff = flightOffset(f, nowMin, t);
    if (diff === null) continue;
    const crossed = crossesMidnight(f, t);
    const recent = diff <= 0 && diff >= -JUST_LANDED_WITHIN_MIN;
    if (f.noticePending || recent || (crossed && minutesOfDay(t) < CARRIED_OVER_UNTIL_HOUR * 60
      && !f.actualTime && f.status !== '到着')) {
      carriedOver.push({ ...f, delayMin: delayMinutesOf(f), diff });
    } else if (!crossed && !f.previousService && minutesOfDay(t) < OVERNIGHT_TO_HOUR * 60) {
      morning.push(f);
    }
  }
  const byWhen = (a, b) => a.diff - b.diff;
  const byTime = (a, b) => (minutesOfDay(flightTime(a)) ?? 0) - (minutesOfDay(flightTime(b)) ?? 0);
  carriedOver.sort(byWhen);
  morning.sort(byTime);
  return { isOvernight: true, carriedOver, morning };
}

// 羽田公式国内到着一覧。ANA共同運航のHD・6J・7Gは追加しない。
// https://help.skymark.co.jp/fa/answers/web/knowledge1473.html 両機種177席
export function skySchedule(raw) {
  const stamp = raw.date.date.replaceAll('/', '-').replace(' ', 'T') + '+09:00';
  const origins = {'神戸':'UKB','福岡':'FUK','鹿児島':'KOJ','沖縄（那覇）':'OKA','札幌（新千歳）':'CTS','宮古（下地島）':'SHI'};
  const flights = [];
  const clock = /^(?:[01]\d|2[0-9]):[0-5]\d$/;
  for (const x of raw.flightlists) {
    const op = x.airlines?.[0];
    const from = origins[x.area_name];
    if (x.direction !== 'arrival' || x.flightType !== 'domestic' || op?.airline !== 'SKY'
        || !/^BC\d+$/.test(op.flightNumber) || !from || !clock.test(x.on_time)
        || x.date.key !== stamp.slice(0,10).replaceAll('-', '') || x.terminal?.terminal !== 'T1') continue;
    const time = clock.test(x.change_time) ? x.change_time : null;
    const status = x.status.category === 'canceled' ? '欠航' : x.status.category === 'arrived' ? '到着' : '不明';
    flights.push({flightNumber:op.flightNumber, from, fromName:x.area_name, scheduledTime:x.on_time,
      estimatedTime:time, actualTime:status === '到着' ? time : null, status});
  }
  return {updatedAt:stamp, flights};
}

export function mergeSky(data, extra, now = new Date()) {
  const age = now - Date.parse(extra?.updatedAt);
  if (!(age >= 0 && age <= 90*60000) || dataDayOf(extra) !== dataDayOf(data)
      || !Array.isArray(extra?.flights) || !Array.isArray(data?.flights)) return;
  const key = n => n?.replace(/^(?:SKY|BC)0*(\d+)$/, 'BC$1');
  const seen = new Set(data.flights.map(f => key(f.flightNumber)));
  for (const f of extra.flights) {
    const id = key(f.flightNumber);
    if (!/^BC\d+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    data.flights.push({...f, airline:'SKY', terminal:'T1', isInternational:false,
      seatCount:177, estimatedPax:null, estimatedTaxiPax:null, source:'羽田空港', sourceUpdatedAt:extra.updatedAt});
  }
}
