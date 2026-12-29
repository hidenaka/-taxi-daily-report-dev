import { airlineToColorKey } from './airline-color.js';
import { minutesFromNow, flightTime, latestArrivalUpdate } from './arrivals-data.js';

function clock(time, padded = false) {
  const match = String(time ?? '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return padded ? '--:--' : '';
  return String(Number(match[1]) % 24).padStart(padded ? 2 : 1, '0') + ':' + match[2];
}

const VALID_TERMINALS = new Set(['T1', 'T2', 'T3']);

// 乗り場(号)別 到着見込みカード。summary = summarizeByNoriba() の戻り値。
export function renderNoribaCards(container, summary) {
  if (!container) return;
  const { lanes, undetermined, windowMin } = summary;
  const isLate = summary.isLateNight;
  const cards = lanes.map((l) => {
    // 通常は直近便、21時以降は最終便を出す
    let lastLine;
    if (isLate) {
      lastLine = l.lastFlight
        ? `<div class="nc-last">🏁 最終 ${l.lastFlight.time} ${l.lastFlight.fromName ?? ''}${l.lastFlight.seatCount ? ` 定員${l.lastFlight.seatCount}` : ''}</div>`
        : `<div class="nc-last nc-none">本日の到着終了</div>`;
    } else {
      const next = l.flights[0];
      lastLine = next
        ? `<div class="nc-next">直近 ${next.time} ${next.fromName ?? ''}</div>`
        : `<div class="nc-next nc-none">予定なし</div>`;
    }
    const seatUnk = l.seatUnknown > 0 ? ` ・定員不明${l.seatUnknown}便` : '';
    return `
    <div class="noriba-card nlane-${l.lane}">
      <div class="nc-head"><span class="nc-num">${l.lane}号</span><span class="nc-label">${l.label}</span></div>
      <div class="nc-pax">${l.seatSum}<span class="nc-unit">人(定員)</span></div>
      <div class="nc-sub">${l.count}便${seatUnk}</div>
      ${lastLine}
    </div>`;
  }).join('');
  const foot = undetermined > 0
    ? `<div class="nc-foot">＋ 乗り場未定 ${undetermined}便（到着が近づくと判明）</div>`
    : '';
  const wins = [30, 60, 120].map((w) =>
    `<button type="button" class="ncw-btn${w === windowMin ? ' is-active' : ''}" data-win="${w}">今後${w}分</button>`
  ).join('');
  container.innerHTML = `
    <div class="noriba-head">
      <h2>🚕 乗り場別 到着見込み${isLate ? '（最終便）' : ''}</h2>
      <div class="nc-window" role="group" aria-label="対象時間">${wins}</div>
    </div>
    <div class="noriba-cards">${cards}</div>
    ${foot}
    <div class="nc-note">定員＝便の最大座席数。欠航は除いています。</div>`;
}

const TIER_INFO = {
  high: { label: '多い', emoji: '🟥' },
  mid:  { label: '普通', emoji: '🟧' },
  low:  { label: '少ない', emoji: '🟦' }
};

export function renderHeatmap(container, bins) {
  container.innerHTML = '';
  if (bins.length === 0) {
    container.innerHTML = '<div class="empty">表示可能な時間帯がありません</div>';
    return;
  }
  const maxVal = Math.max(1, ...bins.map(b => b.totalPax));
  for (const b of bins) {
    const row = document.createElement('div');
    row.className = `heatmap-row tier-${b.densityTier}`;
    const totalWidthPct = (b.totalPax / maxVal) * 100;
    const intlWidthPct = (b.totalPax > 0) ? (b.internationalPax / b.totalPax) * 100 : 0;
    const unknownNote = b.unknownCount > 0 ? ` <span class="unknown-note">機材不明${b.unknownCount}</span>` : '';
    const delayBadge = b.delayedCount > 0 ? ` <span class="delay-badge">⚠${b.delayedCount}遅延</span>` : '';
    const intlBadge = b.internationalPax > 0
      ? ` <span class="intl-badge">国際${b.internationalPax}</span>`
      : '';
    const tier = TIER_INFO[b.densityTier];
    const tierBadge = b.totalPax > 0
      ? ` <span class="tier-badge">${tier.emoji}${tier.label}</span>`
      : '';
    const valueLabel = `${b.totalPax}人(定員) (${b.flightCount}便)`;
    row.innerHTML = `
      <span class="heatmap-time">${b.bin}</span>
      <span class="heatmap-bar-wrap">
        <span class="heatmap-bar" style="width:${totalWidthPct}%">
          <span class="heatmap-bar-intl" style="width:${intlWidthPct}%"></span>
        </span>
      </span>
      <span class="heatmap-label">${valueLabel}${unknownNote}${delayBadge}${intlBadge}${tierBadge}</span>
    `;
    container.appendChild(row);
  }
}

export function renderLegend(container) {
  if (!container || container.dataset.rendered === '1') return;
  container.innerHTML = `
    <span class="legend-item legend-low"><span class="legend-swatch"></span>少ない</span>
    <span class="legend-item legend-mid"><span class="legend-swatch"></span>普通</span>
    <span class="legend-item legend-high"><span class="legend-swatch"></span>多い</span>
    <span class="legend-item legend-intl"><span class="legend-swatch"></span>国際線</span>
  `;
  container.dataset.rendered = '1';
}

export function renderSummary(container, summary) {
  if (!container) return;
  if (summary.totalFlights === 0) {
    container.innerHTML = '';
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const delayPart = summary.delayedCount > 0
    ? `<span class="summary-delay">⚠ ${summary.delayedCount}便遅延</span>`
    : `<span class="summary-ok">全便定刻</span>`;
  const intlPart = summary.internationalPax > 0
    ? `<span class="summary-intl">うち国際 ${summary.internationalPax.toLocaleString()}人 (${summary.internationalCount}便)</span>`
    : '';
  const reachNonePart = summary.reachNoneCount > 0
    ? `<span class="summary-item summary-reach-none">🔴 ${summary.reachNoneCount}便（公共交通不可）</span>`
    : '';
  const cancelledPart = summary.cancelledCount > 0
    ? `<span class="summary-item summary-cancelled">🚫 欠航 ${summary.cancelledCount}便（降客数から除外済み）</span>`
    : '';
  container.innerHTML = `
    ${cancelledPart}
    <span class="summary-item">${summary.windowLabel} <strong>${summary.totalPax.toLocaleString()}人</strong>(定員)</span>
    <span class="summary-item">1時間あたり <strong>${summary.hourlyAvg.toLocaleString()}人</strong>(定員)</span>
    <span class="summary-item">${summary.totalFlights}便</span>
    ${reachNonePart}
    ${intlPart}
    ${delayPart}
  `;
}

// 「到着の谷間/手薄」バナー。detectArrivalGap の戻り値(または null)を受け取る。
export function renderArrivalGap(container, gap) {
  if (!container) return;
  if (!gap) { container.innerHTML = ''; container.hidden = true; container.className = 'arrival-gap'; return; }
  const fmt = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  container.hidden = false;
  if (gap.kind === 'gap') {
    container.className = 'arrival-gap is-gap';
    container.innerHTML = `⏳ <b>到着の谷間 ${fmt(gap.startMin)}〜${fmt(gap.endMin)}</b>　この間はロビーに出る客がぐっと減ります`;
  } else {
    container.className = 'arrival-gap is-lull';
    container.innerHTML = `△ <b>${fmt(gap.startMin)}頃は到着が手薄</b>　ロビーに出る客が少なめ`;
  }
}

// 遅延便を「並ぶ号」ごとにまとめて出す。時刻順に並べただけの一覧では
// 「どこに並べばいいか」が読み取れないため、号を見出しにする(2026-08-15 本人要望)。
// 号の根拠(現地掲示/実績/推定)は便ごとに明記する — 推定は外れることがあり、
// 何を信じて並ぶかは乗務員が決める材料として出す。
const BASIS_LABEL = { notice: '現地掲示', actual: '実績', estimate: '推定' };

export function renderDelayLaneGuide(container, guide) {
  if (!container) return;
  if (!guide || (guide.total === 0 && !guide.laterCount)) {
    container.innerHTML = '';
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const paxText = (t) => typeof t.estimatedPax !== 'number' ? '人数不明'
    : t.paxSource === 'notice' ? `掲示 ${t.paxApprox ? '約' : ''}${t.estimatedPax}人`
    : `推定 ${t.estimatedPax}人`;
  // 到着便APIは深夜を "24:07"、現地掲示は "0:01" と書く。1つの一覧に混ざると読めないので
  // ここでは時計どおりの表記(0:07)に揃える。
  const timeText = (t) => clock(t.displayTime ?? t.estimatedTime);
  // 掲示に出ている便は遅れ幅が小さいこともある(0分を「0分遅れ」と書かない)
  const delayText = (t) => (t.delayMin > 0) ? ` ・ ${t.delayMin}分遅れ` : '';
  // 過去の傾向は「◯回中◯回」で出す。全部同じなら「過去◯回とも」。
  const trendCount = (tr) => {
    if (!tr || !tr.n) return '';
    const hit = (typeof tr.share === 'number') ? Math.round(tr.share * tr.n) : tr.n;
    return (hit >= tr.n) ? `過去${tr.n}回とも` : `過去${tr.n}回中${hit}回`;
  };
  // 「通常時 / 遅れた日の傾向 / 今夜の確定」を並べて出す。どれか1つだけ見せると
  // 「ふだんと違うのか」「今夜はどうなのか」が読めなくなる(2026-08-15 本人要望)。
  const basisLine = (t) => {
    const parts = [];
    if (t.normalLane != null) parts.push(`<span class="k">通常</span>${t.normalLane}号`);
    if (t.trend) {
      const diff = (t.normalLane != null && t.trend.lane !== t.normalLane) ? ' is-diff' : '';
      parts.push(`<span class="k">遅れた日</span><span class="v${diff}">${t.trend.lane}号</span><span class="n">(${trendCount(t.trend)})</span>`);
    } else if (t.normalLane != null) {
      parts.push(`<span class="k">遅れた日</span><span class="n">実績なし</span>`);
    }
    if (t.confirmedLane != null) {
      const diff = (t.normalLane != null && t.confirmedLane !== t.normalLane) ? ' is-diff' : '';
      parts.push(`<span class="k">今夜</span><span class="v${diff}">${t.confirmedLane}号に確定</span>`);
    }
    return parts.length ? `<div class="dg-fl3">${parts.join('<span class="sep">／</span>')}</div>` : '';
  };
  const flightRow = (t) => {
    const basis = BASIS_LABEL[t.basis] || '';
    const basisTitle = t.basis === 'actual' && t.basisN ? ` title="${trendCount(t.trend)}${t.lane}号"` : '';
    return `<div class="dg-fl">
      <div class="dg-fl1">
        <span class="t">${_esc(timeText(t))}</span>
        <span class="f">${_esc(t.flightNumber)}</span>
        <span class="o">${_esc(t.fromName)}</span>
        <span class="b b-${t.basis}"${basisTitle}>${basis}</span>
      </div>
      <div class="dg-fl2">定刻${_esc(clock(t.scheduledTime))}${delayText(t)} ・ ${paxText(t)}</div>
      ${basisLine(t)}
    </div>`;
  };
  const laneBlocks = guide.lanes.map((L) => {
    // 待機車両は 2026-10-14 本人指示で外した(待機所の車の数は今の数え方では不十分)。
    const occText = '';
    return `<div class="dg-lane dl-${L.lane}">
      <div class="dg-top">
        <span class="dg-no lane-${L.lane}">${L.lane}号</span>
        <span class="dg-term">${_esc(L.terminal)}</span>
        <span class="dg-sum">${L.count}便・約${L.pax}人</span>
        ${occText}
      </div>
      ${L.flights.map(flightRow).join('')}
    </div>`;
  }).join('');
  const unresolved = guide.unresolved.length
    ? `<div class="dg-unknown">乗り場が分からない便: ${guide.unresolved
        .map((t) => `${_esc(timeText(t))} ${_esc(t.flightNumber)}(${_esc(t.terminal || '?')})`).join(' / ')}</div>`
    : '';
  // 3時間より先の遅延便は載せないが、件数は必ず出す(黙って落とすと「これで全部」に見える)
  const later = guide.laterCount
    ? `<div class="dg-unknown">3時間より先の遅延便: あと${guide.laterCount}便</div>` : '';
  container.innerHTML = `
    <div class="dg-hd">⏰ 遅延便到着予定 (${guide.total}件)</div>
    ${laneBlocks}
    ${unresolved}
    ${later}
    <div class="dg-legend">通常＝到着口からの目安 ／ 遅れた日＝過去に遅れたとき、同じ便・同じ時間帯で実際に着いた号 ／ 今夜＝タクシーセンターの掲示で確定<br>右のしるしは、その便の号を何で決めたか（<b>現地掲示</b>＞<b>実績</b>＞<b>推定</b> の順に確かです）</div>
  `;
}

export function renderWeatherBanner(container, weather) {
  if (!container) return;
  if (!weather) {
    container.innerHTML = '';
    container.hidden = true;
    container.classList.remove('is-active', 'is-recovery');
    return;
  }
  if (weather.lightningActive) {
    container.hidden = false;
    container.classList.add('is-active');
    container.classList.remove('is-recovery');
    container.innerHTML = `
      <span class="weather-icon">🌩</span>
      <span class="weather-msg"><strong>雷活動中</strong> — 羽田着陸見合わせの可能性。便遅延・滞留に注意</span>
    `;
    return;
  }
  if (weather.lightningRecoveryStartHHMM) {
    container.hidden = false;
    container.classList.add('is-recovery');
    container.classList.remove('is-active');
    container.innerHTML = `
      <span class="weather-icon">⚡</span>
      <span class="weather-msg"><strong>雷解除 ${weather.lightningRecoveryStartHHMM}</strong> — 滞留便ラッシュ需要中（60分窓）</span>
    `;
    return;
  }
  // 雨・雪・霧などの悪天候は、出庫観測 (夜の行灯/路面反射) にノイズが乗りやすい。
  // 天気と観測注記を表示して「数値は参考」と分かるようにする。
  const wx = weatherCodeToLabel(weather.weatherCode);
  const isBadWeather = wx && wx.advisory;
  if (isBadWeather) {
    container.hidden = false;
    container.classList.remove('is-active', 'is-recovery');
    container.classList.add('is-weather');
    const precip = (typeof weather.precipitation === 'number' && weather.precipitation > 0)
      ? ` ${weather.precipitation}mm/h` : '';
    const temp = (typeof weather.temperature === 'number')
      ? ` ・ ${weather.temperature}℃` : '';
    container.innerHTML = `
      <span class="weather-icon">${wx.icon}</span>
      <span class="weather-msg"><strong>${wx.label}${precip}</strong>${temp} — ${wx.advisory}</span>
    `;
    return;
  }
  container.innerHTML = '';
  container.hidden = true;
  container.classList.remove('is-active', 'is-recovery', 'is-weather');
}

// WMO weather code を アイコン・ラベル・観測注記 (advisory) に変換する純関数。
// advisory が非 null の天気は「出庫観測に影響しうる悪天候」としてバナー表示する。
export function weatherCodeToLabel(code) {
  if (code == null || typeof code !== 'number') return null;
  if (code >= 95) return { icon: '⛈', label: '雷雨', advisory: '着陸見合わせ・滞留の可能性。観測値も反射ノイズで揺れやすい' };
  if (code >= 80 && code <= 82) return { icon: '🌦', label: 'にわか雨', advisory: '路面反射で夜間の観測値がやや多めに出ることがある' };
  if (code >= 71 && code <= 77) return { icon: '❄', label: '雪', advisory: '視界低下で観測精度が落ちる可能性' };
  if (code >= 61 && code <= 67) return { icon: '☔', label: '雨', advisory: '路面反射で夜間の観測値がやや多めに出ることがある' };
  if (code >= 51 && code <= 57) return { icon: '🌧', label: '霧雨', advisory: '弱い反射ノイズの可能性' };
  if (code === 45 || code === 48) return { icon: '🌫', label: '霧', advisory: '視界低下で観測精度が落ちる可能性' };
  // 快晴〜曇りは advisory なし (バナー非表示)
  return { icon: '☁', label: '曇り', advisory: null };
}

export function renderStaleBanner(container, classification) {
  if (!container) return;
  // suppressed (JST 5時前 or updatedAt 欠損) は fresh と同じく非表示
  if (!classification || classification.level === 'fresh' || classification.level === 'suppressed') {
    container.innerHTML = '';
    container.hidden = true;
    container.classList.remove('is-warn', 'is-critical');
    return;
  }
  const { level, ageMinutes } = classification;
  container.hidden = false;
  if (level === 'warn') {
    container.classList.add('is-warn');
    container.classList.remove('is-critical');
    container.innerHTML = `
      <span class="stale-icon">⚠</span>
      <span class="stale-msg">データが <strong>${ageMinutes}分前</strong>。更新が遅延している可能性があります。</span>
    `;
    return;
  }
  // critical
  container.classList.add('is-critical');
  container.classList.remove('is-warn');
  container.innerHTML = `
    <span class="stale-icon">⚠</span>
    <span class="stale-msg">データが <strong>${ageMinutes}分前</strong>。更新が止まっている可能性があります。参考程度にご確認ください。</span>
  `;
}

// 1便分の flight-row 要素を生成して container に append する純関数。
export function renderPassengerLine(f) {
  if (f.status === '欠航') return '搭乗見込みなし';
  if (!Number.isFinite(f.estimatedPax)) return '<span class="pax-est">搭乗人数 推定不可</span>';
  const seats = f.paxSeatRange ? '／' + f.paxSeatRange.map(Number).join('〜') + '席'
    : f.seatCount > 0 ? `／${f.seatCount}席` : '';
  const pct = Number.isFinite(f.loadFactor) ? (100 * f.loadFactor).toFixed(1) + '%' : '';
  if (f.paxSource === 'notice') {
    const ratio = pct ? ` ・ 参考 ${pct}` : '';
    return `<span class="pax-est pax-notice">現地掲示 ${f.paxApprox ? '約' : ''}${f.estimatedPax}人</span><span class="pax-max">${seats}${ratio}</span>`;
  }
  const basis = f.paxSource === 'booking' ? `${_esc(f.bookingScope)} ${pct}をもとに推定`
    : pct ? `${f.loadFactorSource === 'route' ? '路線別' : '標準'}推定率 ${pct}` : '';
  return `<span class="pax-est">推定搭乗 ${f.estimatedPax}人</span><span class="pax-max">${seats}${basis ? '<br>' + basis : ''}</span>`;
}

function appendFlightRow(container, f) {
  const isDelayed = f.status === '遅延';
  const isCancelled = f.status === '欠航';
  const isUnknown = f.aircraftCode === null;
  const colorKey = airlineToColorKey(f.airline);
  const row = document.createElement('div');
  row.className = 'flight-row airline-' + colorKey
    + (isDelayed ? ' is-delayed' : '')
    + (isCancelled ? ' is-cancelled' : '')
    + (isUnknown ? ' is-unknown' : '');
  const time = clock(flightTime(f), true) + (f.noticeApprox ? '頃' : '');
  const aircraft = f.aircraftCode ?? '機材不明';
  const paxLine = renderPassengerLine(f);
  const statusIcon = isDelayed ? ' ⚠' : '';
  const reachIcon = f.reachTier === 'high' ? '🟢'
                  : f.reachTier === 'mid'  ? '🟡'
                  : f.reachTier === 'low'  ? '🟡'
                  : f.reachTier === 'none' ? '🔴'
                  : '';
  const delayBoostBadge = (f.taxiDelayBoost && f.taxiDelayBoost > 1.0)
    ? ` <span class="delay-boost">遅延+深夜</span>` : '';
  const lightningBadge = (f.taxiLightningBoost && f.taxiLightningBoost > 1.0)
    ? ` <span class="lightning-boost">⚡ラッシュ</span>` : '';
  const terminalTag = (f.terminal && VALID_TERMINALS.has(f.terminal))
    ? `<span class="terminal-tag ${f.terminal.toLowerCase()}">${f.terminal}</span>` : '';
  const laneTag = (Number.isInteger(f.poolLane) && f.poolLane >= 1 && f.poolLane <= 4)
    ? `<span class="lane-tag lane-${f.poolLane}">${f.poolLane}号</span>` : '';
  // 過去の現地掲示から学習した実績。推定と食い違うときだけ出す(判断材料になるのはそこだけ)。
  const la = f.laneActual;
  const laneActualTag = (f.laneActualDiffers && la)
    ? `<span class="lane-actual lane-${la.stall}" title="過去の現地掲示の実績(${la.n}回中)">実績${la.stall}号</span>`
    : '';
  row.innerHTML = `
    <div class="flight-line1">
      <span class="time">${time}</span>
      <span class="flight-no">${f.flightNumber}</span>
      <span class="from">${f.fromName}</span>
      <span class="reach">${reachIcon}</span>
      ${terminalTag}${laneTag}${laneActualTag}
    </div>
    <div class="flight-line2">${paxLine}</div>
    <div class="flight-line3">機材 ${aircraft} ・ ${isCancelled
      ? `<span class="status status-cancelled">🚫 欠航</span>`
      : `<span class="status">${f.status}${statusIcon}${delayBoostBadge}${lightningBadge}</span>`}</div>
  `;
  container.appendChild(row);
}

// 便リストを時刻順に並列で描画する。
// flights は呼び出し側で sortFlightsByTime() 等によりソート済み前提。
export function renderFlightList(container, flights) {
  if (!container) return;
  container.innerHTML = '';
  if (!flights || flights.length === 0) {
    container.innerHTML = '<div class="empty">表示可能な便がありません</div>';
    return;
  }
  for (const f of flights) appendFlightRow(container, f);
}

export function arrivalClock(iso) {
  const time = new Date(iso);
  if (!iso || !Number.isFinite(time.getTime())) return '--:--';
  return time.toLocaleTimeString('ja-JP', { timeZone:'Asia/Tokyo', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
}

export function renderUpdatedAt(container, data, now = Date.now(), archived = false) {
  const latest = latestArrivalUpdate(data);
  const age = Math.max(0, Math.floor((now - Date.parse(latest)) / 60000));
  const stale = !archived && (!Number.isFinite(age) || age > 10);
  const totalUnknownAircraft = data.stats?.unknownAircraft ?? 0;
  const label = latest && latest === data.overnightUpdatedAt ? '（深夜便）' : '';
  const elapsed = !archived && Number.isFinite(age) ? `（${age}分前）` : '';
  container.innerHTML = `
    <span class="updated">${archived ? '履歴の最終更新' : '最終更新'}${label} ${arrivalClock(latest)}${elapsed}${stale ? ' ⚠ データが古い' : ''}</span>
    <span class="unknown-stat">${totalUnknownAircraft > 0 ? `機材不明: ${totalUnknownAircraft}便` : ''}</span>
    <span class="source">データ出典　ODPT / 羽田空港 / 国交省統計</span>
    <span class="source">現地掲示がない便の人数は、各社の予約状況や路線別の利用実績から推定しています。</span>
  `;
  container.classList.toggle('is-stale', stale);
}

// タクシーセンターの現地案内(末尾規制 + 遅延便案内)を描画。
// notice が無い/案内が無ければ非表示(普段は邪魔しない)。
export function renderPoolNotice(el, notice) {
  if (!el) return;
  if (!notice || (!notice.tailRegulation && !notice.hasFlightNotice)) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const parts = [];
  if (notice.tailRegulation) {
    parts.push(`<div class="pn-tail">🚧 末尾規制：<b>${esc(notice.tailRegulation)}</b>（この末尾のみ入構可）</div>`);
  }
  if (notice.hasFlightNotice && notice.flightNoticeText) {
    // 構造化サマリ(lateFlights): 号別の未着人数・次便・客列をチップで先頭に出す
    const stamp = Date.parse(notice.updatedAt);
    const stale = Number.isFinite(stamp) && Date.now() - stamp > 30 * 60000;
    const asOf = Number.isFinite(stamp) ? '　' + new Date(stamp).toLocaleTimeString('ja-JP', {hour:'2-digit', minute:'2-digit'}) + (stale ? '（更新待ち・予測対象外）' : ' 時点') : '';
    const sum = !stale && notice.lateFlights?.summary;
    let chips = '';
    if (sum) {
      const items = [];
      for (const lane of [1, 2, 3, 4]) {
        const s = (sum.byStall || {})[lane];
        const q = (sum.queue || {})[lane];
        const bits = [];
        if (s && s.pendingFlights > 0) bits.push(`未着${s.pendingFlights}便${s.pendingPax > 0 ? `・約${s.pendingPax}人` : ''}${s.nextEta ? `・次${esc(s.nextEta)}` : ''}`);
        if (q != null) bits.push(`客列約${q}人`);
        if (bits.length) items.push(`<span class="pn-chip pn-lane-${lane}">${lane}号 ${bits.join(' / ')}</span>`);
      }
      if (items.length) chips = `<div class="pn-chips">${items.join('')}</div>`;
    }
    parts.push(`<div class="pn-flight"><div class="pn-h">🚖 タクシーセンター現地案内${asOf}</div>${chips}<pre class="pn-text">${esc(notice.flightNoticeText)}</pre></div>`);
  }
  el.innerHTML = parts.join('');
  el.hidden = false;
}

// ── 乗り場アクティビティ（号別の今） ──────────────────────────────
// 動きの推移カーブを SVG文字列で返す(viewBoxで幅100%スケール)。
export function renderMovementCurveSvg(curve) {
  if (!curve || !Array.isArray(curve.normal) || curve.normal.length < 2) return '';
  const W = 304, H = 56, N = curve.normal.length;
  const all = curve.normal.concat(curve.today.filter((v) => v != null), curve.forecast.filter((v) => v != null));
  const mx = Math.max(1, ...all);
  const X = (i) => (i / (N - 1) * W).toFixed(1);
  const Y = (v) => (H - (v / mx) * (H - 8) - 4).toFixed(1);
  const poly = (arr, color, dash) => {
    const pts = arr.map((v, i) => (v == null ? null : `${X(i)},${Y(v)}`)).filter(Boolean).join(' ');
    if (!pts) return '';
    return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${dash ? 1.3 : 2}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  };
  const nx = X(curve.nowIndex);
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:56px;display:block">`
    + poly(curve.normal, '#6f736f', '4 3')
    + poly(curve.today, '#9fc0cf', null)
    + poly(curve.forecast, '#9fc0cf', '3 3')
    + `<line x1="${nx}" y1="2" x2="${nx}" y2="${H - 2}" stroke="#cfccc4" stroke-width="1" stroke-dasharray="2 2"/></svg>`;
}

const _NORIBA_TERM_CLASS = { T1: 'nt-t1', T2: 'nt-t2' };
function _ratioBadge(dir) {
  if (!dir) return '';
  const txt = dir === 'up' ? '通常より多い' : (dir === 'down' ? '通常より静か' : '通常並み');
  const arrow = dir === 'up' ? '↑' : (dir === 'down' ? '↓' : '≈');
  return `<span class="nrbadge nr-${dir}">${txt}${arrow}</span>`;
}
function _untilText(activeUntil) {
  if (activeUntil == null) return '';
  if (activeUntil === 'soon') return '⏱ まもなく落ち着く';
  if (activeUntil === 'long') return '⏱ 当面 活発';
  return `⏱ 活発 〜${activeUntil}`;
}
function _esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

// 号別メーターカードを描画。container は #noriba-cards-section を流用。
// 号別「乗り場の状況」を中立に提示(評価しない)。container は #noriba-cards-section を流用。
export function renderNoribaActivity(container, activity, opts = {}) {
  if (!container) return;
  if (!Array.isArray(activity) || activity.length === 0) { container.innerHTML = ''; return; }
  const dots = (n) => { let h = ''; for (let i = 0; i < 5; i++) h += `<i class="${i < n ? 'on' : ''}"></i>`; return h; };
  const segs = (n, hot) => { let h = ''; for (let i = 0; i < 5; i++) h += `<i class="${i < n ? (hot ? 'hi' : 'on') : ''}"></i>`; return h; };
  const fwdText = (au) => {
    if (au == null) return '';
    if (au === 'soon') return 'まもなく落ち着き';
    if (au === 'long') return 'しばらく続く見込み';
    return `〜${au} ごろまで`;
  };
  const cards = activity.map((a) => {
    const tcls = a.terminal === 'T1' ? 't1' : 't2';
    const mv = a.movement || {};
    const fill = (typeof mv.fillPct === 'number') ? mv.fillPct : 0;
    const lvl = mv.level || '—';
    const flowRow = (mv.level != null)
      ? `<span class="ns-lab">流れ</span><div class="ns-trk"><div class="fill" style="width:${fill}%"></div>${mv.normalMarkerPct != null ? `<div class="norm" style="left:${mv.normalMarkerPct}%"></div><div class="normlab" style="left:${mv.normalMarkerPct}%">通常</div>` : ''}</div><span class="ns-val">${_esc(lvl)}</span>`
      : '';
    // 待機車両の行は 2026-10-14 本人指示で外した(待機所の車の数は今の数え方では不十分)。
    const occRow = '';
    const fwd = (mv.level != null && a.movement.curve)
      ? `<div class="ns-fwd">この先 <span class="ns-spark" data-spark="${(mv.sparkFuture || []).join(',')}" data-color="#8a8f88"></span> ${_esc(fwdText(mv.activeUntil))}<span class="ns-more">詳細 ›</span></div>`
      : `<div class="ns-fwd"><span class="ns-more" style="margin-left:auto">詳細 ›</span></div>`;
    const flList = (a.detailFlights || []).slice(0, 6).map((f) => {
      const seat = (typeof f.seatCount === 'number') ? `定員${f.seatCount}` : '';
      return `<div class="ns-fl"><span class="o">${_esc(f.time)} ${_esc(f.fromName)}</span><span class="m">${seat}</span></div>`;
    }).join('') || `<div class="ns-fl"><span class="m">60分内の到着便はありません</span></div>`;
    const last = a.demand && a.demand.lastFlight ? `<div class="ns-fl" style="border:0"><span class="o">最終便</span><span class="m">${_esc(a.demand.lastFlight.time)} ${_esc(a.demand.lastFlight.fromName)}</span></div>` : '';
    const curveSvg = renderMovementCurveSvg(a.movement && a.movement.curve);
    const c = a.movement && a.movement.curve;
    const curveBlock = (curveSvg && c) ? `<div class="ns-curve">
          <div class="ns-clegend"><span><i class="lg-today"></i>今日</span><span><i class="lg-fc"></i>予測</span><span><i class="lg-norm"></i>通常</span></div>
          ${curveSvg}
          <div class="ns-axis"><span style="left:0;transform:none">${_esc(c.start)}</span><span class="now" style="left:${(c.nowIndex / (c.normal.length - 1) * 100).toFixed(1)}%">今 ${_esc(c.now)}</span><span style="left:100%;transform:translateX(-100%)">${_esc(c.end)}</span></div>
          <div class="ns-chint">流れ＝列の進み具合。実線(今日)が薄い線(通常)より上＝通常より流れている。右へ行くほど先の時間。</div>
        </div>` : '';
    const nextF = a.demand && a.demand.nextFlight ? `次 ${_esc(a.demand.nextFlight.time)} ${_esc(a.demand.nextFlight.fromName)}` : '';
    // 現地掲示(タクシーセンター)の深夜遅延便情報。号別の未着便・人数・客列を1行で。
    const nt = a.notice;
    const noticeRow = (nt && (nt.pendingFlights > 0 || nt.queue != null))
      ? `<div class="ns-notice">🌙 現地掲示${nt.pendingFlights > 0 ? ` 未着${nt.pendingFlights}便${nt.pendingPax > 0 ? `・約${nt.pendingPax}人` : ''}${nt.nextEta ? `・次${_esc(nt.nextEta)}` : ''}` : ''}${nt.queue != null ? `・客列約${nt.queue}人` : ''}</div>`
      : '';
    return `<div class="ns-card ${tcls}" data-noriba="${a.lane}">
      <div class="ns-top"><span class="no">${a.lane}</span><span class="term">${_esc(a.terminal)}</span><span class="last">${nextF}</span></div>
      <div class="ns-met">
        <span class="ns-lab">到着便</span><div class="ns-planes">${dots(a.demand.planeIcons)}</div><span class="ns-val">60分内 ${a.demand.flights60}便</span>
        ${occRow}
      </div>
      ${noticeRow}
      ${fwd}
      <div class="ns-detail" hidden>
        ${flowRow ? `<h5>列の流れ（参考）</h5><div class="ns-met ns-met-detail">${flowRow}</div><div class="ns-chint">列移動は15分に0回のことが多く(実測85%)、短時間では差が出にくい指標です。下のグラフの形で傾向を見てください。</div>` : ''}
        <h5>到着便（60分内）</h5>${flList}
        ${curveBlock}
        ${last}
      </div>
    </div>`;
  }).join('');
  const head = `<div class="ns-hd"><span class="ttl">乗り場の状況</span></div><div class="ns-asof"><b>${_esc(opts.updatedLabel || '')}</b> 時点</div>`;
  container.innerHTML = `<div class="ns-wrap">${head}${cards}</div>`;
  container.querySelectorAll('[data-spark]').forEach((el) => {
    const v = el.getAttribute('data-spark').split(',').map(Number).filter((x) => !Number.isNaN(x));
    if (v.length < 2) return;
    const w = 46, h = 12, mx = Math.max(...v, 1);
    const pts = v.map((a, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - a / mx * (h - 2) - 1).toFixed(1)}`).join(' ');
    el.innerHTML = `<svg width="${w}" height="${h}" style="vertical-align:middle"><polyline points="${pts}" fill="none" stroke="${el.getAttribute('data-color')}" stroke-width="1.3"/></svg>`;
  });
  container.querySelectorAll('.ns-card').forEach((card) => {
    card.addEventListener('click', () => {
      const d = card.querySelector('.ns-detail');
      if (d) { d.hidden = !d.hidden; card.classList.toggle('open', !d.hidden); }
    });
  });
}

// 深夜の「前日から持ち越した便」。0時を過ぎた乗務中に一番要る情報なので最上部に出す。
// 当日朝の便は件数だけ添える(この時間帯には要らないが、無いと不安になるため)。
// 深夜の「前日から持ち越した便」。
// これから来る便はそのまま見せ、着いてしまった便は畳む（42便並ぶ日があり長すぎる）。
// opts.open=true で、前に開いていた状態を引き継ぐ。
export function renderCarriedOver(container, split, now = new Date(), opts = {}) {
  if (!container) return;
  if (!split || !split.isOvernight || !split.carriedOver.length) {
    container.innerHTML = '';
    container.hidden = true;
    return;
  }
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const offset = f => f.diff ?? minutesFromNow(flightTime(f), nowMin) ?? 0;
  const confirmed = f => Boolean(f.actualTime || f.status === '到着');
  const rowHtml = (f) => {
    const diff = offset(f);
    const when = confirmed(f) ? `${Math.max(0,-diff)}分前に到着`
      : diff > 0 ? `あと${diff}分` : f.noticePending ? '未着・予定時刻経過' : '到着未確認';
    const lane = Number.isInteger(f.poolLane) ? `${f.poolLane}号` : '号未定';
    const delay = f.delayMin > 0 ? `<span class="co-delay">${f.delayMin}分遅れ</span>` : '';
    const pax = f.paxSource === 'notice' ? `・降機客${f.paxApprox ? '約' : ''}${f.estimatedPax}人` : '';
    return `<div class="co-row${!confirmed(f) ? ' is-coming' : ''}">
      <span class="co-time">${_esc(clock(flightTime(f), true))}${f.noticeApprox ? '頃' : ''}</span>
      <span class="co-when">${when}</span>
      <span class="co-lane">${_esc(f.terminal)} ${lane}</span>
      <span class="co-from">${_esc(f.fromName)} ${_esc(f.flightNumber)}${pax}</span>
      ${delay}
    </div>`;
  };
  const coming = split.carriedOver.filter(f => !confirmed(f) && (f.noticePending || offset(f) > 0));
  const arrived = split.carriedOver.filter(confirmed);
  const unknown = split.carriedOver.filter(f => !confirmed(f) && !f.noticePending && offset(f) <= 0);
  const morningNote = split.morning.length
    ? `<div class="co-morning">朝の便（${split.morning.length}便）は今は畳んでいます</div>`
    : '';
  const head = coming.length ? `🌙 深夜の到着見込み ${coming.length}便` : '🌙 深夜の到着状況';
  const unconfirmed = unknown.length ? `<details class="co-fold"><summary class="co-summary">到着未確認（${unknown.length}便）</summary>${unknown.map(rowHtml).join('')}</details>` : '';
  // 着いた便は畳む。畳みの中だと分からないので、見出しに件数を出す。
  const foldHtml = arrived.length > 0
    ? `<details class="co-fold"${opts.open ? ' open' : ''}>
      <summary class="co-summary">さっき着いた便（${arrived.length}便）</summary>
      ${arrived.map(rowHtml).join('')}
    </details>`
    : '';

  container.hidden = false;
  container.innerHTML = `<div class="co-head">${head}</div>${coming.map(rowHtml).join('')}${unconfirmed}${foldHtml}${morningNote}`;
}

// 過去の日の「その日どうだったか」。遅れの実態と、配車業務が終わった時刻を出す。
// 深夜まで乗務する人が「あの日は何時まで客がいたか」を後から確かめるための欄。
export function renderDaySummary(container, summary) {
  if (!container) return;
  if (!summary) { container.innerHTML = ''; container.hidden = true; return; }
  const hhmm = (t) => String(t ?? '').replace(/^(\d{1,2}):/, (_, h) => {
    const n = Number(h);
    return `${String(n >= 24 ? n - 24 : n).padStart(2, '0')}:`;
  });
  const endPart = summary.dispatchEndedAt
    ? `<div class="ds-row"><span class="ds-k">配車業務の終了案内</span><span class="ds-v ds-end">${summary.dispatchEndedAt}</span><span class="ds-note">この時刻に「本日の配車業務は終了しました」が出ました</span></div>`
    : `<div class="ds-row"><span class="ds-k">配車業務の終了案内</span><span class="ds-v">—</span><span class="ds-note">記録が残っていません</span></div>`;

  const delayPart = summary.delayed15 > 0
    ? `<div class="ds-row"><span class="ds-k">遅れた便</span><span class="ds-v">15分以上 ${summary.delayed15}便<span class="ds-sub">（30分以上 ${summary.delayed30}便）</span></span></div>`
    : `<div class="ds-row"><span class="ds-k">遅れた便</span><span class="ds-v">なし</span><span class="ds-note">15分以上の遅れはありませんでした</span></div>`;

  const m = summary.maxDelayFlight;
  const maxPart = m
    ? `<div class="ds-row"><span class="ds-k">いちばん遅れた便</span><span class="ds-v">${m.fromName ?? ''} ${m.flightNumber ?? ''}<span class="ds-sub">定刻 ${m.scheduledTime} → ${hhmm(m.estimatedTime)}（${m.delayMin}分遅れ${Number.isInteger(m.poolLane) ? ` / ${m.poolLane}号` : ''}）</span></span></div>`
    : '';

  const ov = Array.isArray(summary.overnightFlights) ? summary.overnightFlights : [];
  const ovPart = ov.length
    ? `<div class="ds-row"><span class="ds-k">日をまたいだ便</span><span class="ds-v">${ov.length}便`
      + ov.map(f => `<span class="ds-sub">${hhmm(f.estimatedTime)} ${f.fromName ?? ''} ${f.flightNumber ?? ''}（${f.delayMin}分遅れ${Number.isInteger(f.poolLane) ? ` / ${f.poolLane}号` : ''}）</span>`).join('')
      + `</span></div>`
    : `<div class="ds-row"><span class="ds-k">日をまたいだ便</span><span class="ds-v">なし</span></div>`;

  container.hidden = false;
  container.innerHTML = `<div class="ds-head">📋 この日のまとめ</div>${endPart}${delayPart}${maxPart}${ovPart}`;
}
