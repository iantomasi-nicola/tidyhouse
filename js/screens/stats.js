// Schermata "Classifica e statistiche": podio, classifica, KPI della casa, grafici SVG, dettaglio persona.
import { h, icon, loadCss, avatar, empty, copyText } from '../ui.js';
import { t, registerStrings, fmtWeekRange } from '../i18n.js';
import { buildStats, rankingText, DEFAULT_TASK_PENALTY } from '../extras.js';
import { cIds, cName, cIcon, cCls, cSeg, cActive } from '../choreui.js';
import { it, en } from '../strings/stats.js';
import { it as it2, en as en2 } from '../strings/more2.js';
import { it as itBdg, en as enBdg } from '../strings/badge.js';
import { it as itCr, en as enCr } from '../strings/credits.js';
import { it as itBal, en as enBal } from '../strings/balance.js';
registerStrings(it, en);
registerStrings(itBdg, enBdg);
registerStrings(itCr, enCr);
registerStrings(itBal, enBal);
registerStrings(it2, en2);   // moreY.pen.* (penalità checklist)

const SVGNS = 'http://www.w3.org/2000/svg';
const SPARK_WEEKS = 12;

// stato effimero (sopravvive ai rerender)
let modeOverride = null; // 'turns' | 'effort' | null = default della casa

// ---------------------------------------------------------------- SVG helpers
function S(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
const num = (n) => Math.round(n * 100) / 100;
/** Rettangolo con raggi per angolo [tl, tr, br, bl]. */
function rr(x, y, w, hh, [tl, tr, br, bl]) {
  return `M${num(x + tl)} ${num(y)}H${num(x + w - tr)}${tr ? `A${tr} ${tr} 0 0 1 ${num(x + w)} ${num(y + tr)}` : ''}V${num(y + hh - br)}${br ? `A${br} ${br} 0 0 1 ${num(x + w - br)} ${num(y + hh)}` : ''}H${num(x + bl)}${bl ? `A${bl} ${bl} 0 0 1 ${num(x)} ${num(y + hh - bl)}` : ''}V${num(y + tl)}${tl ? `A${tl} ${tl} 0 0 1 ${num(x + tl)} ${num(y)}` : ''}Z`;
}
const fmtPts = (ctx, n) => Number(n).toLocaleString(ctx.lang, { maximumFractionDigits: 1 });
const penPts = (ctx, house) => fmtPts(ctx, house.settings && house.settings.taskPenalty !== undefined ? house.settings.taskPenalty : DEFAULT_TASK_PENALTY);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
/** Scala "pulita": passo 1/2/5/10… con al massimo 4 intervalli. */
function niceScale(max) {
  if (max <= 0) return { top: 4, step: 1 };
  for (const step of [1, 2, 5, 10, 20, 50, 100, 200, 500]) if (max / step <= 4) return { top: Math.ceil(max / step) * step, step };
  return { top: Math.ceil(max / 1000) * 1000, step: 250 };
}
const choreName = (c) => cName(curHouse, c);
let curHouse = {};   // casa del render in corso (nomi/colori delle mansioni)
/** Indici delle mansioni da mostrare: quelle in turno e quelle tolte che hanno ancora pulizie nella finestra. */
function shownChores(ctx, st, ids) {
  const act = new Set(cActive(ctx, ctx.today()));
  return ids.map((id, c) => [id, c]).filter(([id, c]) => act.has(id) || st.people.some((p) => (p.cleaned[c] || 0) > 0 || (p.makeups[c] || 0) > 0));
}const monthLabel = (m) => { const [y, mo] = m.split('-').map(Number); return `${t('monl.' + (mo - 1))} ${y}`; };

// ---------------------------------------------------------------- dati derivati
function scoreView(ctx, st, mode, showRank) {
  // a punti fatica la penalità checklist (p.penaltyPoints) si sottrae ai punti
  const people = st.people.map((p) => ({ ...p, score: mode === 'effort' ? Math.max(0, Math.round((p.effort - (p.penaltyPoints || 0)) * 10) / 10) : p.cleanedTotal }));
  const max = Math.max(0, ...people.map((p) => p.score));
  for (const p of people) {
    p.trRaw = showRank && p.score > 0 && p.score === max; p.tr = p.trRaw && !(p.badgeOff && p.badgeOff.tr);
    p.cdm = showRank && p.cdmRaw && !(p.badgeOff && p.badgeOff.cdm);
  }
  people.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let pos = 0;
  people.forEach((p, i) => { if (i === 0 || p.score !== people[i - 1].score) pos = i + 1; p.pos = pos; });
  return { people, max };
}

/** Pulizie per settimana per persona (ultime SPARK_WEEKS settimane chiuse nella finestra). */
function weeklySeries(out, st, ids) {
  const rows = out.rows.filter((r) => r.closed && r.P >= st.from).slice(-SPARK_WEEKS);
  const series = {};
  for (const id of ids) {
    series[id] = rows.map((r) => {
      const slot = r.nm.indexOf(id);
      const v = r.cleaner.reduce((a, x) => a + (x === id ? 1 : 0), 0);
      const skip = r.sk.some((x) => x === id);
      const away = slot < 0 || (r.pr[slot] === 0 && v === 0 && !skip);
      return { v: away ? null : v, skip, sunday: r.sunday, away };
    });
  }
  return { rows, series };
}

// ---------------------------------------------------------------- schermata
export async function render(ctx) {
  loadCss('css/stats.css');
  const showStats = ctx.feature('stats');
  const showRank = ctx.feature('ranking');
  const house = ctx.house;
  const { eh, out } = ctx.calc;
  const st = buildStats(eh, out);
  curHouse = house;
  const ids = Array.isArray(out.chores) ? out.chores.map((c) => c.id) : cIds(ctx);
  st.shown = shownChores(ctx, st, ids);
  const defMode = (house.settings || {}).rankBy === 'effort' ? 'effort' : 'turns';
  const effNon1 = ids.some((k) => Number(st.effort[k] ?? 1) !== 1);
  const canSwitch = effNon1 || defMode === 'effort';
  const mode = canSwitch ? (modeOverride || defMode) : 'turns';

  const page = h('div', { class: 'stats-page' });
  const win = (house.settings || {}).window === 0 ? t('stats.allTime') : t('stats.window', { n: (house.settings || {}).window ?? 52 });
  page.append(h('h1', { class: 'title' }, t('stats.title')), h('p', { class: 'subtitle', id: 'stats-window' }, win));

  if (!st.closedWeeks || !st.people.length) {
    page.append(h('div', { class: 'card' }, empty('trophy', t('stats.noData'), t('stats.noDataHint'))));
    return page;
  }
  const view = scoreView(ctx, st, mode, showRank);

  const rankCol = h('div', { class: 'stats-col' }, rankingCard(ctx, st, view, mode, canSwitch, showStats, showRank), showRank ? creditsCard(ctx, st, ids) : null);
  const grid = h('div', { class: 'stats-grid' + (showStats ? '' : ' simple') }, rankCol);
  if (showStats) {
    const side = h('div', { class: 'stats-col' }, kpiSection(ctx, st), chartsSection(ctx, st, view, out));
    grid.append(side);
  }
  page.append(grid);
  return page;
}

// ---------------------------------------------------------------- classifica
function rankingCard(ctx, st, view, mode, canSwitch, showStats, showRank) {
  const { people, max } = view;
  const unit = mode === 'effort' ? t('stats.pts') : t('stats.cleanedUnit');
  const head = h('div', { class: 'rank-head' },
    h('h2', { class: 'sec-title' }, t('stats.ranking')),
    h('div', { class: 'rank-tools' },
      canSwitch ? h('div', { class: 'seg rank-seg', role: 'group', 'aria-label': t('stats.rankBy') },
        ['turns', 'effort'].map((m) => h('button', { type: 'button', 'data-mode': m, 'aria-pressed': String(mode === m), onclick: () => { modeOverride = m; ctx.rerender(); } }, t(m === 'turns' ? 'stats.byTurns' : 'stats.byEffort')))) : null,
      h('button', { class: 'btn soft sm', type: 'button', id: 'stats-share', onclick: () => openShare(ctx, st, view, showRank) }, icon('share'), t('stats.share'))));
  const card = h('div', { class: 'card rank-card' }, head);
  if (mode === 'effort') card.append(h('p', { class: 'small muted' }, t('stats.effortHintN', { list: st.shown.map(([id]) => `${choreName(id)} ${st.effort[id] ?? 1}`).join(', ') })), h('p', { class: 'small muted mx-pen', 'data-testid': 'pen-rule' }, t('moreY.pen.rule', { pts: penPts(ctx, ctx.house) })));
  // il podio ripete i primi tre della lista: lo si mostra solo se serve a distinguerli (a pari merito non dice nulla)
  if (people.length >= 3 && max > 0 && new Set(people.slice(0, 3).map((p) => p.pos)).size > 1) card.append(podium(ctx, people.slice(0, 3), unit));
  const list = h('ol', { class: 'rank-list' });
  for (const p of people) {
    const pct = max > 0 ? Math.max(p.score > 0 ? 4 : 0, Math.round((100 * p.score) / max)) : 0;
    const dots = st.shown.map(([c, i]) => h('span', { class: 'rk-chore' }, h('i', { class: 'dot ' + cCls(ctx, c) }), h('span', { class: 'sr' }, choreName(c) + ' '), p.cleaned[i] || 0));
    const main = h('div', { class: 'rk-main' },
      h('div', { class: 'rk-top' }, avatar(p.name, ctx.color(p.id), 'sm'), h('span', { class: 'rk-name' }, p.name), p.id === ctx.me ? h('span', { class: 'chip acc' }, t('misc.you')) : null,
        p.tr ? h('span', { class: 'chip warn', title: t('stats.tr'), 'aria-label': t('stats.aria.rowTr') }, icon('crown'), 'TR') : null,
        p.cdm ? h('span', { class: 'chip bad', title: t('stats.cdm'), 'aria-label': t('stats.aria.rowCdm') }, icon('poo'), 'CDM') : null,
        p.penalties > 0 ? h('span', { class: 'chip warn', 'data-testid': 'pen-chip-' + p.id, title: t('moreY.pen.chipTitle', { n: p.penalties }) }, icon('alert'), t('moreY.pen.chip', { pts: fmtPts(ctx, p.penaltyPoints) })) : null),
      h('div', { class: 'bar rk-bar', 'aria-hidden': 'true' }, h('i', { style: { width: pct + '%', background: ctx.color(p.id) } })),
      h('div', { class: 'rk-sub small muted' }, dots));
    const rowAttrs = { class: 'rank rank-row', 'data-person': p.id, 'aria-label': t('stats.aria.row', { pos: p.pos, name: p.name, score: p.score, unit }) };
    const inner = [h('div', { class: 'pos' }, p.pos), main, h('div', { class: 'rk-score' }, h('span', { class: 'big-num rk-num' }, p.score), h('span', { class: 'small muted' }, unit))];
    const li = h('li', null, showStats
      ? h('button', { ...rowAttrs, type: 'button', onclick: () => openPerson(ctx, st, p, view) }, inner)
      : h('div', rowAttrs, inner));
    list.append(li);
  }
  card.append(list);
  const foot = h('div', { class: 'rank-foot small muted' });
  if (showRank) foot.append(h('div', { class: 'legend-line' }, h('span', { class: 'chip warn' }, icon('crown'), 'TR'), h('span', { class: 'chip bad' }, icon('poo'), 'CDM'), h('span', null, t('stats.trHint'))));
  if (showStats) foot.append(h('div', null, t('stats.tapHint')));
  if (foot.childNodes.length) card.append(foot);
  return card;
}

function podium(ctx, top, unit) {
  const order = [top[1], top[0], top[2]];
  const cls = ['p2', 'p1', 'p3'];
  return h('div', { class: 'podium', role: 'group', 'aria-label': t('stats.podium') },
    order.map((p, i) => h('div', { class: 'pod ' + cls[i] },
      h('div', { class: 'pod-who' }, p.pos === 1 ? h('span', { class: 'pod-crown' }, icon('crown')) : null, avatar(p.name, ctx.color(p.id), 'lg'), h('div', { class: 'pod-name' }, p.name), h('div', { class: 'pod-score' }, h('b', null, p.score), ' ', unit)),
      h('div', { class: 'pod-step', 'aria-label': t('stats.position', { n: p.pos }) }, p.pos))));
}

async function openShare(ctx, st, view, showRank) {
  const stats = { ...st, people: view.people.map((p) => ({ ...p, tr: showRank && p.tr, cdm: showRank && p.cdm })) };
  const text = rankingText(ctx.house, ctx.calc.out, stats, ctx.lang);
  const sh = ctx.sheet({ title: t('stats.share'), body: h('div', { class: 'stack' },
    h('div', { class: 'lbl' }, t('stats.shareText')), h('pre', { class: 'share-pre', id: 'share-text' }, text),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn soft', type: 'button', id: 'share-copy', onclick: async () => { const ok = await copyText(text); ctx.toast(ok ? t('stats.shareCopied') : t('error')); } }, icon('copy'), t('wa.copy')),
      ctx.feature('whatsapp') ? h('a', { class: 'btn', id: 'share-wa', target: '_blank', rel: 'noopener', href: 'https://wa.me/?text=' + encodeURIComponent(text) }, icon('whatsapp'), t('wa.send')) : null)) });
  return sh;
}

// ---------------------------------------------------------------- KPI
function kpiSection(ctx, st) {
  const mk = st.people.reduce((a, p) => a + p.makeups.reduce((x, n) => x + Math.max(0, n), 0), 0);
  const rests = st.people.reduce((a, p) => a + Math.max(0, p.rests), 0);
  const bal = st.balance;
  const tone = bal >= 80 ? 'ok' : bal >= 60 ? 'warn' : 'bad';
  const kpi = (id, label, value, extra) => h('div', { class: 'kpi', 'data-kpi': id }, h('div', { class: 'v' }, value), h('div', { class: 'k' }, label), extra);
  return h('section', { class: 'stats-sec', 'aria-labelledby': 'kpi-h' },
    h('h2', { class: 'eyebrow', id: 'kpi-h' }, t('stats.kpis')),
    h('div', { class: 'kpis' },
      kpi('completion', t('stats.completion'), st.completion === null ? '–' : st.completion + '%'),
      kpi('weeks', t('stats.closedWeeks'), st.closedWeeks),
      kpi('makeups', t('stats.makeups'), mk),
      kpi('rests', t('stats.openRests'), rests),
      h('div', { class: 'kpi wide', 'data-kpi': 'balance' },
        h('div', { class: 'kpi-row' }, h('div', { class: 'v' }, bal, h('span', { class: 'v-unit' }, '/100')), h('span', { class: 'chip ' + tone }, t('stats.balance'))),
        h('div', { class: 'meter ' + tone, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(bal), 'aria-label': t('stats.balance') + ': ' + t('stats.balanceOf', { n: bal }) }, h('i', { style: { width: bal + '%' } })),
        h('div', { class: 'k' }, t('stats.balanceHint')))));
}

// ---------------------------------------------------------------- grafici
/** «Crediti e penalità»: per ogni persona riposi accumulati, recuperi aperti (per mansione) e penalità delle voci extra non fatte. */
function creditsCard(ctx, st, ids) {
  const people = st.people.slice().sort((a, b) => a.name.localeCompare(b.name));
  // saldi all'inizio della settimana corrente (gli stessi del pannello «Recuperi e riposi»): il riepilogo della classifica conta già il turno in corso come fatto
  const cur = ctx.calc.out.rows[ctx.calc.out.cur];
  const rows = people.map((p) => {
    const slot = cur ? cur.nm.indexOf(p.id) : -1;
    const rests = slot >= 0 ? Math.max(0, cur.credits[slot]) : 0;
    const mk = slot >= 0 ? (cur.debts[slot] || []).map((v, i) => [ids[i], Math.max(0, v)]).filter(([, v]) => v > 0) : [];
    const mkTot = mk.reduce((a, [, v]) => a + v, 0);
    return h('div', { class: 'li cr-row', 'data-testid': 'credit-' + p.id },
      avatar(p.name, ctx.color(p.id), 'sm'),
      h('div', { class: 'grow' }, h('div', { class: 't' }, p.name),
        h('div', { class: 'cr-chips' },
          h('span', { class: 'chip ' + (rests ? 'ok' : ''), 'data-testid': 'cr-rest-' + p.id }, icon('moon'), t(rests === 1 ? 'cred.rest1' : 'cred.restN', { n: rests })),
          h('span', { class: 'chip ' + (mkTot ? 'warn' : ''), 'data-testid': 'cr-mk-' + p.id }, icon('refresh'), t(mkTot === 1 ? 'cred.mk1' : 'cred.mkN', { n: mkTot }), mk.length ? ` (${mk.map(([c, v]) => `${cName(ctx, c)} ${v}`).join(', ')})` : ''),
          h('span', { class: 'chip ' + (p.penalties > 0 ? 'bad' : ''), 'data-testid': 'cr-pen-' + p.id }, icon('alert'), p.penalties > 0 ? t('cred.pen', { n: p.penalties, pts: fmtPts(ctx, p.penaltyPoints) }) : t('cred.penNone')))));
  });
  return h('section', { class: 'card stack', 'data-testid': 'credits-card' },
    h('div', { class: 'eyebrow' }, t('cred.title')),
    h('div', { class: 'list' }, rows),
    h('p', { class: 'small muted' }, t('cred.hint')),
    ctx.isAdmin ? h('button', { type: 'button', class: 'btn tonal block', 'data-act': 'credits-edit', onclick: async () => { try { (await import('../balance.js')).openBalanceSheet(ctx); } catch (e) { console.warn(e); ctx.toast(t('error')); } } }, icon('edit'), t('bal.btn')) : null);
}

function dataTable(headers, rows) {
  return h('details', { class: 'chart-data' }, h('summary', null, t('stats.table')),
    h('div', { class: 'tbl-wrap' }, h('table', null, h('thead', null, h('tr', null, headers.map((x) => h('th', { scope: 'col' }, x)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c, i) => h(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row' } : null, c))))))));
}
const legendItem = (cls, label) => h('span', { class: 'lgd' }, h('i', { class: 'sw ' + cls }), label);

function chartsSection(ctx, st, view, out) {
  return h('section', { class: 'stats-sec', 'aria-labelledby': 'charts-h' },
    h('h2', { class: 'eyebrow', id: 'charts-h' }, t('stats.charts')),
    h('div', { class: 'stack' }, choreChart(ctx, view, st), monthlyChart(st), sparkChart(ctx, st, view, out)));
}

function choreChart(ctx, view, st) {
  const people = view.people;
  const W = 360, rowH = 34, labelW = 78, valW = 34, thick = 16, gap = 2;
  const barW = W - labelW - valW;
  const maxT = Math.max(1, ...people.map((p) => p.cleanedTotal));
  const scale = barW / maxT;
  const H = people.length * rowH + 4;
  const desc = people.map((p) => `${p.name}: ${st.shown.map(([c, i]) => `${choreName(c)} ${p.cleaned[i] || 0}`).join(', ')}`).join('. ');
  const svg = S('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('stats.aria.byChore', { list: desc }), 'data-chart': 'chore' });
  people.forEach((p, r) => {
    const y = r * rowH + (rowH - thick) / 2 + 2;
    svg.append(S('text', { x: 0, y: y + thick / 2, dy: '.35em', class: 'ax-name' }, clip(p.name, 11)));
    const segs = st.shown.map(([c, i]) => ({ c, v: p.cleaned[i] || 0 })).filter((s) => s.v > 0);
    let x = labelW;
    segs.forEach((s, k) => {
      const full = s.v * scale; const last = k === segs.length - 1;
      const w = last ? full : Math.max(1, full - gap);
      const rad = last ? Math.min(4, w / 2) : 0;
      svg.append(S('path', { d: rr(x, y, w, thick, [0, rad, rad, 0]), class: cSeg(ctx, s.c) }, S('title', null, t('stats.chartChore', { name: p.name, chore: choreName(s.c), n: s.v }))));
      if (w >= 20) svg.append(S('text', { x: x + w / 2, y: y + thick / 2, dy: '.35em', class: 'seg-txt', 'text-anchor': 'middle' }, s.v));
      x += full;
    });
    svg.append(S('text', { x: Math.max(x, labelW) + 6, y: y + thick / 2, dy: '.35em', class: 'val-txt' }, p.cleanedTotal));
  });
  const table = dataTable([t('stats.person'), ...st.shown.map(([c]) => choreName(c)), t('stats.col.total')], people.map((p) => [p.name, ...st.shown.map(([, i]) => p.cleaned[i] || 0), p.cleanedTotal]));
  return h('div', { class: 'card chart-card', 'data-card': 'chore' }, h('h3', { class: 'chart-title' }, t('stats.byChore')),
    h('div', { class: 'legend' }, st.shown.map(([c]) => legendItem(cSeg(ctx, c), choreName(c)))), svg, table);
}

function monthlyChart(st) {
  const months = st.monthly;
  const W = 360, H = 180, L = 30, R = 6, T = 18, B = 24;
  const pw = W - L - R, ph = H - T - B;
  const totals = months.map((m) => m.done + m.skipped);
  const { top, step } = niceScale(Math.max(0, ...totals));
  const y = (v) => T + ph - (v / top) * ph;
  const slot = pw / Math.max(1, months.length);
  const bw = Math.min(24, slot * 0.62);
  const desc = months.map((m) => t('stats.chartMonth', { month: monthLabel(m.month), done: m.done, skipped: m.skipped })).join('. ');
  const svg = S('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('stats.aria.monthly', { list: desc }), 'data-chart': 'monthly' });
  for (let v = 0; v <= top + 0.001; v += step) {
    svg.append(S('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }), S('text', { x: L - 6, y: y(v), dy: '.35em', 'text-anchor': 'end', class: 'ax-tick' }, Math.round(v)));
  }
  const maxIdx = totals.indexOf(Math.max(...totals));
  months.forEach((m, i) => {
    const cx = L + slot * i + slot / 2; const x = cx - bw / 2;
    const doneH = (m.done / top) * ph, skH = (m.skipped / top) * ph;
    const g = S('g', { 'data-month': m.month }, S('title', null, t('stats.chartMonth', { month: monthLabel(m.month), done: m.done, skipped: m.skipped })));
    const yDone = T + ph - doneH;
    if (m.done > 0) g.append(S('path', { d: rr(x, yDone, bw, doneH, m.skipped ? [0, 0, 0, 0] : [4, 4, 0, 0]), class: 'seg-done' }));
    if (m.skipped > 0) { const hh = Math.max(3, skH - (m.done ? 2 : 0)); g.append(S('path', { d: rr(x, yDone - (m.done ? 2 : 0) - hh, bw, hh, [4, 4, 0, 0]), class: 'seg-skip' })); }
    if (n(i, months.length, maxIdx) && totals[i] > 0) g.append(S('text', { x: cx, y: y(totals[i]) - 5, 'text-anchor': 'middle', class: 'val-txt sm' }, totals[i]));
    g.append(S('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'ax-tick' }, t('mon.' + (Number(m.month.slice(5)) - 1))));
    svg.append(g);
  });
  const table = dataTable([t('stats.col.month'), t('stats.legend.done'), t('stats.skipped')], months.map((m) => [monthLabel(m.month), m.done, m.skipped]));
  return h('div', { class: 'card chart-card', 'data-card': 'monthly' }, h('h3', { class: 'chart-title' }, t('stats.monthly')),
    h('div', { class: 'legend' }, legendItem('seg-done', t('stats.legend.done')), legendItem('seg-skip', t('stats.skipped'))), svg, table);
}
/** Etichetta il totale solo sull'ultimo mese e sul massimo (o su tutti se sono pochi). */
function n(i, len, maxIdx) { return len <= 6 || i === len - 1 || i === maxIdx; }

function sparkChart(ctx, st, view, out) {
  const ids = view.people.map((p) => p.id);
  const { rows, series } = weeklySeries(out, st, ids);
  const W = 200, H = 40, padX = 8, base = 34, top = 6;
  const maxV = Math.max(2, ...ids.flatMap((id) => series[id].map((s) => s.v || 0)));
  const x = (i) => (rows.length <= 1 ? W / 2 : padX + (i * (W - 2 * padX)) / (rows.length - 1));
  const y = (v) => base - (v / maxV) * (base - top);
  const list = h('ul', { class: 'spark-list' });
  for (const p of view.people) {
    const s = series[p.id];
    const col = ctx.color(p.id);
    const total = s.reduce((a, q) => a + (q.v || 0), 0);
    const summary = total === 1 ? t('stats.sparkSummary1') : t('stats.sparkSummary', { n: total });
    const desc = s.map((q) => (q.away ? t('stats.away') : q.v) + (q.skip ? ' (' + t('stats.skipDot') + ')' : '')).join(', ');
    const svg = S('svg', { class: 'chart spark', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t('stats.aria.spark', { name: p.name, list: desc }), 'data-spark': p.id });
    svg.append(S('line', { x1: padX, x2: W - padX, y1: base, y2: base, class: 'grid' }));
    let d = ''; let pen = false;
    s.forEach((q, i) => { if (q.v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${num(x(i))} ${num(y(q.v))}`; pen = true; });
    if (d) svg.append(S('path', { d, fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    s.forEach((q, i) => { if (q.skip && q.v !== null) svg.append(S('circle', { cx: x(i), cy: y(q.v), r: 4, class: 'dot-skip' }, S('title', null, `${fmtWeek(q.sunday)} · ${t('stats.skipDot')}`))); });
    const lastI = s.map((q) => q.v !== null).lastIndexOf(true);
    if (lastI >= 0) svg.append(S('circle', { cx: x(lastI), cy: y(s[lastI].v), r: 4, fill: col, class: 'dot-end' }, S('title', null, `${fmtWeek(s[lastI].sunday)} · ${s[lastI].v}`)));
    list.append(h('li', { class: 'spark-row' }, avatar(p.name, col, 'sm'), h('span', { class: 'sp-name' }, p.name), svg, h('span', { class: 'sp-sum small muted' }, rows.length ? summary : t('stats.sparkNone'))));
  }
  return h('div', { class: 'card chart-card', 'data-card': 'spark' }, h('h3', { class: 'chart-title' }, t('stats.timeline')),
    h('div', { class: 'legend' }, h('span', { class: 'lgd' }, h('i', { class: 'sw dot-skip-sw' }), t('stats.skipDot'))), list,
    h('p', { class: 'small muted' }, t('stats.sparkHint', { n: rows.length })));
}
const fmtWeek = (s) => fmtWeekRange(s);

// ---------------------------------------------------------------- dettaglio persona
function openPerson(ctx, st, p) {
  const tile = (id, label, value, sub) => h('div', { class: 'kpi', 'data-d': id }, h('div', { class: 'v' }, value), h('div', { class: 'k' }, label), sub ? h('div', { class: 'small muted' }, sub) : null);
  const pct = (v) => (v === null || v === undefined ? '–' : v + '%');
  const head = h('div', { class: 'pd-head' }, avatar(p.name, ctx.color(p.id), 'lg'),
    h('div', { class: 'grow' }, h('div', { class: 'pd-name' }, p.name), h('div', { class: 'pd-chips' },
      p.tr ? h('span', { class: 'chip warn' }, icon('crown'), 'TR') : null, p.cdm ? h('span', { class: 'chip bad' }, icon('poo'), 'CDM') : null,
      h('span', { class: 'chip' }, t('stats.position', { n: p.pos })))));
  const grid = h('div', { class: 'kpis pd-kpis' },
    tile('rate', t('stats.rate'), pct(p.rate), p.ownAssigned ? t('stats.ownOf', { a: p.ownDone, b: p.ownAssigned }) : null),
    tile('ontime', t('stats.onTime'), pct(p.onTimeRate)),
    tile('presence', t('stats.presence'), pct(p.presence), p.weeksActive ? t('stats.weeksHome', { a: p.weeksHome, b: p.weeksActive }) : null),
    tile('covers', t('stats.covers'), p.covers), tile('covered', t('stats.covered'), p.covered), tile('rests', t('stats.openRests'), Math.max(0, p.rests)),
    tile('streak', t('stats.streak'), p.streak), tile('best', t('stats.bestStreak'), p.bestStreak), tile('skipped', t('stats.skipped'), p.skipped),
    tile('pen', t('moreY.pen.title'), p.penalties || 0, p.penalties > 0 ? `−${fmtPts(ctx, p.penaltyPoints)} ${t('stats.pts')}` : t('moreY.pen.none')),
    tile('shared', t('moreY.pen.shared'), p.shared || 0));
  const penNote = h('div', { class: 'stack tight', 'data-testid': 'pen-detail' },
    p.penalties > 0 ? h('div', { class: 'note warn' }, icon('alert'), t('moreY.pen.line', { n: p.penalties, pts: fmtPts(ctx, p.penaltyPoints) })) : null,
    h('p', { class: 'small muted' }, t('moreY.pen.rule', { pts: penPts(ctx, ctx.house) })));
  const mkList = h('ul', { class: 'pd-chores' }, st.shown.map(([c, i]) => {
    const open = Math.max(0, p.makeups[i] || 0);
    return h('li', { class: 'pd-chore', 'data-chore': c },
      h('span', { class: 'tile ' + cCls(ctx, c) }, icon(cIcon(ctx, c))),
      h('div', { class: 'grow' }, h('div', { class: 'pd-cn' }, choreName(c)), h('div', { class: 'small muted' }, t('stats.cleanedBy') + ': ' + (p.cleaned[i] || 0))),
      h('span', { class: 'chip ' + (open ? 'warn' : 'ok') }, open ? t('stats.makeupN', { n: open }) : t('stats.noMakeups')));
  }));
  // admin: toglie (o rimette) il badge TR / CDM a questa persona
  const badgeBtn = (kind) => {
    const gained = kind === 'tr' ? p.trRaw : p.cdmRaw; const off = !!(p.badgeOff && p.badgeOff[kind]);
    if (!ctx.isAdmin || (!gained && !off)) return null;
    const label = kind.toUpperCase();
    return h('button', { type: 'button', class: 'btn soft sm', 'data-act': `badge-${kind}`, onclick: async () => {
      try {
        await ctx.actions.setBadgeOff(p.id, kind, !off);
        ctx.toast(t(off ? 'bdg.restored' : 'bdg.removed', { badge: label, name: p.name }), 6000, off ? undefined : { action: { label: t('flow.undo'), onClick: async () => { try { await ctx.actions.setBadgeOff(p.id, kind, false); } catch { ctx.toast(t('error')); } } } });
        sh.close();
      } catch (e) { ctx.toast(e && e.message === 'permission' ? t('err.permission') : t('error')); }
    } }, icon(off ? 'refresh' : 'x'), t(off ? 'bdg.restore' : 'bdg.remove', { badge: label }));
  };
  const badgeRow = [badgeBtn('tr'), badgeBtn('cdm')].filter(Boolean);
  const sh = ctx.sheet({ title: p.name, body: h('div', { class: 'stack pd' }, head, badgeRow.length ? h('div', { class: 'pd-chips', 'data-testid': 'badge-admin' }, badgeRow) : null, p.penalties > 0 ? h('div', { class: 'pd-chips' }, h('span', { class: 'chip warn' }, icon('alert'), t('moreY.pen.chip', { pts: fmtPts(ctx, p.penaltyPoints) }))) : null, grid, h('div', { class: 'lbl' }, t('stats.openMakeupsBy')), mkList, penNote) });
  return sh;
}
