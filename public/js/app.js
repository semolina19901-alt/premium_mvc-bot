import { initTheme, renderThemeSwitch } from './theme.js';
import { defineRoute, initRouter, navigate, current } from './router.js';
import { icon } from './icons.js';
import { renderGallery } from './views/gallery.js';
import { renderUpload } from './views/upload.js';

const NAV = [
  { key: 'gallery', path: '/', label: 'Gallery', icon: 'gallery' },
  { key: 'upload',  path: '/upload', label: 'Upload',  icon: 'upload' },
];

const TITLES = {
  '/': 'Gallery',
  '/upload': 'Upload',
};

initTheme();

// Render the shared nav (sidebar + bottom) and wire up the active indicator.
function renderNav() {
  const sidebarNav = document.getElementById('sidebarNav');
  const bottomNav = document.getElementById('bottomNav');

  const makeItem = (item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-item';
    btn.dataset.route = item.path;
    btn.setAttribute('aria-label', item.label);
    btn.innerHTML = `${icon(item.icon)}<span>${item.label}</span>`;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(item.path);
    });
    return btn;
  };

  if (sidebarNav) {
    sidebarNav.innerHTML = '';
    NAV.forEach((item) => sidebarNav.appendChild(makeItem(item)));
  }
  if (bottomNav) {
    bottomNav.innerHTML = '';
    NAV.forEach((item) => bottomNav.appendChild(makeItem(item)));
  }
}

function paintActive() {
  const path = current();
  const normalized = NAV.some((n) => n.path === path) ? path : '/';
  document.querySelectorAll('.nav-item').forEach((el) => {
    el.classList.toggle('active', el.getAttribute('data-route') === normalized);
  });
  const title = document.getElementById('pageTitle');
  if (title) title.textContent = TITLES[normalized] || 'Media Studio';
}

// Hook the theme switch.
const themeSwitch = document.getElementById('themeSwitch');
if (themeSwitch) renderThemeSwitch(themeSwitch);

renderNav();

defineRoute('/', (view) => { paintActive(); renderGallery(view); });
defineRoute('/upload', (view) => { paintActive(); renderUpload(view); });

initRouter('/');

// Keep the active nav in sync on popstate too.
window.addEventListener('popstate', paintActive);
