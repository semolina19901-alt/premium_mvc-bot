import { icon } from './icons.js';

const STORE_KEY = 'media-studio-theme';
const VALID = new Set(['dark', 'light']);

let current = 'dark';
const listeners = new Set();

function read() {
  try {
    const v = localStorage.getItem(STORE_KEY);
    if (VALID.has(v)) return v;
  } catch (e) { /* ignore */ }
  return 'dark';
}

function write(v) {
  try { localStorage.setItem(STORE_KEY, v); } catch (e) { /* ignore */ }
}

export function getTheme() { return current; }

export function setTheme(v) {
  if (!VALID.has(v)) v = 'dark';
  current = v;
  document.documentElement.setAttribute('data-theme', v);
  write(v);
  for (const fn of listeners) { try { fn(v); } catch (e) {} }
}

export function toggleTheme() {
  setTheme(current === 'dark' ? 'light' : 'dark');
}

export function initTheme() {
  setTheme(read());
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Renders a segmented two-button theme switch (sun / moon).
// Deliberately NOT a circular glass toggle — that aesthetic was rejected.
export function renderThemeSwitch(container) {
  container.innerHTML = '';

  const sun = document.createElement('button');
  sun.type = 'button';
  sun.innerHTML = icon('sun');
  sun.title = 'Light mode';
  sun.setAttribute('aria-label', 'Switch to light mode');
  sun.dataset.value = 'light';

  const moon = document.createElement('button');
  moon.type = 'button';
  moon.innerHTML = icon('moon');
  moon.title = 'Dark mode';
  moon.setAttribute('aria-label', 'Switch to dark mode');
  moon.dataset.value = 'dark';

  const paint = () => {
    sun.classList.toggle('active', current === 'light');
    moon.classList.toggle('active', current === 'dark');
  };

  sun.addEventListener('click', () => setTheme('light'));
  moon.addEventListener('click', () => setTheme('dark'));

  onThemeChange(paint);
  container.append(sun, moon);
  paint();
}
