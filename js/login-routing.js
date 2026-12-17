// Only app-relative pages may be used as a post-login destination.
export function getPostLoginPath(value = '') {
  const path = value.split(/[?#]/, 1)[0];
  return /^(?:tools\/)?[a-z0-9_-]+\.html$/i.test(path) ? value : 'index.html';
}

export function buildLoginRedirectUrl({ pathname, search, hash }) {
  const tool = pathname.match(/\/tools\/([^/]*)$/);
  const page = tool ? `tools/${tool[1] || 'index.html'}` : pathname.split('/').pop() || 'index.html';
  const next = getPostLoginPath(page + search + hash);
  const login = tool ? '../login.html' : 'login.html';
  if (next === 'index.html') return login;
  return `${login}?${new URLSearchParams({ next })}`;
}
