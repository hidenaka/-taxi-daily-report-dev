// Firebase Auth - ログインIDとパスワードによる認証
import { auth, db } from './firebase-init.js';
import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { DEFAULT_CONFIG } from './default-config.js';
import { buildNewUserDoc } from './user-doc.js';
import { clearSubCache } from './sub-cache.js';
import { clearDataCaches } from './drive-cache.js';
import { loadInviteSlug, loadReferrer } from './invite-url.js';
import { buildLoginRedirectUrl } from './login-routing.js';
import { SAMPLE_GUEST_USER_ID } from './auth-state.js';

let loginRedirect = null;
let userIdOverride = null;

// ダミーメールドメイン
const DUMMY_EMAIL_DOMAIN = 'taxi.local';

function getDummyEmail(userId) {
  return `${userId}@${DUMMY_EMAIL_DOMAIN}`;
}

function getUserIdFromEmail(email) {
  if (!email || !email.endsWith(`@${DUMMY_EMAIL_DOMAIN}`)) return null;
  return email.split('@')[0];
}

const USER_ID_RE = /^[a-z0-9][a-z0-9_]*$/;

// Firebase の永続セッション復元を待ってから、このページで使えるアカウントを確認する。
export async function initAuth() {
  await auth.authStateReady();
  let user = getCurrentUser();
  if (!user && !auth.currentUser) {
    const storedId = localStorage.getItem('taxi_user_id');
    if (storedId && storedId !== SAMPLE_GUEST_USER_ID && USER_ID_RE.test(storedId)) {
      // 一部の端末でセッション復元が遅れるため、以前のIDが残る場合だけ最大2秒待つ。
      user = await new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timeout);
          unsubscribe();
          resolve(getCurrentUser());
        };
        const timeout = setTimeout(finish, 2000);
        const unsubscribe = onAuthStateChanged(auth, () => {
          if (getCurrentUser()) finish();
        });
      });
    }
  }
  if (user) localStorage.setItem('taxi_user_id', getUserIdFromEmail(user.email));
  return user;
}

function redirectToLogin(url) {
  if (document.body) document.body.style.visibility = 'hidden';
  location.replace(url);
}

// ログインが必要な画面の入り口で呼ぶ。招待リンクは登録画面を指定できる。
export async function requireLogin(redirect = buildLoginRedirectUrl(location)) {
  const user = await initAuth();
  if (!user) {
    redirectToLogin(redirect);
    return null;
  }
  loginRedirect = buildLoginRedirectUrl(location);
  return user;
}

// メール認証でログイン
export async function loginWithUserId(userId, password) {
  const email = getDummyEmail(userId);
  try {
    const result = await signInWithEmailAndPassword(auth, email, password);
    clearViewAs();
    localStorage.setItem('taxi_user_id', userId);
    return { success: true, user: result.user };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// 新規ユーザー作成（管理者用）
export async function createUserWithCredentials(userId, password) {
  const email = getDummyEmail(userId);
  try {
    const result = await createUserWithEmailAndPassword(auth, email, password);
    // users/{uid} を先に作成（myUserId() が機能するために必須）
    // これがないと Firestore Rules で userConfigs/{userId} への書き込みが拒否される
    await setDoc(doc(db, 'users', result.user.uid), buildNewUserDoc({
      userId,
      companyId: localStorage.getItem('taxi_pending_company') || null,
      referredBy: loadReferrer(localStorage),
    }));
    // userConfigsに初期設定を作成（DEFAULT_CONFIGをベースに）
    const defaultConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    await setDoc(doc(db, 'userConfigs', userId), defaultConfig);
    return { success: true, user: result.user };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// セルフサービス新規登録: ユーザーが選んだログインID＋パスワードで新規アカウントを作成する。
// 成功すると新規アカウントでログイン状態になる。
//
// 完全招待制（decisions 6）: localStorage に有効な招待 slug (`taxi_pending_company`) が
// 無い場合は signup を拒否する。UI 側 (login.html) でも事前にガードしているが、ここでも
// 二重に防御（フォーム JS をバイパスして直接呼ばれるケース）。
export async function signUp(userId, password) {
  if (!loadInviteSlug(localStorage)) {
    return { success: false, error: '新規登録には招待URLが必要です。会社/組合から配布された招待URL経由でアクセスしてください。' };
  }
  if (!USER_ID_RE.test(userId)) {
    return { success: false, error: 'ログインIDは半角英小文字または数字で始め、英小文字・数字・_ のみ使えます' };
  }
  if (userId.length < 3 || userId.length > 30) {
    return { success: false, error: 'ログインIDは3〜30文字にしてください' };
  }
  if (!password || password.length < 8) {
    return { success: false, error: 'パスワードは8文字以上にしてください' };
  }
  const result = await createUserWithCredentials(userId, password);
  if (!result.success) {
    let msg = result.error || '登録に失敗しました';
    if (/email-already-in-use/.test(msg)) {
      msg = 'このログインIDは既に使われています。別のIDをお試しください';
    } else if (/weak-password/.test(msg)) {
      msg = 'パスワードは8文字以上にしてください';
    }
    return { success: false, error: msg };
  }
  clearViewAs();
  localStorage.setItem('taxi_user_id', userId);
  clearSubCache();
  // user を返す。login.html の登録ハンドラが r.user.getIdToken() で招待登録の
  // admin 通知(postSignupNotify)に使う。返さないと r.user が undefined になり
  // getIdToken() で例外→通知が静かにスキップされる（登録は成功するのにメールだけ
  // 来ない不具合の真因）。
  return { success: true, user: result.user };
}

// ログアウト
export async function logout() {
  loginRedirect = null; // 明示ログアウト時の遷移は呼び出し元で行う
  await signOut(auth);
  userIdOverride = null;
  localStorage.removeItem('taxi_user_id');
  clearViewAs();
  clearSubCache();
  // 端末に前ユーザーの日報/設定キャッシュを残さない（アカウント切替時のデータ漏れ/誤表示防止）。
  try { clearDataCaches(localStorage); } catch (e) { /* best-effort */ }
}

// ===== 管理者の「閲覧（view-as）」=====
// admin が他ユーザーのデータを閲覧/編集する仕組み。旧実装は「ログアウト→匿名→users doc の
// userId を対象に書き換え(なりすまし)」だったが、これは①userId重複doc を量産し②本人が書ける
// users.userId をアクセス権の根拠にする穴を使っていた。新実装は admin の認証を保ったまま
// taxi_view_as に対象 userId を置くだけ。データ読取は Firestore ルールの isAdmin() が許可する
// （= adminUids に uid がある人だけ実際に読める。非adminが set しても rules に弾かれるので無害）。
const VIEW_AS_KEY = 'taxi_view_as';

export function getViewAsUserId() {
  try {
    const v = localStorage.getItem(VIEW_AS_KEY);
    return (v && USER_ID_RE.test(v)) ? v : null;
  } catch (_) { return null; }
}

export function setViewAs(userId) {
  if (!USER_ID_RE.test(userId)) throw new Error('Invalid user ID format');
  localStorage.setItem(VIEW_AS_KEY, userId);
  clearSubCache();
  try { clearDataCaches(localStorage); } catch (_) { /* best-effort */ }
}

export function clearViewAs() {
  try { localStorage.removeItem(VIEW_AS_KEY); } catch (_) { /* noop */ }
  clearSubCache();
  try { clearDataCaches(localStorage); } catch (_) { /* best-effort */ }
}

// Get current user ID
// view-as 中は対象 userId を返す（全データ操作が対象ユーザーを向く）。それ以外は本人の userId。
// view-as は admin のなりすまし書込みを伴わない＝users doc は本人のまま。実アクセス可否は
// ルールの isAdmin() が担保する。
export function getUserId() {
  const user = getCurrentUser();
  if (!user) return null;
  return getViewAsUserId()
    || (userIdOverride?.uid === user.uid ? userIdOverride.userId : getUserIdFromEmail(user.email));
}

// Set custom user ID
export async function setUserId(newId) {
  const user = getCurrentUser();
  if (!user) throw new Error('Not authenticated');
  if (!USER_ID_RE.test(newId)) throw new Error('Invalid user ID format');
  
  await setDoc(doc(db, 'users', user.uid), {
    userId: newId,
    updatedAt: new Date().toISOString()
  }, { merge: true });
  userIdOverride = { uid: user.uid, userId: newId };
  localStorage.setItem('taxi_user_id', newId);
  clearSubCache(); // アカウント切替: 前ユーザーのサブスク状態を破棄
  return true;
}

// Check if user is authenticated
export function isAuthenticated() {
  return !!getCurrentUser();
}

// Get current user object
export function getCurrentUser() {
  const user = auth.currentUser;
  return user && !user.isAnonymous && getUserIdFromEmail(user.email) ? user : null;
}

// Check if email auth (not anonymous)
export function isEmailAuth() {
  return isAuthenticated();
}

// ============================================================
// アカウント活動記録 + 失効チェック（全画面共通フック）
// ============================================================

import { isAccountActive } from './access-control.js';

const ACTIVITY_LS_KEY = 'cabis_last_recorded_activity';

/** 1日1回だけ users/{uid}.lastActivityAt を更新。
 *  localStorage で 'YYYY-MM-DD' キーをチェックして重複書き込みを防ぐ。 */
export async function recordActivityThrottled(uid, _db = db) {
  if (!uid || !_db) return;
  const todayKey = new Date().toISOString().slice(0, 10);
  if (localStorage.getItem(ACTIVITY_LS_KEY) === todayKey) return;
  try {
    await updateDoc(doc(_db, 'users', uid), {
      lastActivityAt: serverTimestamp()
    });
    localStorage.setItem(ACTIVITY_LS_KEY, todayKey);
  } catch (e) {
    console.warn('[activity] recordActivityThrottled failed:', e.message);
  }
}

/** users/{uid} doc を取得して isAccountActive 判定、false なら signOut + アラート。
 *  戻り値: アカウントが有効か（true/false）。 */
export async function enforceAccountActive(uid, _db = db, _auth = auth) {
  if (!uid || !_db) return true;
  try {
    const snap = await getDoc(doc(_db, 'users', uid));
    const user = snap.exists() ? snap.data() : null;
    if (!isAccountActive(user)) {
      await _auth.signOut();
      alert('このアカウントは現在使えなくなっています。会社の管理者にお問い合わせください。');
      return false;
    }
  } catch (e) {
    console.warn('[account] enforceAccountActive failed:', e.message);
  }
  return true;
}

// アカウントの活動記録・失効チェック。利用中に認証が失われたらログイン画面に戻す。
onAuthStateChanged(auth, async () => {
  const user = getCurrentUser();
  if (!user) {
    userIdOverride = null;
    if (loginRedirect) {
      const url = loginRedirect;
      loginRedirect = null;
      redirectToLogin(url);
    }
    return;
  }
  await recordActivityThrottled(user.uid);
  await enforceAccountActive(user.uid);
});

// 認証が必要なデータ操作は、ログイン済みユーザーがいなければここで中止する。
export async function waitForAuth() {
  const user = getCurrentUser() || await initAuth();
  if (!user) throw new Error('Login required');
  return user;
}
