// The recovery URL stays in this page's memory until cleared or signed out.
export function setupPasswordReset(auth) {
  const form = document.getElementById('resetIssue');
  const input = document.getElementById('resetUser');
  const verified = document.getElementById('resetVerified');
  const issue = document.getElementById('issueLink');
  const status = document.getElementById('resetStatus');
  const result = document.getElementById('resetResult');
  const info = document.getElementById('resetInfo');
  const manual = document.getElementById('resetManual');
  const share = document.getElementById('shareLink');
  const endpoint = 'https://us-central1-' + auth.app.options.projectId + '.cloudfunctions.net/cabisPasswordReset';
  let link = '';
  let expiresAt = 0;
  let issuedBy = null;
  let generation = 0;

  function clearLink() {
    generation++;
    link = '';
    issuedBy = null;
    result.hidden = true;
    manual.hidden = true;
    manual.value = '';
    info.textContent = '';
    status.textContent = '';
    verified.checked = false;
  }
  function clearForm() {
    form.reset();
    clearLink();
  }
  function canShare() {
    if (link && issuedBy === auth.currentUser?.uid && expiresAt > Date.now()) return true;
    clearLink();
    status.textContent = 'リンクを発行し直してください。';
    return false;
  }
  input.addEventListener('input', clearLink);
  window.addEventListener('pagehide', clearForm);
  document.getElementById('logoutBtn').addEventListener('click', clearForm);
  document.getElementById('clearLink').addEventListener('click', clearForm);
  share.hidden = !navigator.share;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const user = auth.currentUser;
    const userId = input.value.trim().toLowerCase();
    if (!user || issue.disabled) return;
    if (!verified.checked || !/^[a-z0-9][a-z0-9_]{0,63}$/.test(userId)) {
      status.textContent = 'ログインIDと本人確認のチェックを確認してください。';
      return;
    }
    if (!confirm('「' + userId + '」の再設定リンクを発行しますか？ 前に発行したCabisのリンクは失効します。')) return;
    clearLink();
    const request = generation;
    input.disabled = verified.disabled = issue.disabled = true;
    status.textContent = '発行しています…';
    try {
      const idToken = await user.getIdToken();
      if (request !== generation || user.uid !== auth.currentUser?.uid) return;
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + idToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'issue', userId, verified: true }),
      });
      const data = await response.json();
      if (request !== generation || user.uid !== auth.currentUser?.uid) return;
      if (!response.ok) {
        status.textContent = data.error || '発行できませんでした。';
        return;
      }
      if (data.userId !== userId || !Number.isFinite(data.expiresAt) ||
          !/^[\w-]{43}\.[\w-]{43}$/.test(data.token)) throw new Error('Invalid response');
      issuedBy = user.uid;
      expiresAt = data.expiresAt;
      link = endpoint + '#' + data.token;
      const time = new Date(expiresAt).toLocaleString('ja-JP', {
        timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      });
      info.textContent = userId + ' 用　' + time + ' まで（日本時間）';
      result.hidden = false;
      status.textContent = '発行しました。確認済みのご本人だけにお渡しください。';
    } catch {
      if (request === generation) status.textContent = '通信を確認し、もう一度発行してください。';
    } finally {
      input.disabled = verified.disabled = issue.disabled = false;
    }
  });
  document.getElementById('copyLink').addEventListener('click', async () => {
    if (!canShare()) return;
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = '再設定リンクをコピーしました。';
    } catch {
      manual.value = link;
      manual.hidden = false;
      manual.focus();
      manual.select();
      status.textContent = '下のリンクを長押ししてコピーしてください。';
    }
  });
  share.addEventListener('click', async () => {
    if (!canShare()) return;
    try {
      await navigator.share({ title: 'Cabis パスワード再設定', url: link });
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = '「コピー」からリンクをお渡しください。';
    }
  });
}
