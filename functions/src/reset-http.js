import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { ResetError } from './password-reset.js';

const page = readFileSync(new URL('./reset-page.html', import.meta.url), 'utf8');

export async function handleReset(req, res, service, projectId) {
  res.set('Cache-Control', 'private, no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  if (req.method === 'GET') {
    const nonce = randomBytes(18).toString('base64');
    res.set('Content-Security-Policy', [
      "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
      "form-action 'none'", "connect-src 'self'",
      "script-src 'nonce-" + nonce + "'", "style-src 'nonce-" + nonce + "'",
    ].join('; '));
    const login = projectId === 'taxi-dailydata'
      ? 'https://app.taxicabis.com/login.html'
      : 'https://hidenaka.github.io/-taxi-daily-report-dev/login.html';
    return res.type('html').send(page.replaceAll('__NONCE__', nonce).replace('__LOGIN__', login));
  }
  if (req.method !== 'POST') return res.sendStatus(405);
  if (!req.is('application/json') || req.rawBody.length > 4096) {
    return res.status(400).json({ error: 'リクエストの形式が正しくありません。' });
  }
  const { action, userId, verified, token, password } = req.body || {};
  try {
    if (action === 'issue') {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
      if (!bearer) throw new ResetError(401, '管理者としてログインしてください。');
      return res.json(await service.issue(bearer[1], userId, verified));
    }
    if (action === 'complete') {
      await service.complete(token, password);
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: '操作を確認してください。' });
  } catch (error) {
    if (error instanceof ResetError) return res.status(error.status).json({ error: error.message });
    // Avoid logging account identifiers, password input or reset secrets.
    console.error('Cabis reset failed', error.code || 'internal');
    return res.status(500).json({ error: '処理を完了できませんでした。時間をおいてお試しください。' });
  }
}
