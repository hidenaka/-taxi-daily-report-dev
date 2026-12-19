import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const lifetime = 24 * 60 * 60 * 1000;
const digest = value => createHash('sha256').update(value).digest('base64url');

export class ResetError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function invalidLink() {
  return new ResetError(410, 'このリンクは無効、使用済み、または期限切れです。管理者に再発行を依頼してください。');
}

function isMember(account, userId) {
  return !account.disabled && account.email?.toLowerCase() === userId + '@taxi.local'
    && account.providerData.some(provider => provider.providerId === 'password');
}

async function checkPermissions(tx, db, issuer, account, userId) {
  const [admin, targetAdmin, registered] = await Promise.all([
    tx.get(db.doc('adminUids/' + issuer)),
    tx.get(db.doc('adminUids/' + account.uid)),
    tx.get(db.doc('users/' + account.uid)),
  ]);
  if (!admin.exists || targetAdmin.exists) {
    throw new ResetError(403, '管理者が一般ユーザーに対してのみ発行できます。');
  }
  const user = registered.data();
  if (!user || user.isAnonymous || user.active === false || user.userId?.toLowerCase() !== userId) {
    throw new ResetError(404, '対象アカウントの登録状態を確認してください。');
  }
}

export function createResetService({ auth, db, now = Date.now }) {
  async function issue(idToken, input, verified) {
    let operator;
    try {
      operator = await auth.verifyIdToken(idToken, true);
    } catch {
      throw new ResetError(401, '管理者として再ログインしてください。');
    }
    if (operator.firebase?.sign_in_provider !== 'password' ||
        !(await db.doc('adminUids/' + operator.uid).get()).exists) {
      throw new ResetError(403, '管理者権限が必要です。');
    }
    const userId = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_]{0,63}$/.test(userId) || ['admin', 'user_sample'].includes(userId) || verified !== true) {
      throw new ResetError(400, 'ログインIDと本人確認のチェックを確認してください。');
    }
    let account;
    try {
      account = await auth.getUserByEmail(userId + '@taxi.local');
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
    }
    if (!account || !isMember(account, userId)) {
      throw new ResetError(404, '有効なパスワード登録が見つかりません。');
    }

    // One slot per Auth UID. Reissue replaces the previous digest atomically.
    const slot = digest(account.uid);
    const ref = db.doc('passwordResets/' + slot);
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = await db.runTransaction(async tx => {
      await checkPermissions(tx, db, operator.uid, account, userId);
      const previous = (await tx.get(ref)).data();
      const issuedAt = now();
      if (previous?.busyUntil > issuedAt) {
        throw new ResetError(409, 'パスワード変更処理中です。1分後に再度お試しください。');
      }
      const expiresAt = issuedAt + lifetime;
      tx.set(ref, {
        uid: account.uid, userId, issuedBy: operator.uid, issuedAt, expiresAt,
        digest: digest(secret), validAfter: account.tokensValidAfterTime || null,
      });
      return expiresAt;
    });
    return { token: slot + '.' + secret, expiresAt, userId };
  }

  async function complete(token, password) {
    if (typeof token !== 'string' || !/^[\w-]{43}\.[\w-]{43}$/.test(token)) throw invalidLink();
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new ResetError(400, 'パスワードは8〜128文字で入力してください。');
    }
    const [slot, secret] = token.split('.');
    const ref = db.doc('passwordResets/' + slot);
    const hash = digest(secret);
    // Firestore can retry the callback. Never change Auth credentials inside it.
    const uid = await db.runTransaction(async tx => {
      const record = (await tx.get(ref)).data();
      if (!record?.digest || record.expiresAt <= now() ||
          !timingSafeEqual(Buffer.from(record.digest), Buffer.from(hash))) throw invalidLink();
      const account = await auth.getUser(record.uid);
      if (!isMember(account, record.userId) ||
          (account.tokensValidAfterTime || null) !== record.validAfter) throw invalidLink();
      await checkPermissions(tx, db, record.issuedBy, account, record.userId);
      const consumedAt = now();
      if (record.expiresAt <= consumedAt) throw invalidLink();
      // Fail closed on an ambiguous Auth response. A new link can be issued after the request timeout.
      tx.set(ref, { consumedAt, busyUntil: consumedAt + 60000 });
      return record.uid;
    });
    try {
      await auth.updateUser(uid, { password });
    } catch {
      throw new ResetError(503, '変更の完了を確認できません。新しいパスワードでログインできない場合は再発行を依頼してください。');
    }
  }
  return { issue, complete };
}
