// «Notifiche inviate» (solo admin): cronologia di ciò che il server ha mandato, a chi e quando. Legge le voci `log` di tipo `notif`
// scritte da scripts/notify-core.mjs (nessuna scrittura dall'app).
import { h, icon, avatar, loadCss } from './ui.js';
import { registerStrings, fmtDate } from './i18n.js';
import { liveSheet } from './choresheet.js';
import { it, en } from './strings/notifhistory.js';

registerStrings(it, en);
loadCss('css/balance.css');
const PAGE = 40;

const dayOf = (iso, ctx) => { const d = new Date(iso); if (Number.isNaN(d.getTime())) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const hhmm = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** Apre il foglio (solo admin). */
export function openNotifHistorySheet(ctx) {
  if (!ctx.isAdmin) { ctx.toast(ctx.t('err.permission')); return null; }
  const t = ctx.t; let limit = PAGE;
  return liveSheet(ctx, { title: () => t('nh.title'), full: true, build: (api) => {
    const all = Object.values(ctx.state.log || {}).filter((e) => e && e.type === 'notif' && e.at).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const list = all.slice(0, limit);
    const kids = [h('p', { class: 'muted small' }, t('nh.intro'))];
    if (!all.length) kids.push(h('div', { class: 'note' }, icon('info'), t('nh.empty')));
    const today = dayOf(new Date().toISOString(), ctx); const yest = dayOf(new Date(Date.now() - 86400000).toISOString(), ctx);
    let lastDay = '';
    let box = null;
    for (const e of list) {
      const d = dayOf(e.at, ctx); const p = e.p || {};
      if (d !== lastDay) { lastDay = d; kids.push(h('div', { class: 'eyebrow' }, d === today ? t('nh.today') : d === yest ? t('nh.yesterday') : fmtDate(d, ctx.lang, { dow: true }))); box = h('div', { class: 'list', 'data-testid': 'nh-day' }); kids.push(box); }
      const who = p.who ? ctx.name(p.who) : '';
      box.append(h('div', { class: 'li nh-item', 'data-kind': p.kind || '' },
        p.who ? avatar(who, ctx.color(p.who), 'sm') : h('div', { class: 'ico' }, icon('bell')),
        h('div', { class: 'grow' }, h('div', { class: 't' }, `${who ? who + ' · ' : ''}${p.title || ''}`), h('div', { class: 'd' }, p.text || '')),
        h('div', { class: 'end small muted' }, hhmm(e.at), p.ok === false ? h('div', { class: 'chip warn' }, t('nh.failed')) : null)));
    }
    if (all.length > limit) kids.push(h('button', { type: 'button', class: 'btn soft block', 'data-act': 'nh-more', onclick: () => { limit += PAGE; api.draw(true); } }, t('nh.more')));
    return h('div', { class: 'stack bal' }, kids);
  } });
}
