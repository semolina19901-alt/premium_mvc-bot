import { api } from '../api.js';
import { icon } from '../icons.js';
import { formatBytes, formatDate, formatDuration, toast, confirm, openPlayer } from '../ui.js';
import { navigate } from '../router.js';

const state = {
  items: [],
  total: 0,
  loading: true,
  search: '',
  searchTimer: null,
  selecting: false,
  selected: new Set(),
  error: null,
};

export function renderGallery(view) {
  state.loading = true;
  state.error = null;

  view.innerHTML = `
    <div class="toolbar">
      <div class="search">
        <span class="search-ico">${icon('search')}</span>
        <input id="gallerySearch" class="input" type="search" placeholder="Search videos…" autocomplete="off" />
      </div>
      <div class="toolbar-spacer"></div>
      <div class="toolbar-actions">
        <button class="btn btn-ghost" id="selectBtn" title="Select multiple">${icon('checkSquare')}<span>Select</span></button>
        <button class="btn btn-ghost" id="refreshBtn" title="Refresh">${icon('refresh')}<span>Refresh</span></button>
        <button class="btn btn-primary" data-route="/upload">${icon('upload')}<span>Upload</span></button>
      </div>
    </div>
    <div class="chip-count" id="countChip"></div>
    <div class="grid" id="grid"></div>
  `;

  const grid = view.querySelector('#grid');
  const countChip = view.querySelector('#countChip');
  const searchInput = view.querySelector('#gallerySearch');
  const selectBtn = view.querySelector('#selectBtn');
  const refreshBtn = view.querySelector('#refreshBtn');

  searchInput.value = state.search;
  selectBtn.classList.toggle('is-active', state.selecting);
  selectBtn.querySelector('span').textContent = state.selecting ? 'Done' : 'Select';

  searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(load, 260);
  });

  selectBtn.addEventListener('click', () => {
    state.selecting = !state.selecting;
    if (!state.selecting) state.selected.clear();
    selectBtn.classList.toggle('is-active', state.selecting);
    selectBtn.querySelector('span').textContent = state.selecting ? 'Done' : 'Select';
    grid.classList.toggle('selecting', state.selecting);
    paint();
  });

  refreshBtn.addEventListener('click', () => { refreshBtn.querySelector('svg').classList.add('spin'); load(); });

  renderSkeletons(grid);
  load();
}

function renderSkeletons(grid) {
  grid.classList.remove('selecting');
  grid.innerHTML = Array.from({ length: 8 }).map(() => `
    <div class="skeleton">
      <div class="sk-thumb"></div>
      <div class="sk-line"></div>
      <div class="sk-line short"></div>
    </div>
  `).join('');
}

async function load() {
  state.loading = true;
  state.error = null;
  const grid = document.getElementById('grid');
  const countChip = document.getElementById('countChip');
  if (!grid) return;
  renderSkeletons(grid);

  try {
    const data = await api.listMedia({ q: state.search, limit: 500 });
    state.items = Array.isArray(data.items) ? data.items : [];
    state.total = Number(data.total) || state.items.length;
  } catch (err) {
    state.error = err;
    state.items = [];
    state.total = 0;
    grid.innerHTML = `<div class="empty"><div class="empty-ico">${icon('error')}</div><div class="empty-title">Couldn't load media</div><div class="empty-sub">${err.message || 'Network error.'}</div></div>`;
    if (countChip) countChip.textContent = '';
    return;
  } finally {
    const refreshBtn = document.getElementById('refreshBtn');
    if (refreshBtn) refreshBtn.querySelector('svg').classList.remove('spin');
    state.loading = false;
  }

  if (countChip) {
    countChip.textContent = state.search
      ? `${state.items.length} of ${state.total} match${state.total === 1 ? '' : 'es'}`
      : `${state.total} video${state.total === 1 ? '' : 's'}`;
  }

  // Clear selection of items no longer present.
  for (const id of [...state.selected]) {
    if (!state.items.find((i) => i.id === id)) state.selected.delete(id);
  }

  paint();
}

function paint() {
  const grid = document.getElementById('grid');
  if (!grid) return;

  grid.classList.toggle('selecting', state.selecting);

  if (!state.items.length) {
    grid.innerHTML = `
      <div class="empty" style="grid-column: 1 / -1;">
        <div class="empty-ico">${icon('film')}</div>
        <div class="empty-title">${state.search ? 'No matches' : 'No videos yet'}</div>
        <div class="empty-sub">${state.search
          ? `Nothing matches “${state.search}”.`
          : 'Upload your first video to build the library.'}</div>
        <button class="btn btn-primary" data-route="/upload" style="margin-top: 18px;">${icon('upload')}<span>Upload videos</span></button>
      </div>
    `;
    grid.querySelectorAll('[data-route]').forEach((el) =>
      el.addEventListener('click', (e) => { e.preventDefault(); navigate(el.getAttribute('data-route')); })
    );
    renderSelBar();
    return;
  }

  grid.innerHTML = state.items.map(cardHTML).join('');

  grid.querySelectorAll('[data-card-id]').forEach((el) => {
    const id = el.getAttribute('data-card-id');
    const item = state.items.find((i) => i.id === id);
    if (!item) return;

    const thumb = el.querySelector('.thumb');
    const check = el.querySelector('.check');

    if (state.selecting) {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        if (state.selected.has(id)) state.selected.delete(id);
        else state.selected.add(id);
        el.classList.toggle('selected', state.selected.has(id));
        renderSelBar();
      });
    } else {
      thumb.addEventListener('click', (e) => {
        e.stopPropagation();
        openPlayer(item);
      });
    }

    const delBtn = el.querySelector('.card-del');
    if (delBtn) {
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await confirm({
          title: 'Delete this video?',
          message: `"${item.name}" will be removed from the library permanently.`,
          confirmLabel: 'Delete',
        });
        if (!ok) return;
        await deleteOne(item);
      });
    }

    hookFirstFrame(thumb, item);
  });

  renderSelBar();
}

function cardHTML(item) {
  const selected = state.selected.has(item.id) ? ' selected' : '';
  return `
    <div class="card${selected}" data-card-id="${item.id}">
      <div class="thumb">
        <video src="${item.url}" preload="metadata" muted playsinline></video>
        <div class="thumb-fallback">${icon('film')}</div>
        <button class="play-chip" aria-label="Play">${icon('play')}</button>
        ${state.selecting ? `<span class="check">${icon('check')}</span>` : ''}
        ${!state.selecting ? `<button class="card-del" aria-label="Delete">${icon('trash')}</button>` : ''}
        <span class="badge badge-size">${formatBytes(item.size)}</span>
      </div>
      <div class="card-body">
        <div class="card-name" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</div>
        <div class="card-meta">${formatDate(item.createdAt)}</div>
      </div>
    </div>
  `;
}

// Seek to 0.5s to grab a real first frame, then freeze the preview.
function hookFirstFrame(thumb, item) {
  const video = thumb.querySelector('video');
  if (!video) return;
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    thumb.classList.add('has-video');
  };
  video.addEventListener('loadeddata', () => {
    try { video.currentTime = Math.min(0.5, (video.duration || 1) / 2); } catch (e) {}
  }, { once: false });
  video.addEventListener('seeked', settle);
  video.addEventListener('error', () => { thumb.classList.remove('has-video'); });
  // Fallback timeout.
  setTimeout(settle, 3500);
}

async function deleteOne(item) {
  try {
    const res = await api.deleteMedia([item.id]);
    if (res && res.deleted) {
      state.items = state.items.filter((i) => i.id !== item.id);
      state.total = Math.max(0, state.total - 1);
      paint();
      toast(`Deleted "${item.name}"`, 'ok');
    } else {
      toast('Delete failed', 'error');
    }
  } catch (err) {
    toast(err.message || 'Delete failed', 'error');
  }
}

function renderSelBar() {
  if (state.selecting && state.selected.size > 0) {
    let bar = document.getElementById('selBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'selBar';
      bar.className = 'selbar';
      bar.innerHTML = `
        <span class="sel-count"><b id="selNum">0</b> selected</span>
        <button class="btn btn-danger-soft" id="selDelBtn">${icon('trash')}<span>Delete</span></button>
      `;
      document.getElementById('view')?.appendChild(bar) || document.body.appendChild(bar);
      bar.querySelector('#selDelBtn').addEventListener('click', deleteSelected);
    }
    bar.hidden = false;
    bar.querySelector('#selNum').textContent = state.selected.size;
  } else {
    const bar = document.getElementById('selBar');
    if (bar) bar.hidden = true;
  }
}

async function deleteSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const ok = await confirm({
    title: `Delete ${ids.length} video${ids.length === 1 ? '' : 's'}?`,
    message: `This will permanently remove ${ids.length} item${ids.length === 1 ? '' : 's'} from the library.`,
    confirmLabel: `Delete ${ids.length}`,
  });
  if (!ok) return;
  try {
    const res = await api.deleteMedia(ids);
    const deleted = Number(res && res.deleted) || 0;
    state.items = state.items.filter((i) => !ids.includes(i.id));
    state.total = Math.max(0, state.total - deleted);
    state.selected.clear();
    paint();
    toast(`Deleted ${deleted} item${deleted === 1 ? '' : 's'}`, 'ok');
  } catch (err) {
    toast(err.message || 'Delete failed', 'error');
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }
