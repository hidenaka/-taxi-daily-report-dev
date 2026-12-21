// Independent of Firebase and module loading. The button in the HTML also
// works if this enhancement never arrives. Never reload an active form.
(() => {
  const scriptUrl = document.currentScript.src;
  const started = performance.now();
  const observer = new MutationObserver(attach);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  attach();

  function attach() {
    const panel = document.getElementById('cabisStartup');
    if (!panel) {
      if (document.readyState !== 'loading' || document.body?.style.visibility === 'visible') observer.disconnect();
      return;
    }
    const text = panel.querySelector('span');
    const button = panel.querySelector('button');
    if (!text || !button) return;
    observer.disconnect();
    panel.style.cssText += ';position:fixed;inset:0;z-index:2147483646;background:#f5f7fa;color:#17293d;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:24px;overflow:auto;font:16px/1.6 system-ui,sans-serif;text-align:center';
    const brand = document.createElement('strong');
    brand.textContent = 'Cabis';
    brand.style.cssText = 'color:#0066cc;font-size:28px;letter-spacing:-.03em;margin-bottom:18px';
    panel.prepend(brand);
    const note = document.createElement('p');
    note.style.cssText = 'margin:6px 0 20px;color:#506177;max-width:23em;font-size:14px;line-height:1.65';
    text.after(note);
    text.style.cssText = 'font-size:18px;font-weight:650';
    button.style.cssText = 'background:#0066cc;color:white;border:0;border-radius:10px;font:600 16px system-ui,sans-serif;width:min(100%,260px);min-height:48px;cursor:pointer';
    const home = document.createElement('a');
    const root = new URL('../', scriptUrl);
    home.href = new URL('index.html', root).href;
    home.textContent = 'ホームに戻る';
    home.style.cssText = 'display:block;color:#075aa8;font-size:15px;line-height:48px;margin-top:8px;text-decoration:underline';
    if (![root.pathname, root.pathname + 'index.html'].includes(location.pathname)) panel.append(home);

    let offline = !navigator.onLine;
    let slow = false;
    let failed = false;
    function render() {
      const retry = offline || slow || failed;
      text.textContent = offline ? 'オフラインです' : failed ? '接続できませんでした' :
        slow ? '通信に時間がかかっています' : '読み込み中…';
      note.textContent = offline ? '通信が戻ったら再読み込みしてください。' :
        failed ? '通信環境を確認して、もう一度お試しください。' :
        slow ? 'このまま待つか、再読み込みしてください。' : '';
      button.style.display = retry ? 'block' : 'none';
      home.style.display = retry ? 'block' : 'none';
    }
    const onOffline = () => { offline = true; render(); };
    const onOnline = () => { offline = false; slow = true; render(); };
    const onError = () => { failed = true; render(); };
    const timer = setTimeout(() => {
      slow = true;
      render();
      // A pending stylesheet can block the first paint and inline scripts.
      // Let the retry UI paint, then apply the sheet when it actually arrives.
      for (const sheet of document.querySelectorAll('link[rel="stylesheet"]')) {
        if (sheet.sheet || sheet.media) continue;
        sheet.addEventListener('load', () => { sheet.media = 'all'; }, {once:true});
        sheet.media = 'print';
      }
    }, Math.max(0, 3500 - (performance.now() - started)));
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    panel.addEventListener('startup-error', onError);
    render();

    const cleanup = new MutationObserver(() => {
      if (document.body.style.visibility === 'visible') panel.remove();
      if (panel.isConnected) return;
      clearTimeout(timer);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      cleanup.disconnect();
    });
    cleanup.observe(document.body, {attributes:true, attributeFilter:['style'], childList:true});
    if (document.body.style.visibility === 'visible') panel.remove();
  }
})();
