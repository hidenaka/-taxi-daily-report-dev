// js/access-control.js — 課金状態に応じた機能アクセス制御(純関数)

import { readSubCache, clearSubCache, isSubCacheFresh } from './sub-cache.js';

export const FEATURES = ['core', 'analysis', 'export'];

// ============================================================
// 課金の凍結（2026-10-24〜）
// 課金で使える機能を分ける仕組みは、いまは凍結している。dev（開発用の公開先）と手元の確認用サーバーでは、
// 課金の確かめをせず、ログイン済みのユーザーはすべての機能を使える。
// 本番（app.taxicabis.com）は、これまでどおり確かめる。凍結をやめるときは BILLING_FROZEN_HOSTS を空にする。
// 下の canAccess / enforceAccess の中身はそのまま残してある。
// ============================================================
const BILLING_FROZEN_HOSTS = [
  { host: 'hidenaka.github.io', path: '/-taxi-daily-report-dev' },
  { host: 'localhost' }, { host: '127.0.0.1' }, { host: '[::1]' },
];

/** この場所では課金の確かめをしないか（純関数。テスト用に host と path を渡せる） */
export function isBillingFrozen(host = globalThis.location?.hostname, path = globalThis.location?.pathname) {
  if (!host) return false;
  return BILLING_FROZEN_HOSTS.some((h) => h.host === host && (!h.path || String(path || '').startsWith(h.path)));
}
// プラン階層（営業日報明細が紙で出ない会社向け 700円シンプルプラン）
// - 'full': 既存挙動・全機能（営業サポート/分析/エクスポート）。通常1,000円
// - 'simple': core のみ。analysis/export は利用不可（700円プラン）
export const PLAN_TIERS = ['full', 'simple'];

export function isValidFeature(feature) {
  return FEATURES.includes(feature);
}

// プラン取得：sub.plan が無い場合は 'full' default（既存ユーザー互換）
export function getPlanTier(sub) {
  if (sub && PLAN_TIERS.includes(sub.plan)) return sub.plan;
  return 'full';
}

// canAccess: feature と subscription を受け取り、アクセス可否を返す
// sub: subscriptions/{userId} ドキュメントの値、または未申込時は null
export function canAccess(feature, sub) {
  if (!isValidFeature(feature)) return false;
  if (isBillingFrozen()) return true;   // 課金の凍結中（dev・手元）は誰でも使える
  if (!sub) return false;

  // 課金状態の判定
  const statusOk = (() => {
    switch (sub.status) {
      case 'trial':
      case 'active':
        return true;
      case 'past_due':
        // 支払い遅延: core は維持(閲覧/編集)、分析・エクスポートは制限
        return feature === 'core';
      case 'pending':
      case 'canceled':
      case 'unpaid':
      default:
        return false;
    }
  })();
  if (!statusOk) return false;

  // プラン階層の判定（status OK が前提）
  const tier = getPlanTier(sub);
  if (tier === 'simple') {
    // シンプルプランは core のみ（給与計算・カレンダー・ツール群）。analysis/export 不可
    return feature === 'core';
  }
  // 'full' は status が OK なら全機能可
  return true;
}

// 制限理由の細分化：シンプルプランで analysis を踏んだケースを区別する
// 戻り値: 'subscribe' | 'simple-plan' | 'restricted' | null
export function getAccessDenialReason(feature, sub) {
  if (!sub) return 'subscribe';
  if (canAccess(feature, sub)) return null;
  const tier = getPlanTier(sub);
  if (tier === 'simple' && feature !== 'core') return 'simple-plan';
  return 'restricted';
}

// getRestrictionReason: UI 表示用の理由文言。アクセス可能なら null
export function getRestrictionReason(sub) {
  if (!sub) return 'お申し込みが必要です';
  switch (sub.status) {
    case 'pending':
      return 'お支払い手続きを完了してください';
    case 'past_due':
      return 'お支払いに問題があります。決済情報をご確認ください';
    case 'canceled':
      return '退会済みです';
    case 'unpaid':
      return '未払いのため利用できません';
    case 'trial':
    case 'active':
      return null;
    default:
      return 'ご利用いただけません';
  }
}

// ============================================================
// アカウント有効性判定（退職者・長期無活動ブロック）
// ============================================================

const INACTIVE_DAYS = 90;
const DAY_MS = 86400 * 1000;

/** ユーザーアカウントが有効か判定。
 *  user: users/{uid} doc の値、または null。
 *  - active === false の時のみ無効。
 *  - lastActivityAt が INACTIVE_DAYS 日以上前なら無効。
 *  - その他（true/undefined/null user）は有効扱い（後方互換）。
 *  - now: 判定基準時刻（テスト用に依存注入可、デフォルト Date.now()）。 */
export function isAccountActive(user, now = Date.now()) {
  if (user && user.active === false) return false;
  if (user && user.lastActivityAt) {
    const last = user.lastActivityAt.toMillis ? user.lastActivityAt.toMillis() : user.lastActivityAt;
    if (now - last > INACTIVE_DAYS * DAY_MS) return false;
  }
  return true;
}

// ============================================================
// アダプタ(副作用あり、テスト対象外)
// ============================================================

// 認証判定中、UIを操作できないようにする(visibility + pointer-events)。
// 判定がasyncなので、その間ユーザーが素早くタップして使えてしまうのを防ぐ。
function hideUntilCheck() {
  if (!document.body) return;
  document.body.style.visibility = 'hidden';
  document.body.style.pointerEvents = 'none';
}

function revealAfterCheck() {
  if (!document.body) return;
  // inline style で 'visible'/'auto' を強制設定。
  // 単に '' にすると <head> の <style>body{visibility:hidden}</style> が依然オーバーライドしてしまう。
  document.body.style.visibility = 'visible';
  document.body.style.pointerEvents = 'auto';
  document.getElementById('cabisStartup')?.remove();
}

// バックグラウンド再検証で失効を検出した時、現ページ上部に告知バナーを出す。
// 作業中の突然のリダイレクトを避け、次のページ遷移で確実に弾く（キャッシュは破棄済み）。
function showRevalidationBanner(redirectUrl) {
  if (!document.body || document.getElementById('access-revalidation-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'access-revalidation-banner';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;'
    + 'background:#c0392b;color:#fff;padding:10px 14px;font-size:13px;'
    + 'text-align:center;line-height:1.5;';
  bar.innerHTML = 'ご利用状態が変わりました。続行するにはお手続きが必要です　'
    + `<a href="${redirectUrl}" style="color:#fff;font-weight:bold;">お手続きへ</a>`;
  document.body.prepend(bar);
}

// 楽観表示の裏で最新のサブスク状態を取り直し、失効していれば是正する。
function revalidateInBackground(feature, redirectUrl) {
  import('./subscription-state.js')
    .then(({ getSubscription }) => getSubscription()) // 成功時にキャッシュも更新される
    .then((sub) => {
      if (!canAccess(feature, sub)) {
        clearSubCache(); // 次の遷移で確実にブロッキング検証＝リダイレクトされる
        showRevalidationBanner(redirectUrl);
      }
    })
    .catch((e) => {
      // 再検証失敗（オフライン等）はキャッシュ表示のまま据え置く（即追い出さない）
      console.warn('enforceAccess: background revalidation failed', e);
    });
}

// 制限理由を redirect URL の query に乗せる純関数（テスト容易化）。
// 'subscribe' は無印（既存挙動互換）、'simple-plan' は ?reason=simple-plan を付ける。
export function buildRedirectUrl(baseUrl, reason) {
  if (!reason || reason === 'subscribe') return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}reason=${encodeURIComponent(reason)}`;
}

// 各ページの先頭で呼ぶ。アクセス不可なら subscribe.html にリダイレクト。
// 戻り値: アクセス可なら true、リダイレクトした場合は false (このあとの処理は止めるべき)
//
// ログイン確認後、課金のキャッシュが使える場合は表示してバックグラウンドで再検証する。
export async function enforceAccess(feature, options = {}) {
  hideUntilCheck();
  const { requireLogin, getUserId } = await import('./firebase-auth.js');
  if (!(await requireLogin())) return false;

  // 開発・ローカル環境では課金チェックを省略する。
  if (isBillingFrozen()) { revealAfterCheck(); return true; }
  const baseRedirectUrl = options.redirect || 'subscribe.html';

  // --- セッションキャッシュ判定 ---
  const cached = readSubCache();
  if (isSubCacheFresh(cached, Date.now()) && cached.userId === getUserId()) {
    if (canAccess(feature, cached.sub)) {
      revealAfterCheck();
      revalidateInBackground(feature, baseRedirectUrl);
      return true;
    }
    const reason = getAccessDenialReason(feature, cached.sub);
    location.replace(buildRedirectUrl(baseRedirectUrl, reason));
    return false;
  }

  // --- キャッシュミス（無し/期限切れ/userId不一致）: ブロッキング検証 ---
  const { getSubscription } = await import('./subscription-state.js');
  let sub = null;
  try {
    sub = await getSubscription(); // 内部でキャッシュも更新される
  } catch (e) {
    console.error('enforceAccess: failed to load subscription', e);
    // A failed connection is not evidence of an expired subscription.
    const panel = document.getElementById('cabisStartup');
    if (panel && (navigator.onLine === false || ['unavailable', 'deadline-exceeded'].includes(e?.code))) {
      panel.dispatchEvent(new Event('startup-error'));
      return false;
    }
    // 取得失敗時は安全側に倒してリダイレクト(body は隠したまま)
    location.replace(baseRedirectUrl);
    return false;
  }
  if (!canAccess(feature, sub)) {
    // 不可: 隠したままリダイレクト（理由付き）
    const reason = getAccessDenialReason(feature, sub);
    location.replace(buildRedirectUrl(baseRedirectUrl, reason));
    return false;
  }
  // 可: body を表示
  revealAfterCheck();
  return true;
}
