// Minimal history-API router.
// The SPA is served from a sub-path (e.g. /app), so every pushed URL must keep
// that prefix — otherwise a reload or a shared link would 404 on the server.
const routes = new Map();
let currentPath = '/';

// Derive the mount base from this module's own URL (/app/js/router.js -> /app).
const BASE = (() => {
  try {
    const p = new URL(import.meta.url).pathname;
    const base = p.replace(/\/js\/.*$/, '');
    return base === '/' ? '' : base;
  } catch (e) {
    return '';
  }
})();

// "/app/upload" -> "/upload", "/app" -> "/"
function stripBase(pathname) {
  let p = pathname || '/';
  if (BASE && p.startsWith(BASE)) p = p.slice(BASE.length);
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+$/, '');
  return p || '/';
}

// "/upload" -> "/app/upload", "/" -> "/app/"
function withBase(path) {
  const url = path.startsWith('/') ? path : `/${path}`;
  return `${BASE}${url}`;
}

export function defineRoute(path, render) {
  routes.set(path, render);
}

export function getRoute(path) {
  const p = path || '/';
  return routes.get(p) || routes.get('/');
}

export function navigate(path, { replace = false } = {}) {
  const url = path.startsWith('/') ? path : `/${path}`;
  if (url === currentPath) return;
  if (replace) history.replaceState({ path: url }, '', withBase(url));
  else history.pushState({ path: url }, '', withBase(url));
  currentPath = url;
  render();
}

export function current() { return currentPath; }

export function render() {
  const fn = getRoute(currentPath);
  const view = document.getElementById('view');
  if (fn && view) fn(view);
}

export function initRouter(defaultPath = '/') {
  const raw = stripBase(decodeURIComponent(window.location.pathname));
  currentPath = routes.has(raw) ? raw : (routes.has(defaultPath) ? defaultPath : '/');

  // Normalise the address bar so the mount prefix is always present.
  history.replaceState({ path: currentPath }, '', withBase(currentPath));

  window.addEventListener('popstate', () => {
    const p = stripBase(decodeURIComponent(window.location.pathname));
    currentPath = routes.has(p) ? p : '/';
    render();
  });

  render();
}

// Convenience: make any element with data-route="..." push-state navigate.
export function bindRoutes(root) {
  root.querySelectorAll('[data-route]').forEach((el) => {
    el.addEventListener('click', (e) => {
      const to = el.getAttribute('data-route');
      if (to) {
        e.preventDefault();
        navigate(to);
      }
    });
  });
}
