// Inline SVG "elite" icon set — 24x24 stroke icons.
const s = (d, extra = '') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;

export const icons = {
  gallery: s(`<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="M7 4.5v15M17 4.5v15M2.5 9.5h19M2.5 14.5h19"/>`),
  upload:  s(`<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>`),
  search:  s(`<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>`),
  trash:   s(`<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/><path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>`),
  play:    s(`<path d="M7 5.5v13l11-6.5z"/>`),
  check:   s(`<path d="M5 12.5l4.5 4.5L19 7"/>`),
  x:       s(`<path d="M6 6l12 12M18 6L6 18"/>`),
  sun:     s(`<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>`),
  moon:    s(`<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>`),
  film:    s(`<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M2.5 8h19M2.5 16h19M7 4v16M17 4v16"/>`),
  video:   s(`<rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/>`),
  plus:    s(`<path d="M12 5v14M5 12h14"/>`),
  close:   s(`<path d="M6 6l12 12M18 6L6 18"/>`),
  back:    s(`<path d="M15 18l-6-6 6-6"/>`),
  refresh: s(`<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>`),
  spin:    s(`<path d="M12 3a9 9 0 1 0 9 9"/>`),
  error:   s(`<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.01"/>`),
  ok:      s(`<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>`),
  folder:  s(`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`),
  checkSquare: s(`<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>`),
};

export function icon(name, attrs = '') {
  return icons[name] || icons.film;
}
