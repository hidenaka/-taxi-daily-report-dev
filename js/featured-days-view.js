const METRICS = {
  fare: {
    label: 'その日の最高運賃',
    description: 'その日の最高運賃（1乗車・税込）の高い順。キャンセルは含めません。',
    empty: 'この期間には、金額の分かる乗車明細がありません。',
    note: '各日の最高の1乗車を表示。キャンセルや合計のみの記録は対象外です。'
  },
  long: {
    label: '1回の実車時間',
    description: '1回の乗車から降車までの実車時間が長い順。各日の最も長い1乗車で比べます。',
    empty: '乗車・降車の時刻を確認できる乗車明細がありません。',
    note: '各日の最も長い1乗車を表示。キャンセル、時刻不明、0分、合計のみの記録は対象外です。'
  },
  short: {
    label: '1日の営業時間',
    description: '1日の営業時間が短い順。出庫から帰庫まで、休憩を含む時間で比べます。',
    empty: '出庫・帰庫の時刻を確認できる記録がありません。',
    note: '出庫・帰庫が記録され、0分より長い日を表示します。'
  },
  outside: {
    label: 'エリア外への乗車',
    description: '23区・三鷹市・武蔵野市の中で乗せて、外で降ろした乗車を1回と数えます。',
    empty: '乗降地からエリア外への回数を確認できる記録がありません。',
    note: '乗降地から確認できた回数の多い順。不明な記録がある日は「回以上」で表示します。'
  }
};
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);
}

function displayDate(date) {
  const parts = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!parts || !Number.isFinite(parsed.getTime())) return escapeHtml(date);
  return `<span class="featured-year">${parts[1]}/</span>${Number(parts[2])}/${Number(parts[3])}（${WEEKDAYS[parsed.getUTCDay()]}）`;
}

function clockMinutes(value) {
  const [h, m] = String(value ?? '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

function displayClock(minutes) {
  if (minutes === null || !Number.isFinite(minutes)) return '—';
  const days = Math.floor(minutes / 1440);
  const clock = ((minutes % 1440) + 1440) % 1440;
  const prefix = days === 1 ? '翌' : days === 2 ? '翌々' : days > 2 ? `${days}日後` : '';
  return `${prefix}${Math.floor(clock / 60)}:${String(clock % 60).padStart(2, '0')}`;
}

function displayValue(row, metric) {
  const value = Number(row.value);
  if (!Number.isFinite(value)) return '—';
  if (metric === 'fare') return `${Math.round(value).toLocaleString('ja-JP')}<small>円</small>`;
  if (metric === 'outside') {
    return `${value}<small>${Number(row.unknownTrips) > 0 ? '回以上' : '回'}</small>`;
  }
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  return `${hours}<small>時間</small>${minutes ? `${minutes}<small>分</small>` : ''}`;
}

function displayRoute(row) {
  const board = typeof row.boardPlace === 'string' && row.boardPlace.trim() ? row.boardPlace : '乗車地未記録';
  const alight = typeof row.alightPlace === 'string' && row.alightPlace.trim() ? row.alightPlace : '降車地未記録';
  return `${escapeHtml(board)} → ${escapeHtml(alight)}`;
}

function displaySubtitle(row, metric) {
  if (metric === 'fare') return displayRoute(row);
  if (metric === 'long') {
    const boarding = clockMinutes(row.boardTime);
    const alighting = boarding === null ? null : boarding + Number(row.value);
    return `乗車 ${displayClock(boarding)} → 降車 ${displayClock(alighting)}<br>${displayRoute(row)}`;
  }
  if (metric === 'outside') {
    const destinations = Array.isArray(row.destinations) ? row.destinations : [];
    const parts = destinations.map(d => `${escapeHtml(d.place)} ${Number(d.count)}回`);
    if (!parts.length) parts.push(Number(row.value) === 0 ? 'エリア外への乗車なし' : '行き先未記録');
    if (Number(row.unknownTrips) > 0) parts.push(`<span class="featured-unknown">場所不明${Number(row.unknownTrips)}件</span>`);
    return parts.join(' · ');
  }
  const departure = clockMinutes(row.departureTime);
  const arrival = departure === null ? null : departure + Number(row.value);
  return `出庫 ${displayClock(departure)} → 帰庫 ${displayClock(arrival)}`;
}

/** Render personal day rankings without reading browser/account state. */
export function renderFeaturedDayRanking(model, metric = 'fare') {
  const key = Object.prototype.hasOwnProperty.call(METRICS, metric) ? metric : 'fare';
  const copy = METRICS[key];
  const rows = Array.isArray(model?.[key]) ? model[key] : [];
  const unknown = Number(model?.summary?.unknownPlaceTrips) || 0;
  const note = copy.note + (key === 'outside' && unknown > 0
    ? ` 乗降地が不明な${unknown}件は回数に含めていません。` : '');
  const description = `<p class="featured-description">${copy.description}</p>`;
  if (!rows.length) {
    return `${description}<p class="featured-empty">${copy.empty}</p><p class="featured-note">${note}</p>`;
  }
  return `${description}
    <div class="featured-list-heading"><span>日付</span><span>${copy.label}</span></div>
    <ol class="featured-day-list" role="list" aria-label="${copy.label}のランキング">
      ${rows.map((row, index) => `<li>
        <a class="featured-day-link" href="detail.html?date=${encodeURIComponent(row.date)}">
          <div class="featured-row-main">
            <span class="featured-rank" aria-hidden="true">${index + 1}</span>
            <time class="featured-date" datetime="${escapeHtml(row.date)}">${displayDate(row.date)}</time>
            <strong class="featured-value">${displayValue(row, key)}</strong>
          </div>
          <p class="featured-route">${displaySubtitle(row, key)}</p>
          <span class="featured-report-link">この日の日報を見る ›</span>
        </a>
      </li>`).join('')}
    </ol>
    <p class="featured-note">${note}</p>`;
}
