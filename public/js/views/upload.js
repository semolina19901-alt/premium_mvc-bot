import { api } from '../api.js';
import { icon } from '../icons.js';
import { formatBytes, toast } from '../ui.js';

const state = {
  queue: [], // { id, file, status, progress, error, xhr, abort }
  nextId: 1,
};

export function renderUpload(view) {
  view.innerHTML = `
    <div class="toolbar">
      <span class="chip-count">Only video files are accepted</span>
      <div class="toolbar-spacer"></div>
      <div class="toolbar-actions">
        <button class="btn btn-ghost" id="clearBtn" title="Clear completed" hidden>${icon('trash')}<span>Clear</span></button>
      </div>
    </div>

    <label class="dropzone" id="dropzone" for="fileInput">
      <div class="drop-ico">${icon('upload')}</div>
      <div class="drop-title">Drop videos here, or click to browse</div>
      <div class="drop-sub">MP4, MOV, MKV, WebM and more · uploads stream straight to cloud storage</div>
      <input id="fileInput" type="file" accept="video/*" multiple hidden />
    </label>

    <div class="queue-head" id="queueHead" hidden>
      <div class="queue-title">Upload queue <span class="chip-count" id="queueCount" style="margin-left:8px;"></span></div>
      <div class="queue-actions">
        <button class="btn btn-ghost" id="addMoreBtn">${icon('plus')}<span>Add more</span></button>
      </div>
    </div>

    <div class="queue" id="queue"></div>
  `;

  const dropzone = view.querySelector('#dropzone');
  const fileInput = view.querySelector('#fileInput');
  const clearBtn = view.querySelector('#clearBtn');
  const addMoreBtn = view.querySelector('#addMoreBtn');

  const handleFiles = (files) => {
    const arr = Array.from(files || []).filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|mkv|webm|avi|wmv|flv|mpeg|mpg|3gp|3g2|ts|m2ts)$/i.test(f.name));
    if (!arr.length) {
      if (files && files.length) toast('Only video files are accepted', 'error');
      return;
    }
    addFiles(arr);
  };

  fileInput.addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
  });

  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    handleFiles(e.dataTransfer.files);
  });

  clearBtn.addEventListener('click', () => {
    state.queue = state.queue.filter((q) => q.status === 'uploading' || q.status === 'pending');
    paint();
  });

  addMoreBtn.addEventListener('click', () => fileInput.click());

  paint();
}

function addFiles(files) {
  for (const file of files) {
    state.queue.push({
      id: state.nextId++,
      file,
      status: 'pending',
      progress: 0,
      error: null,
    });
  }
  paint();
  // Kick off uploads (sequential to avoid hammering the server).
  pump();
}

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    let found = true;
    while (found) {
      found = false;
      const next = state.queue.find((q) => q.status === 'pending');
      if (next) {
        found = true;
        next.status = 'uploading';
        paint();
        await runUpload(next);
      }
    }
  } finally {
    pumping = false;
  }
}

async function runUpload(q) {
  const ac = new AbortController();
  q.abort = () => ac.abort();
  try {
    const data = await api.uploadVideo(q.file, {
      signal: ac.signal,
      onProgress: (pct) => { q.progress = pct; paint(); },
    });
    q.status = 'done';
    q.progress = 100;
    q.result = data && data.item;
    toast(`Uploaded "${q.file.name}"`, 'ok');
  } catch (err) {
    if (err && err.name === 'AbortError') {
      q.status = 'cancelled';
      q.error = 'Cancelled';
    } else {
      q.status = 'error';
      q.error = err.message || 'Upload failed';
      toast(`Failed: ${q.file.name}`, 'error');
    }
  } finally {
    q.abort = null;
    paint();
  }
}

function paint() {
  const queue = document.getElementById('queue');
  const head = document.getElementById('queueHead');
  const count = document.getElementById('queueCount');
  if (!queue) return;

  // Only surface the Clear/trash action when there is actually something to clear.
  const clearBtn = document.getElementById('clearBtn');
  if (clearBtn) {
    const clearable = state.queue.some((q) => q.status === 'done' || q.status === 'error' || q.status === 'cancelled');
    clearBtn.hidden = !clearable;
  }

  if (!state.queue.length) {
    if (head) head.hidden = true;
    queue.innerHTML = '';
    return;
  }
  if (head) head.hidden = false;

  const uploading = state.queue.filter((q) => q.status === 'uploading').length;
  const done = state.queue.filter((q) => q.status === 'done').length;
  if (count) count.textContent = `${done}/${state.queue.length} done`;

  queue.innerHTML = state.queue.map((q) => qiHTML(q)).join('');

  queue.querySelectorAll('[data-qi-id]').forEach((el) => {
    const id = Number(el.getAttribute('data-qi-id'));
    const q = state.queue.find((x) => x.id === id);
    if (!q) return;
    const x = el.querySelector('.qi-x');
    if (x) {
      x.addEventListener('click', () => {
        if (q.status === 'uploading' && q.abort) {
          q.abort();
        } else if (q.status === 'done' || q.status === 'error' || q.status === 'cancelled') {
          state.queue = state.queue.filter((z) => z.id !== id);
          paint();
        }
      });
    }
  });
}

function qiHTML(q) {
  const statusText = {
    pending: 'Waiting…',
    uploading: `Uploading ${q.progress}%`,
    done: 'Done',
    error: q.error || 'Failed',
    cancelled: 'Cancelled',
  }[q.status] || '…';

  const ico = q.status === 'done'
    ? icon('ok')
    : q.status === 'error' || q.status === 'cancelled'
    ? icon('error')
    : q.status === 'uploading'
    ? `<span class="spin">${icon('refresh')}</span>`
    : icon('video');

  return `
    <div class="qi ${q.status}" data-qi-id="${q.id}">
      <div class="qi-ico">${ico}</div>
      <div class="qi-main">
        <div class="qi-top">
          <div class="qi-name" title="${escapeAttr(q.file.name)}">${escapeHtml(q.file.name)}</div>
          <div class="qi-size">${formatBytes(q.file.size)}</div>
        </div>
        <div class="bar"><div class="bar-fill" style="width:${q.progress}%"></div></div>
        <div class="qi-status">${escapeHtml(statusText)}</div>
      </div>
      <button class="qi-x" aria-label="Remove/cancel" title="${q.status === 'uploading' ? 'Cancel' : 'Remove'}">${icon('x')}</button>
    </div>
  `;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }
