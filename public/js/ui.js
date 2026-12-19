import { icon } from './icons.js';

// ── Formatting helpers ───────────────────────────────────────────────────
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

export function formatDuration(sec) {
  const s = Math.round(Number(sec) || 0);
  if (!s) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
}

// ── Toast ────────────────────────────────────────────────────────────────
let toastHost = null;
function getHost() {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toast-host';
    document.body.appendChild(toastHost);
  }
  return toastHost;
}

export function toast(message, type = 'ok', duration = 2600) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === 'error' ? 'error' : 'ok')}<span></span>`;
  el.querySelector('span').textContent = String(message);
  getHost().appendChild(el);
  setTimeout(() => {
    el.classList.add('hide');
    setTimeout(() => el.remove(), 220);
  }, duration);
}

// ── Confirm modal ────────────────────────────────────────────────────────
export function confirm({ title, message, confirmLabel = 'Delete', cancelLabel = 'Cancel', danger = true } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'modal confirm-modal';
    modal.innerHTML = `
      <div class="confirm-ico">${icon('trash')}</div>
      <div class="confirm-title"></div>
      <div class="confirm-msg"></div>
      <div class="confirm-actions">
        <button class="btn btn-ghost" data-act="cancel"></button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok"></button>
      </div>
    `;
    modal.querySelector('.confirm-title').textContent = title || 'Are you sure?';
    modal.querySelector('.confirm-msg').textContent = message || '';
    const [cancelBtn, okBtn] = modal.querySelectorAll('button');
    cancelBtn.textContent = cancelLabel;
    okBtn.textContent = confirmLabel;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const close = (val) => {
      overlay.remove();
      resolve(val);
    };

    cancelBtn.addEventListener('click', () => close(false));
    okBtn.addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
      window.removeEventListener('keydown', onKey);
    };
    window.addEventListener('keydown', onKey);
    setTimeout(() => okBtn.focus(), 50);
  });
}

// ── Video player modal ───────────────────────────────────────────────────
export function openPlayer(item) {
  if (!item || !item.url) return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="player-wrap">
        <video controls playsinline preload="auto" src="${item.url}"></video>
      </div>
      <div class="player-meta">
        <div class="player-text">
          <div class="player-name"></div>
          <div class="player-sub"></div>
        </div>
        <a class="btn btn-ghost" href="${item.url}" download="${encodeURIComponent(item.name)}">${icon('folder')}<span>Download</span></a>
      </div>
    </div>
  `;
  overlay.querySelector('.player-name').textContent = item.name;
  overlay.querySelector('.player-sub').textContent = `${formatBytes(item.size)} · ${formatDate(item.createdAt)}`;
  document.body.appendChild(overlay);

  const video = overlay.querySelector('video');
  video.play().catch(() => {});

  const close = () => { video.pause(); overlay.remove(); };
  overlay.querySelector('.modal-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  window.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); window.removeEventListener('keydown', esc); }
  });
}
