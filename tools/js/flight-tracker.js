import { normalizeFlightNumber, noticeNameToFlightNumber, flightTime } from './arrivals-data.js';
import { renderPassengerLine, arrivalClock } from './arrivals-render.js';

const KEY = 'cabis.hnd.flightWatch';
const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
let current, tracking = [], live = false;

export function matchFlights(flights, input) {
  const q = String(input).normalize('NFKC').toUpperCase().replace(/[\s-]/g,'').replace(/便$/, '');
  if (!/^(?:ANA|JAL|SKY|ADO|SFJ|SNA|NH|JL|HD|7G|BC|6J|全日空|日本航空)?\d{1,4}$/.test(q)) return [];
  const id = normalizeFlightNumber(noticeNameToFlightNumber(q) || q);
  return flights.filter(f => !f.priorArrival && (/^\d+$/.test(q)
    ? Number(f.flightNumber?.slice(2)) === Number(q)
    : id && normalizeFlightNumber(f.flightNumber) === id));
}

function time(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  return m ? String(Number(m[1]) % 24).padStart(2,'0') + ':' + m[2] : '未定';
}

export function flightCard(f) {
  const op = normalizeFlightNumber(f.flightNumber);
  const alias = op?.startsWith('HD') && f.flightNumber.startsWith('NH') ? ' / ADO' + op.slice(2) : '';
  const history = f.paxHistory ?? [];
  const last = history.at(-1);
  const prior = f.lastPosted;
  const reference = prior && !last && f.status !== '欠航'
    ? `<br><small>前回の掲示（${esc(prior.day.slice(5).replace('-', '/'))}便）　${prior.paxApprox?'約':''}${Number(prior.pax)}人</small>` : '';
  const diff = last && Number.isFinite(f.beforeNoticePax) ? last.pax - f.beforeNoticePax : null;
  const rows = history.map(r => `<li><time>${arrivalClock(r.updatedAt)}</time> 現地掲示　<b>${r.paxApprox?'約':''}${Number(r.pax)}人</b>${r.stall ? ' ・ '+Number(r.stall)+'号' : ''}</li>`).join('');
  const comparison = diff == null ? '' : `<li>推計 ${f.beforeNoticePax}人　掲示は推計比 ${diff>0?'+':''}${diff}人</li>`;
  const status = f.status === '欠航' ? '欠航' : f.actualTime ? time(f.actualTime)+' 到着'
    : f.estimatedTime ? time(flightTime(f))+' 予定' : '定刻 '+time(f.scheduledTime);
  return `<article class="track-flight"><header><b>${esc(f.flightNumber)}${esc(alias)}</b> ${esc(f.fromName)} <span>${status}</span></header>
    <div>${renderPassengerLine(f)}</div>
    ${rows ? '<ol>'+comparison+rows+'</ol>' : f.status === '欠航' || f.paxSource === 'notice' ? '' : '<small>この便の人数掲示は未取得</small>'}
    ${reference}
  </article>`;
}

export function renderFlightTracker(data, isLive) {
  current = data;
  live = isLive;
  const el = document.getElementById('flight-watch');
  if (!el || !data) return;
  const posted = data.flights.filter(f => !f.priorArrival && f.paxSource === 'notice');
  const tracked = tracking.flatMap(code => matchFlights(data.flights,code));
  const shown = tracking.length ? tracked : posted;
  el.querySelector('.track-count').textContent = tracking.length ? '追跡中 '+tracking.length+'便' : '人数掲示 '+posted.length+'便';
  el.querySelector('.track-pins').innerHTML = tracking.map(code =>
    `<button type="button" data-remove="${code}" aria-label="${code}の追跡を解除">${code} ×</button>`).join('');
  const missing = tracking.filter(code => !matchFlights(data.flights,code).length);
  el.querySelector('.track-results').innerHTML = (missing.length ? `<p>${missing.join('、')} はこの日の一覧にありません</p>` : '')
    + (shown.length ? shown.map(flightCard).join('') : tracking.length ? '' : '<p>掲示のある便がここに表示されます。便名を入力すると推定人数も追跡できます。</p>');
  el.querySelector('.track-links').hidden = !live;
}

export function setupFlightTracker() {
  const el = document.getElementById('flight-watch');
  if (!el) return;
  const form = el.querySelector('form');
  const input = form.querySelector('input');
  const info = el.querySelector('.track-feedback');
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved)) tracking = saved.filter(n=> typeof n === 'string' && /^[A-Z0-9]{2}\d{1,4}$/.test(n));
  } catch {}
  el.open = tracking.length > 0;
  function save() {
    info.textContent = '';
    try { localStorage.setItem(KEY,JSON.stringify(tracking)); }
    catch { info.textContent = 'この端末には追跡リストを保存できません。'; }
    renderFlightTracker(current,live);
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const matches = matchFlights(current?.flights ?? [],input.value);
    if (!matches.length) { info.textContent = 'この日の便が見つかりません。運航日と便名を確認してください。'; return; }
    if (matches.length > 1) { info.textContent = '航空会社を含む便名で指定してください。例　ANA82'; return; }
    const code = matches[0].flightNumber;
    if (!/^[A-Z0-9]{2}\d{1,4}$/.test(code)) return;
    if (!tracking.includes(code)) tracking.push(code);
    input.value = '';
    save();
  });
  el.querySelector('.track-pins').addEventListener('click',event=>{
    const code = event.target.closest('button')?.dataset.remove;
    if (code) { tracking = tracking.filter(n=>n!==code); save(); }
  });
}
