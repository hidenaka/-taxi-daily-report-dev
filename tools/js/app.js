import { loadAllData } from './data-loader.js';
import { judgeRoute, rampAdjacency, canUseRamp } from './judge.js';
import { haversineKm } from './util.js';
import { createGeoWatcher, findNearestICs, entryGivesCompanyPayDeduction } from './geo.js';
import { buildSearchEntries, buildValueToIcIdMap } from './search.js';
import { getOuterRouteOptionsForIc } from './route-options.js';
import { loadFavorites, addFavorite, removeFavorite, moveToIndex, saveFavorites } from './exit-favorites.js';
import { buildAdjacency, shortestPathVia, kShortestPaths } from './shutoko-graph.js';

let _routeDetailsAdj = null;

const state = {
  data: null,
  selected: {
    outerRoute: 'none',
    entryIcId: null,
    exitIcId: null,
    viaGaikan: false,
    shutokoRouteId: null
  },
  lastResult: null
};

const DAILY_BASE_KM = 365;
const LOG_KEY_PREFIX = 'taxi_ic_helper:deduction_log:';
const NEAREST_SUGGEST_COUNT = 4;

const geoState = {
  watcher: null,
  enabled: true,
  initialEntrySet: false,
};

async function init() {
  state.data = await loadAllData();
  icValueIndex = buildSearchIndex();
  initExitFavorites();
  setEntryIc('maihama');     // calls updateOuterRouteOptions internally
  setExitIc('kukou_chuou');
  updateShutokoRouteOptions();
  wireEvents();
  update();
  answerFlashReady = true;   // 初期表示後は、選択変更で答えカードを光らせる
  renderSessionLog();
  initGeo();
}

// ---- GPS (v0.2) ----
function initGeo() {
  geoState.watcher = createGeoWatcher({
    onUpdate: (pos) => onGeoUpdate(pos),
    onState: (s) => onGeoState(s),
  });
  geoState.watcher.start();
}

function onGeoState(s) {
  const root = document.getElementById('geo-status');
  root.classList.remove('measuring', 'denied', 'error', 'idle', 'unsupported');
  root.classList.add(s);
  const loc = document.getElementById('geo-location');
  const acc = document.getElementById('geo-accuracy');
  const toggle = document.getElementById('btn-geo-toggle');
  switch (s) {
    case 'measuring':
      loc.textContent = '📍 計測中…';
      acc.textContent = '';
      toggle.textContent = 'GPSオフ';
      toggle.setAttribute('aria-pressed', 'true');
      break;
    case 'denied':
      loc.textContent = '📍 GPS拒否（手動モード）';
      acc.textContent = '';
      hideGeoSuggest();
      break;
    case 'error':
      loc.textContent = '📍 GPSエラー';
      acc.textContent = '';
      hideGeoSuggest();
      break;
    case 'unsupported':
      loc.textContent = '📍 この端末はGPS非対応';
      acc.textContent = '';
      hideGeoSuggest();
      break;
    case 'idle':
      loc.textContent = '📍 GPSオフ';
      acc.textContent = '';
      hideGeoSuggest();
      toggle.textContent = 'GPSオン';
      toggle.setAttribute('aria-pressed', 'false');
      break;
  }
}

function onGeoUpdate(pos) {
  document.getElementById('geo-location').textContent = '📍 現在地取得済';
  document.getElementById('geo-accuracy').textContent = `±${Math.round(pos.accuracy)}m`;
  refreshNearestSuggestions(pos);

  if (!geoState.initialEntrySet) {
    const nearest = findNearestICs(pos, state.data.ics, { filter: ic => canUseRamp(ic, 'entry'), n: 1 });
    if (nearest.length > 0) {
      setEntryIc(nearest[0].ic.id);
      update();
      geoState.initialEntrySet = true;
    }
  }
}

function refreshNearestSuggestions(pos) {
  const wrap = document.getElementById('geo-suggest');
  const buttons = document.getElementById('geo-suggest-buttons');
  buttons.innerHTML = '';
  const nearest = findNearestICs(pos, state.data.ics, { filter: ic => canUseRamp(ic, 'entry'), n: NEAREST_SUGGEST_COUNT });
  if (nearest.length === 0) { wrap.hidden = true; return; }
  wrap.hidden = false;
  for (const { ic, distKm } of nearest) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-geo-suggest';
    if (entryGivesCompanyPayDeduction(ic.id, state.data.deduction)) {
      btn.classList.add('glow');
      btn.title = '会社負担 + 控除あり';
    }
    btn.dataset.icId = ic.id;
    if (ic.id === state.selected.entryIcId) btn.classList.add('sel');
    btn.textContent = `${ic.name} ${distKm.toFixed(1)}km`;
    btn.addEventListener('click', () => { setEntryIc(ic.id); update(); });
    buttons.appendChild(btn);
  }
}

function hideGeoSuggest() {
  document.getElementById('geo-suggest').hidden = true;
}

// ---- Session deduction log (localStorage, per-day) ----
function getTodayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function loadTodayLog() {
  const raw = localStorage.getItem(LOG_KEY_PREFIX + getTodayKey());
  if (!raw) return [];
  try { return JSON.parse(raw); } catch { return []; }
}

function saveTodayLog(entries) {
  localStorage.setItem(LOG_KEY_PREFIX + getTodayKey(), JSON.stringify(entries));
}

function addLogEntry(type) {
  const r = state.lastResult;
  if (!r) return;
  const km = type === 'roundtrip' ? r.totals.deductionKmRoundtrip : r.totals.deductionKmOneway;
  if (!(km > 0)) return;
  const entryIc = state.data.ics.find(x => x.id === state.selected.entryIcId);
  const exitIc  = state.data.ics.find(x => x.id === state.selected.exitIcId);
  const log = loadTodayLog();
  log.push({
    ts: Date.now(),
    type,
    km,
    from: entryIc?.name ?? '',
    to:   exitIc?.name  ?? ''
  });
  saveTodayLog(log);
  renderSessionLog();
}

function removeLogEntry(ts) {
  const log = loadTodayLog().filter(e => e.ts !== ts);
  saveTodayLog(log);
  renderSessionLog();
}

function clearTodayLog() {
  if (!confirm('今日の控除距離ログを全て消去しますか？')) return;
  localStorage.removeItem(LOG_KEY_PREFIX + getTodayKey());
  renderSessionLog();
}

function renderSessionLog() {
  const log = loadTodayLog();
  const d = new Date();
  const wd = ['日','月','火','水','木','金','土'][d.getDay()];
  document.getElementById('session-log-date').textContent =
    `${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()}(${wd})`;
  const listEl = document.getElementById('session-log-list');
  listEl.innerHTML = '';

  for (const e of log) {
    const li = document.createElement('li');
    const time = new Date(e.ts).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    const typeLabel = e.type === 'roundtrip' ? '往復' : '片道';
    li.innerHTML = `
      <span class="log-time">${time}</span>
      <span class="log-type log-type-${e.type}">${typeLabel}</span>
      <span class="log-route">${e.from}→${e.to}</span>
      <span class="log-km">${e.km.toFixed(1)}km</span>
      <button type="button" class="log-remove" aria-label="削除">×</button>`;
    li.querySelector('.log-remove').addEventListener('click', () => removeLogEntry(e.ts));
    listEl.appendChild(li);
  }

  const total = log.reduce((s, e) => s + e.km, 0);
  document.getElementById('total-deduction').innerHTML =
    `今日の控除距離合計: <strong>${total.toFixed(1)}</strong>km`;
  document.getElementById('total-drivable').innerHTML =
    `走行可能距離: <strong>${(DAILY_BASE_KM + total).toFixed(1)}</strong>km ` +
    `<span class="formula">(365 + 控除距離合計)</span>`;
}


const DIRECTION_ORDER = [
  'tomei', 'chuo', 'kanetsu', 'tohoku', 'joban',
  'keiyo', 'tokan', 'aqua', 'tateyama',
  'third_keihin', 'yokoyoko', 'yokohane_route', 'kariba_route', 'wangan_route',
  'hodogaya_route', 'hokuseisen_route', 'kitasen_route',
  'shin_shonan', 'gaikan', 'shutoko_inner'
];

const DIRECTION_LABELS = {
  'tomei':          '東名',
  'chuo':           '中央道',
  'kanetsu':        '関越道',
  'tohoku':         '東北道',
  'joban':          '常磐道',
  'keiyo':          '京葉道',
  'tokan':          '東関東道',
  'aqua':           'アクアライン',
  'tateyama':       '館山道',
  'third_keihin':   '第三京浜',
  'yokoyoko':       '玉川経由',
  'yokohane_route': '横羽線経由',
  'kariba_route':   '狩場線経由',
  'wangan_route':   '湾岸線経由',
  'hodogaya_route': '保土ヶ谷BP経由',
  'hokuseisen_route':'北西線経由',
  'kitasen_route':  '北線経由',
  'gaikan':         '外環道',
  'shutoko_inner':  '首都高都心側'
};

function buildIcGrouping(data) {
  const { deduction } = data;
  // transit_only ノード(JCT通過点) は IC 選択肢に出さない
  const ics = data.ics.filter(ic => ic.entry_type !== 'transit_only');
  const assignment = new Map();

  for (const dir of deduction.directions) {
    if (!assignment.has(dir.baseline.ic_id)) {
      assignment.set(dir.baseline.ic_id, { groupId: dir.id, sortKey: 0 });
    }
    for (const e of dir.entries) {
      if (!assignment.has(e.ic_id)) {
        assignment.set(e.ic_id, { groupId: dir.id, sortKey: e.km });
      }
    }
  }

  for (const ic of ics) {
    if (assignment.has(ic.id)) continue;
    // 外環道のIC は boundary_tag='gaikan' または gaikan_kp フィールドを持つ
    if (ic.boundary_tag === 'gaikan' || typeof ic.gaikan_kp === 'number') {
      assignment.set(ic.id, { groupId: 'gaikan', sortKey: ic.gaikan_kp ?? 0 });
    } else {
      assignment.set(ic.id, { groupId: 'shutoko_inner', sortKey: 0 });
    }
  }

  const groups = DIRECTION_ORDER.map(gid => ({
    id: gid,
    label: DIRECTION_LABELS[gid] || gid,
    ics: []
  }));
  const groupMap = new Map(groups.map(g => [g.id, g]));

  for (const ic of ics) {
    const a = assignment.get(ic.id);
    const grp = groupMap.get(a.groupId);
    if (grp) grp.ics.push({ ic, sortKey: a.sortKey });
  }

  for (const grp of groups) {
    grp.ics.sort((a, b) => a.sortKey - b.sortKey);
  }

  return groups.filter(g => g.ics.length > 0);
}

// ---- Search support: build datalist and a value→id map ----
function buildSearchIndex() {
  const datalist = document.getElementById('ic-list-all');
  const exits = document.getElementById('ic-list-exit');
  datalist.replaceChildren();
  exits.replaceChildren();
  const groups = buildIcGrouping(state.data);
  const entries = buildSearchEntries(groups);
  for (const e of entries) {
    const opt = document.createElement('option');
    opt.value = e.value;
    if (allowed(e.icId, 'entry')) datalist.appendChild(opt);
    if (allowed(e.icId, 'exit')) exits.appendChild(opt.cloneNode(true));
  }
  return buildValueToIcIdMap(entries);
}

function allowed(id, side) {
  return canUseRamp(state.data.ics.find(ic => ic.id === id), side);
}

let icValueIndex = new Map();


// ---- 出口お気に入りチップ（localStorage・編集可） ----
let exitFavorites = [];   // ic_id 配列
let exitEditMode = false;
let exitDragId = null;        // 並べ替えドラッグ中の ic_id（null=非ドラッグ）
let suppressNextClick = false; // ドラッグ終了直後のタップ(click)を1回抑止
let exitFavExpanded = false;   // お気に入りを全件展開しているか（既定=上位3件のみ）

function defaultExitFavoriteIds() {
  return (state.data.favorites.exit_favorites || []).map(f => f.ic_id);
}

function initExitFavorites() {
  exitFavorites = loadFavorites(defaultExitFavoriteIds()).filter(id => allowed(id, 'exit'));
  renderExitFavorites();
}

function renderExitFavorites() {
  const wrap = document.getElementById('exit-fav-chips');
  const oldRects = new Map();   // FLIP: 並べ替え前の各チップ位置を記録
  wrap.querySelectorAll('.fav-chip[data-ic-id]').forEach(c => oldRects.set(c.dataset.icId, c.getBoundingClientRect()));
  wrap.innerHTML = '';
  const COLLAPSED = 3;
  const showAll = exitEditMode || exitFavExpanded;   // 編集中・展開中は全件
  const visible = showAll ? exitFavorites : exitFavorites.slice(0, COLLAPSED);
  for (const icId of visible) {
    const ic = state.data.ics.find(x => x.id === icId);
    if (!ic) continue;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'fav-chip' + (icId === state.selected.exitIcId ? ' sel' : '');
    chip.dataset.icId = icId;
    const name = ic.name.replace(/（[^）]*）/g, '').trim();
    chip.innerHTML = `<span class="star">★</span>${name}` +
      (exitEditMode ? `<span class="chip-remove" aria-label="削除">×</span>` : '');
    if (exitEditMode) {
      chip.querySelector('.chip-remove').addEventListener('click', (ev) => {
        ev.stopPropagation();
        exitFavorites = removeFavorite(exitFavorites, icId);
        saveFavorites(exitFavorites);
        renderExitFavorites();
      });
    }
    if (icId === exitDragId) chip.classList.add('dragging');  // 並べ替え中のチップを再描画後も浮かせ続ける
    attachChipDrag(chip, icId);  // 長押し→ドラッグで並べ替え
    chip.addEventListener('click', () => {
      if (suppressNextClick) { suppressNextClick = false; return; }  // ドラッグ直後のタップ抑止
      if (exitEditMode) return;
      setExitIc(icId); update();
    });
    wrap.appendChild(chip);
  }
  if (!exitEditMode && exitFavorites.length > COLLAPSED) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'fav-chip fav-more';
    toggle.textContent = exitFavExpanded ? '▴ 閉じる' : `▾ 他${exitFavorites.length - COLLAPSED}件`;
    toggle.addEventListener('click', () => { exitFavExpanded = !exitFavExpanded; renderExitFavorites(); });
    wrap.appendChild(toggle);
  }
  if (exitEditMode) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'fav-chip fav-add';
    add.textContent = '＋追加';
    add.addEventListener('click', () => {
      document.getElementById('inp-exit-ic').focus();
    });
    wrap.appendChild(add);
  }
  flipExitChips(wrap, oldRects);   // 並べ替えで動いたチップをスライド表示
}

// FLIP: 旧位置→新位置の差分を transform で復元してから 0 へ遷移＝スライドして見える。
// 持ち上げ中のチップ(exitDragId)は除外（浮いたまま指側に残す）。
function flipExitChips(wrap, oldRects) {
  wrap.querySelectorAll('.fav-chip[data-ic-id]').forEach((c) => {
    if (c.dataset.icId === exitDragId) return;
    const old = oldRects.get(c.dataset.icId);
    if (!old) return;
    const now = c.getBoundingClientRect();
    const dx = old.left - now.left, dy = old.top - now.top;
    if (!dx && !dy) return;
    c.style.transition = 'none';
    c.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      c.style.transition = 'transform .18s ease';
      c.style.transform = '';
    });
  });
}

// ---- 出口お気に入りの長押しドラッグ並べ替え ----
// 長押し(約450ms)で持ち上げ→ドラッグ中に指の位置のチップへ並べ替え→離して保存。
// 普通のタップは選択のまま（450ms未満 or 10px以上動いたら長押し不成立）。
function attachChipDrag(chip, icId) {
  let pressTimer = null;
  let sx = 0, sy = 0;
  const clearTimer = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
  chip.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    sx = ev.clientX; sy = ev.clientY;
    clearTimer();
    pressTimer = setTimeout(() => { pressTimer = null; beginExitDrag(icId); }, 450);
  });
  chip.addEventListener('pointermove', (ev) => {
    if (pressTimer && (Math.abs(ev.clientX - sx) > 10 || Math.abs(ev.clientY - sy) > 10)) clearTimer();
  });
  chip.addEventListener('pointerup', clearTimer);
  chip.addEventListener('pointercancel', clearTimer);
  chip.addEventListener('contextmenu', (ev) => { if (exitDragId) ev.preventDefault(); });
}

function beginExitDrag(icId) {
  exitDragId = icId;
  document.addEventListener('pointermove', onExitDragMove, { passive: false });
  document.addEventListener('pointerup', endExitDrag);
  document.addEventListener('pointercancel', endExitDrag);
  renderExitFavorites();   // 持ち上げ表示（dragging クラス）
}

function onExitDragMove(ev) {
  if (!exitDragId) return;
  ev.preventDefault();   // ドラッグ中のスクロールを止める
  const overChip = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.fav-chip');
  const overId = overChip?.dataset.icId;
  if (!overId || overId === exitDragId) return;
  const target = exitFavorites.indexOf(overId);
  if (target < 0) return;
  const next = moveToIndex(exitFavorites, exitDragId, target);
  if (next.join('|') !== exitFavorites.join('|')) {
    exitFavorites = next;
    renderExitFavorites();   // ライブ並べ替え（move追跡は document 側なので再描画OK）
  }
}

function endExitDrag() {
  document.removeEventListener('pointermove', onExitDragMove);
  document.removeEventListener('pointerup', endExitDrag);
  document.removeEventListener('pointercancel', endExitDrag);
  if (!exitDragId) return;
  exitDragId = null;
  suppressNextClick = true;
  setTimeout(() => { suppressNextClick = false; }, 400);   // クリック未発火でも自動解除
  saveFavorites(exitFavorites);
  renderExitFavorites();
}

function renderIcSelected(elId, ic) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!ic) { el.hidden = true; el.textContent = ''; return; }
  el.textContent = '選択中: ' + ic.name.replace(/（[^）]*）/g, '').trim();
  if (ic.ramp_note?.startsWith('入口 ')) el.textContent += '（' + ic.ramp_note + '）';
  el.hidden = false;
}

function markActiveEntryChip(icId) {
  document.querySelectorAll('#geo-suggest-buttons .btn-geo-suggest').forEach(b => {
    b.classList.toggle('sel', b.dataset.icId === icId);
  });
}

function refreshAnswerVisibility() {
  const ready = !!(state.selected.entryIcId && state.selected.exitIcId);
  document.getElementById('answer-placeholder').hidden = ready;
  document.getElementById('answer-body').hidden = !ready;
}

let answerFlashReady = false;   // 初期表示では光らせない。最初のupdate後にtrue
// 答えカードを一瞬光らせて「結果が更新された」と分かるようにする
function flashAnswer() {
  const card = document.getElementById('answer-body');
  if (!card || card.hidden) return;
  card.classList.remove('flash');
  void card.offsetWidth;   // リフローでアニメ再起動
  card.classList.add('flash');
}

function setEntryIc(icId) {
  const ic = state.data.ics.find(x => x.id === icId);
  if (!ic) return;
  state.selected.entryIcId = icId;

  updateOuterRouteOptions();  // 内部で outerRoute を再選択

  renderIcSelected('entry-selected', ic);
  markActiveEntryChip(icId);

  const hint = document.getElementById('entry-ic-hint');
  hint.textContent = '';
  hint.className = 'hint';

  toggleGaikanCheckbox();
  updateShutokoRouteOptions();
}

function setExitIc(icId) {
  const ic = state.data.ics.find(x => x.id === icId);
  if (!ic) return;
  state.selected.exitIcId = icId;

  renderIcSelected('exit-selected', ic);
  renderExitFavorites();   // 選択チップのハイライト更新

  const hint = document.getElementById('exit-ic-hint');
  hint.textContent = '';
  hint.className = 'hint';

  updateOuterRouteOptions();
  updateShutokoRouteOptions();
}

function getOuterRouteOptions(ic) {
  const exitIc = state.data.ics.find(x => x.id === state.selected.exitIcId);
  return getOuterRouteOptionsForIc({ ic, exitIc, deduction: state.data.deduction });
}

function updateOuterRouteOptions() {
  state.selected.routeKey = null;
  const holder = document.getElementById('local-roads');
  holder.replaceChildren();
  for (const road of state.data.deduction.local_roads || []) {
    if (![state.selected.entryIcId, state.selected.exitIcId].includes(road.ic_id)) continue;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'local-road';
    input.value = road.ic_id;
    input.onchange = update;
    label.append(input, road.name + ' ＋' + road.km + 'km' + (road.free ? '（無料開放済み・社内控除対象時のみ）' : '（利用時のみ）'));
    holder.append(label);
  }
  holder.hidden = !holder.childElementCount;
  if (!holder.hidden) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.textContent = '追加なし';
    clear.onclick = () => { for (const input of holder.querySelectorAll('input')) input.checked = false; update(); };
    holder.append(clear);
  }
  const entryIc = state.data.ics.find(x => x.id === state.selected.entryIcId);
  const options = getOuterRouteOptions(entryIc);
  const sel = document.getElementById('sel-outer-route');
  const labels = state.data.routes.labels;
  sel.innerHTML = '';
  for (const optValue of options) {
    const opt = document.createElement('option');
    opt.value = optValue;
    opt.textContent = labels[optValue] || optValue;
    sel.appendChild(opt);
  }
  if (options.length > 0) {
    // 入口/出口IC変更時には常に推奨ルート（options[0]）を選択し直す
    sel.value = options[0];
    state.selected.outerRoute = options[0];
  }
}

// 首都高ルート選択UIは廃止。経路はグラフ探索1本で決まり、経路バリエーションは
// ルート比較タブの「都心経路」variant で提示するため、プルダウンは常に非表示。
function updateShutokoRouteOptions() {
  const label = document.getElementById('label-shutoko-route');
  if (label) label.hidden = true;
}

function wireEvents() {
  // outerRoute / gaikan checkbox / roundtrip
  document.getElementById('sel-outer-route').addEventListener('change', (e) => {
    state.selected.outerRoute = e.target.value;
    toggleGaikanCheckbox();
    updateShutokoRouteOptions();
    update();
  });
  document.getElementById('chk-via-gaikan').addEventListener('change', (e) => {
    state.selected.viaGaikan = e.target.checked; update();
  });
  document.getElementById('btn-geo-refresh').addEventListener('click', () => {
    if (!geoState.watcher) return;
    geoState.watcher.stop();
    geoState.enabled = true;
    geoState.watcher.start();
  });
  document.getElementById('btn-geo-toggle').addEventListener('click', () => {
    if (!geoState.watcher) return;
    if (geoState.enabled) {
      geoState.watcher.stop();
      geoState.enabled = false;
    } else {
      geoState.enabled = true;
      geoState.watcher.start();
    }
  });
  document.getElementById('sel-shutoko-route').addEventListener('change', (e) => {
    state.selected.shutokoRouteId = e.target.value;
    update();
  });

  // ---- Entry IC: 検索入力のみ（チップはrefreshNearestSuggestionsが配線） ----
  const entryInput = document.getElementById('inp-entry-ic');
  function resolveEntryFromSearch() {
    const v = entryInput.value;
    const hint = document.getElementById('entry-ic-hint');
    if (!v) return;   // 空は何もしない（確定後の自動クリアで確認表示を消さないため）
    const icId = icValueIndex.get(v);
    if (!allowed(icId, 'entry')) {
      hint.textContent = '候補から選択してください';
      hint.className = 'hint error';
      return;
    }
    setEntryIc(icId); update();
    const ic = state.data.ics.find(x => x.id === icId);
    hint.textContent = '✓ ' + ic.name.replace(/（[^）]*）/g, '').trim() + ' を選択';
    hint.className = 'hint confirm';
    entryInput.value = '';   // 確定→検索欄をクリア（入力完了の合図）
  }
  entryInput.addEventListener('change', resolveEntryFromSearch);
  entryInput.addEventListener('input',  resolveEntryFromSearch);

  // ---- Exit IC: 検索入力（編集モード中はお気に入りに追加） ----
  const exitInput = document.getElementById('inp-exit-ic');
  function resolveExitFromSearch() {
    const v = exitInput.value;
    const hint = document.getElementById('exit-ic-hint');
    if (!v) return;   // 空は何もしない（確定後の自動クリアで確認表示を消さないため）
    const icId = icValueIndex.get(v);
    if (!allowed(icId, 'exit')) {
      hint.textContent = '候補から選択してください';
      hint.className = 'hint error';
      return;
    }
    const clean = (state.data.ics.find(x => x.id === icId)?.name || '').replace(/（[^）]*）/g, '').trim();
    if (exitEditMode) {
      // 編集モード中はお気に入りに追加するだけ（現在の選択は変えない）
      exitFavorites = addFavorite(exitFavorites, icId);
      saveFavorites(exitFavorites);
      renderExitFavorites();
      hint.textContent = '✓ ' + clean + ' を追加';
      hint.className = 'hint confirm';
      exitInput.value = '';
      return;
    }
    setExitIc(icId); update();
    hint.textContent = '✓ ' + clean + ' を選択';
    hint.className = 'hint confirm';
    exitInput.value = '';   // 確定→検索欄をクリア（入力完了の合図）
  }
  exitInput.addEventListener('change', resolveExitFromSearch);
  exitInput.addEventListener('input',  resolveExitFromSearch);

  // ---- お気に入り編集トグル ----
  document.getElementById('btn-exit-edit').addEventListener('click', () => {
    exitEditMode = !exitEditMode;
    document.getElementById('btn-exit-edit').textContent = exitEditMode ? '✓ 完了' : '⚙ 編集';
    renderExitFavorites();
  });

  // ---- Swap entry/exit ----
  document.getElementById('btn-swap-ic').addEventListener('click', () => {
    const entryId = state.selected.entryIcId;
    const exitId = state.selected.exitIcId;
    if (!allowed(exitId, 'entry') || !allowed(entryId, 'exit')) {
      document.getElementById('entry-ic-hint').textContent = '入口・出口専用のため入れ替えできません';
      return;
    }
    setEntryIc(exitId);
    setExitIc(entryId);
    update();
  });

  // ---- Session log buttons ----
  document.getElementById('btn-save-oneway').addEventListener('click', () => addLogEntry('oneway'));
  document.getElementById('btn-save-roundtrip').addEventListener('click', () => addLogEntry('roundtrip'));
  document.getElementById('btn-clear-log').addEventListener('click', clearTodayLog);
}

// 外環経由は経路探索が自動で最適経路を選ぶため、明示チェックボックスは廃止。
// 外環を通る経路はルート比較タブの「都心経路」variant で提示される。
function toggleGaikanCheckbox() {
  const el = document.getElementById('label-via-gaikan');
  if (el) el.hidden = true;
}

function renderRoutePath(result) {
  const section = document.getElementById('route-path-section');
  const container = document.getElementById('route-path');
  container.innerHTML = '';

  const entryIc = state.data.ics.find(x => x.id === state.selected.entryIcId);
  const exitIc  = state.data.ics.find(x => x.id === state.selected.exitIcId);
  if (!entryIc || !exitIc) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const nodes = [];

  // Entry IC
  nodes.push({ type: 'node', text: entryIc.name });

  // Segments from judgeRoute
  for (const seg of result.segments) {
    nodes.push({ type: 'arrow', text: '→' });
    const cleanName = seg.name.replace(/（[^）]*）/g, '').trim();
    nodes.push({ type: 'seg', text: cleanName, pay: seg.pay });
  }

  nodes.push({ type: 'arrow', text: '→' });
  nodes.push({ type: 'node', text: exitIc.name });

  for (const n of nodes) {
    const el = document.createElement('span');
    if (n.type === 'node') { el.className = 'route-node'; el.textContent = n.text; }
    else if (n.type === 'arrow') { el.className = 'route-arrow'; el.textContent = n.text; }
    else if (n.type === 'seg') {
      el.className = `route-seg ${n.pay}`;
      el.textContent = n.text;
    }
    container.appendChild(el);
  }

  renderJctDetails(result, entryIc, exitIc);
}

function renderJctDetails(result, entryIc, exitIc) {
  const wrap = document.getElementById('route-jct-details');
  const list = document.getElementById('route-jct-list');
  list.innerHTML = '';

  const ics = state.data.ics;
  const graph = state.data.shutokoGraph;
  const findIc = (id) => ics.find(x => x.id === id);
  // edge → route のマップ (双方向)
  const edgeRouteMap = new Map();
  for (const e of (graph?.edges ?? [])) {
    edgeRouteMap.set(`${e.from}|${e.to}`, e.route);
    edgeRouteMap.set(`${e.to}|${e.from}`, e.route);
  }
  const ROUTE_LABEL = {
    '1':'1号羽田','2':'2号目黒','3':'3号渋谷','4':'4号新宿','5':'5号池袋',
    '6':'6号向島','7':'7号小松川','9':'9号深川','10':'10号晴海','11':'11号台場',
    '1_ueno':'1号上野','6_misato':'6号三郷','S1':'川口線','S2':'埼玉新都心線','S5':'埼玉大宮線',
    'shin_shonan':'新湘南','C3':'圏央道','C1':'C1','C2':'C2','B':'湾岸','Y':'八重洲',
    'K1':'横羽','K2':'三ツ沢','K3':'狩場','K5':'大黒','K6':'川崎','K7':'北線','K7_hokusei':'北西線',
    'tomei':'東名','chuo':'中央','kanetsu':'関越','tohoku':'東北','joban':'常磐','keiyo':'京葉',
    'tokan':'東関東','aqua':'アクア','tateyama':'館山','third_keihin':'第三京浜','yokoyoko':'横横',
    'yokohane_route':'横羽経由','wangan_route':'湾岸経由','hodogaya_route':'保土ヶ谷BP',
    'hokuseisen_route':'北西線','kitasen_route':'横浜北線','gaikan':'外環',
  };
  const keepNode = (id, i, len, path) => {
    if (i === 0 || i === len - 1) return true;
    if (id === 'shintomicho') return false;
    const ic = findIc(id);
    if (ic) {
      if (id.includes('jct') || (ic.name || '').includes('JCT')) return true;
      if (ic.entry_type === 'transit_only' || ic.is_split_point) return true;
    }
    // 路線切り替え点 (前後の edge route が異なるノード) は必ず残す
    // → 中間IC省略で路線変更地点が消え路線名表示が誤る問題を防ぐ
    if (path && i > 0 && i < len - 1) {
      const rPrev = edgeRouteMap.get(`${path[i - 1]}|${path[i]}`);
      const rNext = edgeRouteMap.get(`${path[i]}|${path[i + 1]}`);
      if (rPrev && rNext && rPrev !== rNext) return true;
    }
    return false;
  };
  const buildNode = (id) => {
    const ic = findIc(id);
    const span = document.createElement('span');
    const isJct = id.includes('jct') || (ic?.name || '').includes('JCT');
    span.className = isJct ? 'jct-node jct-is-jct' : 'jct-node jct-is-ic';
    span.textContent = ic ? ic.name.replace(/（[^）]*）/g, '').trim() : id;
    return span;
  };
  const buildArrow = (routeLabel) => {
    const arrow = document.createElement('span');
    arrow.className = routeLabel ? 'jct-arrow jct-arrow-with-route' : 'jct-arrow';
    arrow.textContent = routeLabel ? `→[${routeLabel}]→` : '→';
    return arrow;
  };
  // path の (startIdx, endIdx) 区間の最頻 route を取得 (中間IC省略時の路線判定)
  const dominantRoute = (path, startIdx, endIdx) => {
    const counts = new Map();
    for (let k = startIdx; k < endIdx; k++) {
      const r = edgeRouteMap.get(`${path[k]}|${path[k+1]}`);
      if (!r) continue;
      counts.set(r, (counts.get(r) || 0) + 1);
    }
    if (counts.size === 0) return null;
    let best = null, bestN = -1;
    for (const [r, n] of counts) { if (n > bestN) { best = r; bestN = n; } }
    return ROUTE_LABEL[best] || best;
  };
  const renderFilteredPath = (path) => {
    // path全長の filtered indices を取る (路線切替点判定のため path を渡す)
    const keep = path.map((id, i) => keepNode(id, i, path.length, path) ? i : -1).filter(i => i >= 0);
    for (let i = 0; i < keep.length; i++) {
      list.appendChild(buildNode(path[keep[i]]));
      if (i < keep.length - 1) {
        const label = dominantRoute(path, keep[i], keep[i+1]);
        list.appendChild(buildArrow(label));
      }
    }
  };

  // 経路詳細は judgeRoute が確定した経路(result.path)をそのまま描画する。
  // 総距離・経路詳細・ルート比較タブが単一のグラフ経路から導かれ、必ず一致する。
  let hasAnyPath = false;
  if (result.path && result.path.length >= 2) {
    renderFilteredPath(result.path);
    hasAnyPath = true;
  }

  if (!hasAnyPath) {
    const msg = document.createElement('div');
    msg.className = 'jct-seg-header';
    msg.textContent = '経路詳細を取得できませんでした';
    list.appendChild(msg);
  }

  wrap.hidden = false;
  wrap.open = true;
}

function calculateAllRoutes(entryIc, exitIc) {
  const localRoad = document.querySelector('#local-roads input:checked')?.value;
  const outerOptions = getOuterRouteOptions(entryIc);
  const routes = [];
  const graph = state.data.shutokoGraph;
  if (graph && !_routeDetailsAdj) _routeDetailsAdj = buildAdjacency(graph);

  const adj = rampAdjacency(_routeDetailsAdj, entryIc, exitIc);
  // judgeRoute は入口IC→出口ICの経路1本を求め path を返す。「都心経路」variant は
  // k-shortest path + 主要環状/幹線/外環の強制経由を集め、ノード共有率(Jaccard)で
  // 似すぎ候補を間引いた多様な経路を pathOverride で judgeRoute に通して生成する。
  const MAJOR_VIA = ['C1', 'C2', 'B', '1', '3', '5', '6', '7', 'gaikan'];
  const jaccardOf = (pa, pb) => {
    const a = new Set(pa), b = new Set(pb);
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  };

  const addRoute = (outerRoute) => {
    const base = judgeRoute({ outerRoute, entryIc, exitIc, roundTrip: true, localRoad }, state.data);
    if (base.unavailable) return;
    let variants = [{ result: base, vi: 0 }];

    if (base.path && base.path.length >= 2 && graph) {
      // 経路プール: base + k-shortest + 主要環状/幹線/外環の強制経由
      const pool = [{ km: base.totals.distanceKmOneway, path: base.path }];
      pool.push(...kShortestPaths(adj, entryIc.id, exitIc.id, 3));
      for (const mr of MAJOR_VIA) {
        const via = shortestPathVia(adj, graph, entryIc.id, exitIc.id, mr);
        if (via && via.path && via.path.length >= 2) pool.push(via);
      }
      // 重複除去（base を先頭に固定）
      const seen = new Set();
      const uniq = [];
      for (const p of pool) {
        const key = p.path.join('>');
        if (!seen.has(key)) { seen.add(key); uniq.push(p); }
      }
      // greedy多様性選択: base を先頭、残りは距離昇順で Jaccard<0.65 を最大4本。
      // base の1.8倍超の遠回りvariantは非現実的なので候補から除外する。
      const baseKm = uniq[0].km;
      const chosen = [uniq[0]];
      for (const p of uniq.slice(1).sort((a, b) => a.km - b.km)) {
        if (chosen.length >= 4) break;
        if (p.km > baseKm * 1.8) continue;
        if (chosen.every((c) => jaccardOf(c.path, p.path) < 0.65)) chosen.push(p);
      }
      if (chosen.length > 1) {
        variants = chosen.map((kp, i) => ({
          result: i === 0 ? base : judgeRoute(
            { outerRoute, entryIc, exitIc, roundTrip: true, localRoad, pathOverride: kp.path }, state.data),
          vi: i,
        }));
      }
    }

    for (const { result, vi } of variants) {
      if (result.unavailable) continue;
      const t = result.totals;
      routes.push({
        outerRoute, viaGaikan: false, variantIndex: vi,
        routeKey: `${outerRoute}|false|${vi}`,
        result,
        totalDist: t.distanceKmOneway,
        deduction: t.deductionKmOneway,
        netDist: t.distanceKmOneway - t.deductionKmOneway,
      });
    }
  };

  for (const outerRoute of outerOptions) {
    addRoute(outerRoute);
  }

  // 直線距離の4倍を超える候補は非現実的な大回り（例: 練馬IC→東京ICで横浜北西線
  // 経由が73km=直線の5倍）。base(variant0)が大回りの outerRoute は candidate名と
  // 実経路が乖離するため variant ごと除外。base が妥当でも個々の variant が大回り
  // なら、その variant のみ除外する。最低1件は残す。
  const straight = (entryIc.gps && exitIc.gps)
    ? haversineKm(entryIc.gps, exitIc.gps) : 0;
  if (routes.length > 1 && straight > 5) {
    const badOuter = new Set(
      routes.filter((r) => r.variantIndex === 0 && r.totalDist > straight * 4)
        .map((r) => r.outerRoute));
    const realistic = routes.filter(
      (r) => !badOuter.has(r.outerRoute) && r.totalDist <= straight * 4);
    if (realistic.length > 0) return realistic;
  }
  return routes;
}

function update() {
  refreshAnswerVisibility();
  const icById = (id) => state.data.ics.find(x => x.id === id);
  const entryIc = icById(state.selected.entryIcId);
  const exitIc  = icById(state.selected.exitIcId);
  if (!entryIc || !exitIc) return;

  const allRoutes = calculateAllRoutes(entryIc, exitIc);
  state.allRouteResults = allRoutes;
  const placeholder = document.getElementById('answer-placeholder');
  placeholder.textContent = '入口と出口を選ぶと控除距離が出ます';
  if (!allRoutes.length) {
    state.lastResult = null;
    placeholder.textContent = 'この方向で利用できる経路が見つかりません。出入口の向きを確認してください。';
    placeholder.hidden = false;
    for (const id of ['answer-body','route-comparison-section','route-path-section']) document.getElementById(id).hidden = true;
    return;
  }

  // 現在選択中の routeKey (outerRoute+variant) の結果を表示
  const current = allRoutes.find(r => r.routeKey === state.selected.routeKey)
    || allRoutes.find(r => r.outerRoute === state.selected.outerRoute)
    || allRoutes[0];
  state.selected.routeKey = current.routeKey;
  state.selected.outerRoute = current.outerRoute;
  state.lastResult = current.result;
  
  renderVerdict(current.result);
  renderBreakdown(current.result);
  renderRoutePath(current.result);
  renderRouteComparison(allRoutes);
  if (answerFlashReady) flashAnswer();   // 結果が更新されたことを一瞬の発光で知らせる
}

function renderRouteComparison(allRoutes) {
  const section = document.getElementById('route-comparison-section');
  const tabsContainer = document.getElementById('route-tabs');
  tabsContainer.innerHTML = '';

  if (allRoutes.length <= 1) {
    section.hidden = true;
    return;
  }

  section.hidden = false;

  // 各控除基準の基本経路を優先し、残りの枠に別経路を表示。
  const topRoutes = allRoutes
    .filter(r => r.totalDist > 0)
    .sort((a, b) => Number(!!a.variantIndex) - Number(!!b.variantIndex) || a.totalDist - b.totalDist)
    .slice(0, Math.max(6, allRoutes.filter(r => !r.variantIndex).length));

  // 現在選択中の routeKey が含まれていなければ、先頭を選択
  const hasCurrent = topRoutes.some(r => r.routeKey === state.selected.routeKey);
  if (!hasCurrent && topRoutes.length > 0) {
    state.selected.routeKey = topRoutes[0].routeKey;
    state.selected.outerRoute = topRoutes[0].outerRoute;
    state.selected.viaGaikan = topRoutes[0].viaGaikan;
    document.getElementById('sel-outer-route').value = topRoutes[0].outerRoute;
    document.getElementById('chk-via-gaikan').checked = topRoutes[0].viaGaikan;
  }

  topRoutes.forEach((route, index) => {
    const tab = document.createElement('button');
    const isActive = route.routeKey === state.selected.routeKey;
    tab.className = 'route-tab' + (isActive ? ' active' : '');
    tab.type = 'button';

    const label = state.data.routes.labels[route.outerRoute] || route.outerRoute;
    const gaikanLabel = route.viaGaikan ? '（外環経由）' : '';
    const variantLabel = route.variantIndex > 0 ? `・都心経路${route.variantIndex + 1}` : '';
    tab.innerHTML = `
      <div class="tab-title">${index + 1}. ${label}${gaikanLabel}${variantLabel}</div>
      <div class="tab-dist">総距離 ${route.totalDist.toFixed(1)}km</div>
      <div class="tab-ded">控除 ${route.deduction.toFixed(1)}km</div>
      <div class="tab-net">実質 ${route.netDist.toFixed(1)}km</div>
    `;

    tab.addEventListener('click', () => {
      state.selected.routeKey = route.routeKey;
      state.selected.outerRoute = route.outerRoute;
      state.selected.viaGaikan = route.viaGaikan;
      document.getElementById('sel-outer-route').value = route.outerRoute;
      document.getElementById('chk-via-gaikan').checked = route.viaGaikan;
      update();
    });

    tabsContainer.appendChild(tab);
  });
}

function renderVerdict(result) {
  const main = document.getElementById('badge-main');
  const ded  = document.getElementById('badge-deduction');
  const dist = document.getElementById('badge-distance');

  const { paySummary, deductionKmOneway, deductionKmRoundtrip,
          distanceKmOneway, distanceKmRoundtrip } = result.totals;

  main.className = 'badge-main';
  if (paySummary === 'all_company') { main.classList.add('company'); main.textContent = '🟢 全区間 会社負担'; }
  else if (paySummary === 'all_self') { main.classList.add('self'); main.textContent = '⚫ 全区間 自己負担'; }
  else { main.classList.add('mixed'); main.textContent = '🔵 区間混在（内訳で確認）'; }

  const deductionSegments = result.segments.filter(s => s.deductionKm > 0 && s.pay === 'company');
  const clean = (n) => n?.replace(/（[^）]*）/g, '').trim() ?? '';
  const deductionRanges = deductionSegments
    .map(s => s.fromName && s.toName ? `${clean(s.fromName)}〜${clean(s.toName)}` : s.name)
    .join('、');

  ded.textContent  = `🛣 控除距離: 片道 ${deductionKmOneway.toFixed(1)}km / 往復 ${deductionKmRoundtrip.toFixed(1)}km${deductionRanges ? ` (${deductionRanges})` : ''}`;
  dist.textContent = `📏 総走行距離（目安）: 片道 ${distanceKmOneway.toFixed(1)}km / 往復 ${distanceKmRoundtrip.toFixed(1)}km`;

  const notesEl = document.getElementById('route-notes');
  const notes = result.totals.notes || [];
  if (notes.length > 0) {
    notesEl.hidden = false;
    notesEl.innerHTML = notes.map((n) => `<div class="note-item">⚠️ ${n}</div>`).join('');
  } else {
    notesEl.hidden = true;
    notesEl.innerHTML = '';
  }
}

function renderBreakdown(result) {
  const ul = document.getElementById('segment-breakdown');
  ul.innerHTML = '';
  for (const seg of result.segments) {
    const li = document.createElement('li');
    const emoji = seg.pay === 'company' ? '🟢' : '⚫';
    const pay = seg.pay === 'company' ? '会社負担' : '自己負担';
    const clean = (n) => n?.replace(/（[^）]*）/g, '').trim() ?? '';
    const range = seg.fromName && seg.toName ? ` (${clean(seg.fromName)}〜${clean(seg.toName)})` : '';
    li.textContent = `${emoji} ${seg.name}${range} — ${pay} / 走行距離 ${seg.distanceKm.toFixed(1)}km / 控除距離 ${seg.deductionKm.toFixed(1)}km`;
    ul.appendChild(li);
  }
}

init().catch(err => {
  const banner = document.createElement('div');
  banner.className = 'error-banner';
  banner.textContent = 'データの読み込みに失敗しました。ページを再読み込みしてください。';
  document.body.prepend(banner);
  console.error(err);
});
