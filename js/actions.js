// Operazioni di alto livello sullo store, con controllo dei permessi. Testabile senza DOM.
import { NOBODY, MAX_SLOTS, choresOf, compute, dayNum, addDays, weekEnd, isSunday, parseResult, DEFAULT_SETTINGS } from './engine.js';
import { PLAN_EXTRA_DAYS, choreIds, newChoreId, uid, randomCode, normCode, feature, nameOf, swapPatch, autoSub, cleanNote, DEFAULT_HOME, weekOfDate, DEFAULT_NOTIF, personById, checklistFor, checklistOwners, staleRequestIds, isRequestStale } from './extras.js';
import { engineHouse } from './store.js';
import { ruleAssigned, finalSwap, diffAssign, applySwap } from './assignlogic.js';

/** Patch completo di una correzione {<choreId>…, credit}: i campi assenti diventano null (con il merge profondo cancellano il valore). */
const adjPatch = (o, ids) => Object.fromEntries([...new Set([...ids, ...Object.keys(o || {}).filter((k) => k !== 'credit')]), 'credit'].map((k) => [k, Number((o || {})[k]) || null]));
const clampEffort = (v) => Math.max(1, Math.min(5, Math.round(Number(v)) || 1));
/** Nome di una mansione: stringa (max 40) oppure {it,en}. */
const cleanChoreName = (n) => (n && typeof n === 'object' ? Object.fromEntries(['it', 'en'].map((l) => [l, String(n[l] || n.it || n.en || '').trim().slice(0, 40)])) : String(n || '').trim().slice(0, 40));

// ---------- PIN admin ----------
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  return hex(await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 120000, hash: 'SHA-256' }, key, 256));
}
export const newSalt = () => randomCode(16);
export async function verifyPin(house, pin) { return !!(house && house.adminHash) && (await hashPin(pin, house.adminSalt)) === house.adminHash; }

// ---------- creazione casa ----------
export async function buildHouse({ id, name, startSunday, roommates, adminPersonId, pin, tz, lang }) {
  const salt = newSalt();
  const rm = roommates.map((r, i) => ({ id: r.id || uid(), name: r.name.trim(), slot: r.slot || i + 1, from: r.from || null, to: r.to || null, ...(!r.to && r.expectedTo ? { expectedTo: r.expectedTo } : {}) }));
  const admin = adminPersonId && rm.find((r) => r.id === adminPersonId || r.name === adminPersonId) ? rm.find((r) => r.id === adminPersonId || r.name === adminPersonId).id : rm[0].id;
  return {
    id, name: name.trim() || 'Casa', startSunday, roommates: rm, settings: { ...DEFAULT_SETTINGS }, features: {}, effort: {}, notif: {}, tasks: [],
    links: { tricount: { url: '', show: true }, whatsapp: { url: '', show: false }, custom: [] }, home: DEFAULT_HOME, lang: lang || 'it',
    tz: tz || 'Europe/Rome', adminSalt: salt, adminHash: await hashPin(pin, salt), adminIds: [admin], createdAt: new Date().toISOString(), version: 1,
  };
}
export function normalizeStartSunday(date) { return isSunday(date) ? date : weekEnd(date); }

// ---------- permessi ----------
export function currentSunday(house, now = new Date()) { return weekOfDate(house, localDate(now)); }
export function localDate(d) { const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }

export class Actions {
  /** ctx: { meId, isAdmin, deviceId, now:()=>Date } */
  constructor(store, ctx) { this.s = store; this.ctx = ctx; if (!ctx.now) ctx.now = () => new Date(); }
  get house() { return this.s.state.house || {}; }
  /** Chiede al server di controllare subito le notifiche (se l'admin ha configurato l'avvio immediato). */
  kick() { try { if (this.ctx.kick) this.ctx.kick(); } catch { /* ignore */ } }
  get me() { return this.ctx.meId; }
  get admin() { return !!this.ctx.isAdmin; }
  today() { return localDate(this.ctx.now()); }
  out() { return compute(engineHouse(this.s.state), this.today(), 12); }
  /** Id delle mansioni della casa (ordine del motore) e indice di una mansione (-1 se non esiste). */
  get choreIds() { return choreIds(this.house); }
  ci(chore) { return this.choreIds.indexOf(chore); }
  row(sunday) { return this.out().rows.find((r) => r.sunday === sunday); }

  // ---- permessi (usati anche dalla UI per mostrare/nascondere) ----
  canResult(sunday, chore, value) {
    if (this.admin) return true;
    const f = (k) => feature(this.house, k);
    if (!this.me || !f('selfDone')) return false;
    const r = this.row(sunday); if (!r) return false;
    const a = r.assigned[this.ci(chore)];
    const age = dayNum(this.today()) - dayNum(sunday);
    if (age > 21) return false;                                     // storico vecchio: solo admin
    const p = parseResult(value);
    if (p.kind === 'done') return a === this.me;
    if (p.kind === '') return a === this.me || (((this.s.state.weeks[sunday] || {}).resultBy || {})[chore] === this.me);  // annulla: l'assegnato o chi aveva segnato
    if (p.kind === 'by') return (p.id === this.me && a !== this.me) || (a === this.me && f('coverOthers'));
    return false;                                                    // saltato / saltato(nome): solo admin
  }
  canAway(personId) { return this.admin || (!!this.me && personId === this.me && feature(this.house, 'selfAway')); }
  canPlan(sunday, chore) { if (!feature(this.house, 'planDay')) return false; if (this.admin) return true; const r = this.row(sunday); return !!r && !!this.me && r.assigned[this.ci(chore)] === this.me; }
  canTrip(personId) { return feature(this.house, 'trips') && (this.admin || personId === this.me); }
  canTask(sunday, chore) {   // l'assegnato, l'admin, o chi è responsabile di un arretrato di quella mansione
    if (this.admin) return true; if (!this.me) return false;
    const row = this.row(sunday); if (row && row.assigned[this.ci(chore)] === this.me) return true;
    try { const weeks = { ...(this.s.state.weeks || {}) }; return checklistOwners({ ...this.house, weeks }, this.out(), weeks, sunday).some((x) => x.chore === chore && x.owner === this.me); } catch { return false; }
  }
  need(ok) { if (!ok) throw new Error('permission'); }

  // ---- registro ----
  log(type, p = {}) {
    return this.s.setDoc('log', uid(), { at: this.ctx.now().toISOString(), by: this.me || (this.admin ? 'admin' : ''), type, p });
  }

  // ---- turni ----
  async setResult(sunday, chore, value) {
    this.need(this.canResult(sunday, chore, value));
    this.validResult(sunday, chore, value);
    const at = this.ctx.now().toISOString();
    const vol = (this.weekDoc(sunday).volunteer || {})[chore];
    const keepVol = vol && value === 'by:' + vol;      // il segno «volontario» vale solo finché il risultato dice che ha pulito lui
    await this.s.setDoc('weeks', sunday, { result: { [chore]: value || null }, resultAt: { [chore]: value ? at : null }, resultBy: { [chore]: value ? (this.me || 'admin') : null }, ...(vol && !keepVol ? { volunteer: { [chore]: null } } : {}) });
    const p = parseResult(value);
    const type = p.kind === 'done' ? 'done' : p.kind === 'by' ? 'cover' : p.kind === '' ? 'reset' : 'skipped';
    await this.log(type, { week: sunday, chore, who: p.id || null });
  }
  /**
   * Valori ammessi per un risultato: '' (togli), 'done', 'skipped', 'by:ID', 'skipped:ID' con ID coinquilino; serve una persona assegnata
   * (con «Nessuno questa settimana» non c'è nulla da registrare) e «saltato anche ID» non può essere l'assegnato (conterebbe due volte il debito).
   */
  validResult(sunday, chore, value) {
    const c = this.ci(chore); if (c < 0) throw new Error('invalid');   // mansione inesistente (id non in choresOf)
    if (!value) return;
    const p = parseResult(value);
    if (!p.kind || (p.id !== undefined && !personById(this.house, p.id))) throw new Error('invalid');
    const row = this.row(sunday); const a = row && row.assigned[c];
    if (!a || (p.kind === 'skippedBy' && p.id === a)) throw new Error('invalid');
  }
  // ---- completamento con checklist, annulla, volontari, sostituzioni, ritardi ----
  weekDoc(sunday) { return (this.s.state.weeks || {})[sunday] || {}; }
  /** Voci di checklist ancora da spuntare per una mansione di una settimana. */
  pendingChecklist(sunday, chore, { all = false } = {}) {
    if (!feature(this.house, 'tasks')) return [];   // funzione spenta: nessun blocco
    const weeks = { ...(this.s.state.weeks || {}) }; const eh = { ...this.house, weeks }; const out = this.out();
    const row = out.rows.find((r) => r.sunday === sunday); const assignee = row && row.assigned[this.ci(chore)];
    return checklistOwners(eh, out, weeks, sunday)
      .filter((x) => x.chore === chore && x.status !== 'done' && (all || x.owner === assignee))   // gli arretrati di un altro (se a casa) non bloccano chi ha la mansione ora
      .map((x) => ({ id: x.task.id, text: x.task.text, status: x.status, owner: x.owner, reason: x.reason }));
  }
  /**
   * Segna una mansione come fatta (value 'done' oppure 'by:ID') verificando la checklist.
   * Se mancano voci e !force → { ok:false, missing } e non scrive nulla. Con force scrive e segnala "incompleto".
   */
  async completeChore(sunday, chore, { value = 'done', force = false, checkAll = false } = {}) {
    this.need(this.canResult(sunday, chore, value));
    const missing = this.pendingChecklist(sunday, chore);
    if (missing.length && checkAll) {
      const at = this.ctx.now().toISOString(); const done = {};
      for (const m of missing) done[m.id] = { by: this.me || 'admin', at };
      await this.s.setDoc('weeks', sunday, { tasksDone: done });
      return this.completeChore(sunday, chore, { value, force });
    }
    if (missing.length && !force) return { ok: false, missing };
    await this.s.setDoc('weeks', sunday, { incomplete: { [chore]: missing.length ? missing.map((m) => m.text) : null } });
    await this.setResult(sunday, chore, value);
    if (missing.length) await this.log('incomplete', { week: sunday, chore, n: missing.length });
    return { ok: true, missing };
  }
  /** Annulla un "fatto" segnato per errore (torna "da fare"). */
  async undoResult(sunday, chore) {
    await this.setResult(sunday, chore, '');
    await this.s.setDoc('weeks', sunday, { incomplete: { [chore]: null }, volunteer: { [chore]: null } });
  }
  /** Qualcuno pulisce una mansione che non gli spetta, di sua iniziativa: segnalato all'assegnato. */
  async volunteer(sunday, chore, { force = false, checkAll = false } = {}) {
    const row = this.row(sunday); const a = row && row.assigned[this.ci(chore)];
    this.need(!!this.me && !!a && a !== this.me);
    const r = await this.completeChore(sunday, chore, { value: 'by:' + this.me, force, checkAll });
    if (!r.ok) return r;
    await this.s.setDoc('weeks', sunday, { volunteer: { [chore]: this.me } });
    await this.log('volunteer', { week: sunday, chore, who: a });
    await this.notice(a, 'volunteer', { week: sunday, chore });
    return r;
  }
  /** Messaggio informativo (push alla prossima esecuzione del server). */
  async notice(toId, code, p = {}) {
    if (!toId || toId === this.me) return;
    await this.s.setDoc('requests', 'n' + uid(), { kind: 'notice', code, to: toId, from: this.me || 'admin', ...p, status: 'info', at: this.ctx.now().toISOString() });
  }
  /**
   * Pulizia: le richieste (sostituzione, offerta, scambio) ancora «in attesa» su una settimana chiusa da più di `days` giorni (14) vengono tolte.
   * (Prima di allora restano visibili nella sezione «Scadute» della pagina Richieste, ma non contano nei badge e non si possono più accettare.)
   * Una sola scrittura, solo se serve; idempotente (più dispositivi possono farla insieme). Ritorna gli id tolti. Solo admin.
   */
  async expireStaleRequests({ days = 14, only = null } = {}) {
    this.need(this.admin);
    let ids = staleRequestIds(this.s.state.requests, this.today(), days);
    if (only) ids = ids.filter((id) => only.includes(id));
    if (!ids.length) return [];
    await this.s.write(ids.map((id) => ({ coll: 'requests', id, del: true })));
    return ids;
  }
  /** L'assegnato chiede una sostituzione (a una persona precisa o a chiunque). */
  async requestCover({ week, chore, to = null, terms = 'repay', note = '' }) {
    const row = this.row(week); this.need(feature(this.house, 'requests') && !!row && (this.admin || row.assigned[this.ci(chore)] === this.me));
    const id = uid(); const from = row.assigned[this.ci(chore)];
    if (!from) throw new Error('invalid');                    // «Nessuno questa settimana»: non c'è un turno da far coprire
    await this.s.setDoc('requests', id, { kind: 'cover', week, chore, from, to, terms: 'repay', ...(cleanNote(note) ? { note: cleanNote(note) } : {}), status: 'pending', at: this.ctx.now().toISOString() });
    return id;
  }
  /** Qualcuno si offre di fare il turno di un altro: serve il consenso dell'assegnato. */
  /** Sempre «con recupero» (regole del foglio: chi pulisce guadagna il riposo, l'assegnato recupera). Il «regalo» senza recupero non esiste più. */
  async offerCover({ week, chore, terms = 'repay' }) {
    const row = this.row(week); const a = row && row.assigned[this.ci(chore)];
    this.need(feature(this.house, 'requests') && !!this.me && !!a && a !== this.me);
    const id = uid();
    await this.s.setDoc('requests', id, { kind: 'offer', week, chore, from: this.me, to: a, terms: 'repay', status: 'pending', at: this.ctx.now().toISOString() });
    return id;
  }
  /** Risposta a una richiesta di sostituzione/offerta. Accettando, il turno risulta "concordato" con quella persona. */
  async answerCover(reqId, accept) {
    const rq = this.s.state.requests[reqId]; this.need(!!rq && (rq.kind === 'cover' || rq.kind === 'offer'));
    if (rq.status === 'expired' || isRequestStale(rq, this.out().rows, this.today())) throw new Error('expired');   // settimana chiusa: il turno non si può più concordare
    this.need(rq.status === 'pending');
    if (rq.kind === 'cover') this.need(!!this.me && rq.from !== this.me && (!rq.to || rq.to === this.me));
    else this.need(this.admin || rq.to === this.me);
    if (!accept) { await this.s.setDoc('requests', reqId, { status: 'declined', answeredAt: this.ctx.now().toISOString(), notifiedAnswer: false }); return; }
    const who = rq.kind === 'cover' ? this.me : rq.from;
    // l'assegnato resta tale finché chi lo fa non segna "ha pulito X" (recupero + riposo secondo le regole del foglio)
    await this.s.setDoc('weeks', rq.week, { agreed: { [rq.chore]: who }, ...(rq.note ? { agreedNote: { [rq.chore]: { text: cleanNote(rq.note), by: rq.from } } } : {}) });
    await this.s.setDoc('requests', reqId, { status: 'accepted', by: who, answeredAt: this.ctx.now().toISOString(), notifiedAnswer: false });
    await this.log('agreed', { week: rq.week, chore: rq.chore, who, terms: rq.terms || 'repay' });
  }
  /** L'admin sceglie chi deve fare una mansione non svolta/da coprire. */
  async assignCover(sunday, chore, personId) {
    this.need(this.admin);
    await this.s.setDoc('weeks', sunday, { agreed: { [chore]: personId || null } });
    if (personId) { await this.log('agreed', { week: sunday, chore, who: personId }); await this.notice(personId, 'assigned', { week: sunday, chore }); }
  }
  /** Toglie l'accordo («passato a X») su una mansione: chi lo ha creato (l'assegnato) o l'admin. */
  async clearAgreed(sunday, chore) {
    const row = this.row(sunday); const assigned = row && row.assigned[this.ci(chore)];
    this.need(!!row && !!assigned && (this.admin || assigned === this.me));
    await this.s.setDoc('weeks', sunday, { agreed: { [chore]: null }, agreedNote: { [chore]: null } });
  }
  /**
   * «Non posso questa settimana»: il turno passa in automatico al sostituto più equo (quello suggerito dalle regole del foglio, come se
   * chi non può non ci fosse). Chi non può resta l'assegnato: se l'altro lo fa («ha pulito X») o nessuno lo fa, il debito è suo e lo recupera
   * nelle settimane dopo (di solito con un turno doppio). Ritorna l'id del sostituto.
   */
  async autoCover(sunday, chore, note = '') {
    const row = this.row(sunday); const c = this.ci(chore);
    const assigned = row && row.assigned[c];
    this.need(!!row && !!assigned && !row.closed && !row.res[c].kind && (this.admin || assigned === this.me));
    const sub = autoSub(row, c);
    if (!sub) throw new Error('nosub');
    const nt = cleanNote(note);
    await this.s.setDoc('weeks', sunday, { agreed: { [chore]: sub }, agreedNote: { [chore]: nt ? { text: nt, by: assigned } : null } });
    await this.log('agreed', { week: sunday, chore, who: sub, terms: 'auto' });
    await this.notice(sub, 'assigned', { week: sunday, chore, ...(nt ? { note: nt } : {}) });
    this.kick();
    return sub;
  }
  /** "Pulirò in ritardo": annuncia quando (entro 14 giorni dopo la domenica). */
  async setDelay(sunday, chore, date) {
    const row = this.row(sunday); this.need(!!row && (this.admin || row.assigned[this.ci(chore)] === this.me));
    if (date && !(dayNum(date) > dayNum(sunday) && dayNum(date) <= dayNum(sunday) + 14)) throw new Error('invalid');
    const before = ((this.weekDoc(sunday).delay || {})[chore]) || '';
    await this.s.setDoc('weeks', sunday, { delay: { [chore]: date || null } });
    if (date) await this.log('delay', { week: sunday, chore, day: date });
    await this.clearMakeup(sunday, chore);
    const mk = date ? await this.planMakeup(sunday, chore, date) : null;
    // «X pulirà i pavimenti in ritardo martedì 15»: avviso a tutti gli altri (chi è liberato dal recupero programmato ha già il suo avviso)
    if (date && date !== before) {
      const who = row.assigned[this.ci(chore)];
      for (const id of row.nm.filter(Boolean)) if (id !== who && !(mk && mk.freed === id)) await this.notice(id, 'delay', { week: sunday, chore, who, date });
    }
  }

  /**
   * Recupero programmato: chi ha dimenticato un turno e annuncia «lo recupero il [data]» libera chi, nel frattempo, avrebbe dovuto farlo
   * (inutile pulire due volte a pochi giorni). Se la data cade nel giorno di tolleranza dopo la fine di una settimana successiva, il turno di
   * quella settimana viene assegnato a chi recupera (assegnazione manuale = per il motore è il suo turno di recupero: lo salda facendolo) e
   * l'altra persona viene avvisata, senza debiti. Se chi recupera poi non pulisce, il suo debito resta.
   */
  async planMakeup(sunday, chore, date) {
    const g = (this.house.settings && this.house.settings.grace) ?? DEFAULT_SETTINGS.grace;
    const c = this.ci(chore); const out = this.out();
    const X = (out.rows.find((r) => r.sunday === sunday) || {}).assigned?.[c];
    let target = '';
    for (let k = 1; k <= Math.max(1, g); k++) { const s2 = addDays(date, -k); if (isSunday(s2) && dayNum(s2) > dayNum(sunday)) { target = s2; break; } }
    if (!X || !target) return null;
    const row = out.rows.find((r) => r.sunday === target);
    const Y = row && row.assigned[c];
    if (!row || !Y || Y === X || row.res[c].kind || row.swapped[c] || !row.nm.includes(X)) return null;
    await this.s.setDoc('weeks', target, { swap: { [chore]: X }, autoMakeup: { [chore]: { by: X, from: sunday, date, prev: Y } } });
    await this.log('makeup', { week: target, chore, who: X, day: date });
    await this.notice(Y, 'makeupFree', { week: target, chore, who: X, date });
    return { week: target, freed: Y };
  }
  /** Annulla i recuperi programmati creati da un annuncio di ritardo (data tolta o cambiata): il turno torna a chi lo aveva. */
  async clearMakeup(sunday, chore) {
    for (const [wk, w] of Object.entries(this.s.state.weeks || {})) {
      const m = (w.autoMakeup || {})[chore];
      if (!m || m.from !== sunday) continue;
      if ((w.result || {})[chore]) continue;                     // recupero già registrato: la storia non cambia
      const mine = (w.swap || {})[chore] === m.by;               // se l'admin nel frattempo ha assegnato a mano, la sua scelta resta
      await this.s.setDoc('weeks', wk, { ...(mine ? { swap: { [chore]: null } } : {}), autoMakeup: { [chore]: null } });
    }
  }

  async setAway(sunday, personId, away) {
    this.need(this.canAway(personId));
    await this.s.setDoc('weeks', sunday, { awayMap: { [personId]: away ? true : null } });
    await this.log(away ? 'away' : 'back', { week: sunday, who: personId });
  }
  async setEveryoneAway(sunday, on) { this.need(this.admin); await this.s.setDoc('weeks', sunday, { everyone: on ? true : null }); }
  async setPlanDay(sunday, chore, date) {
    this.need(this.canPlan(sunday, chore));
    if (date && !(dayNum(date) >= dayNum(sunday) - 6 && dayNum(date) <= dayNum(sunday) + PLAN_EXTRA_DAYS)) throw new Error('invalid');   // dalla settimana fino a martedì dopo
    await this.s.setDoc('weeks', sunday, { plan: { [chore]: date || null } });
    if (date) await this.log('plan', { week: sunday, chore, day: date });
  }
  async setNote(sunday, text) { this.need(this.admin || !!this.me); await this.s.setDoc('weeks', sunday, { note: text || null }); }
  async setSwap(sunday, swap) { this.need(this.admin); await this.s.setDoc('weeks', sunday, { swap }); }
  async clearSwap(sunday) { this.need(this.admin); await this.s.setDoc('weeks', sunday, { swap: null }); }
  /**
   * Assegnazione manuale della settimana (solo admin): `wanted` = { floor|bathroom|kitchen: personId | '' | null }.
   * Senza `merge` sostituisce tutto lo swap della settimana (le mansioni non indicate tornano «come da regole»);
   * con `merge` tocca solo le mansioni indicate. Una persona uguale a quella delle regole non crea override (salvo `explicit`).
   * Valida gli id (devono essere persone attive in quella settimana). Ritorna { prev, swap, changes } (prev serve per Annulla).
   */
  async setWeekAssignments(sunday, wanted, { merge = false, explicit = false, logText = '' } = {}) {
    this.need(this.admin);
    const eh = engineHouse(this.s.state);
    const row = compute(eh, this.today(), 26).rows.find((r) => r.sunday === sunday);
    if (!row) throw new Error('invalid');
    const active = new Set(row.nm.filter(Boolean));
    const w = wanted && typeof wanted === 'object' ? wanted : {};
    const ids = this.choreIds;
    for (const c of Object.keys(w)) if (!ids.includes(c)) throw new Error('invalid');
    for (const c of ids) if (w[c] && w[c] !== NOBODY && (typeof w[c] !== 'string' || !active.has(w[c]))) throw new Error('invalid');
    const prev = { ...(this.weekDoc(sunday).swap || {}) };
    const ruled = ruleAssigned(eh, this.today(), sunday);
    const { patch, swap } = finalSwap({ existing: prev, ruled, wanted: w, merge, explicit, ids });
    const changes = diffAssign(row.assigned, applySwap(ruled, swap, ids), ids);
    await this.s.setDoc('weeks', sunday, { swap: Object.keys(swap).length ? patch : null });
    await this.log('assign', { week: sunday, text: logText || changes.map((x) => `${x.chore}: ${x.to}`).join(', ') || sunday, n: changes.length });
    return { prev, swap, changes };
  }
  /**
   * Correzione manuale (solo admin) di recuperi e riposi di una persona: `delta` = { floor, bathroom, kitchen, credit } (interi, + aggiunge, − toglie).
   * Si scrive in `weeks/{domenica}.adj` (vedi engine.js) sulla settimana corrente se non ha ancora risultati, altrimenti sulla prossima: vale da lì in poi,
   * la storia non cambia. I totali non scendono sotto zero. Ritorna { week, applied, prev } (`applied` = delta davvero applicato, `prev` serve per Annulla).
   */
  /**
   * Riga del motore su cui si scrivono le correzioni (la corrente se non ha risultati, altrimenti la prossima): i numeri da MOSTRARE nel pannello
   * «Recuperi e riposi» sono i suoi `debts`/`credits`, altrimenti dopo un «+» il numero non cambia (la correzione vale dalla settimana dopo).
   */
  balanceRow(out = this.out()) {
    const rows = out.rows;
    let i = rows.findIndex((r) => r.isCur);
    if (i < 0) i = Math.max(0, rows.findIndex((r) => !r.closed));
    if (rows[i] && rows[i].res.some((x) => x.kind)) i++;
    return rows[i] || null;
  }
  async adjustBalance(personId, delta = {}, { logText = '' } = {}) {
    this.need(this.admin);
    const row = this.balanceRow(); if (!row) throw new Error('invalid');
    const slot = row.nm.indexOf(personId); if (slot < 0) throw new Error('invalid');
    const cur = { ...((this.weekDoc(row.sunday).adj || {})[personId] || {}) };
    const applied = {}; const next = { ...cur };
    const ids = row.chores || this.choreIds;
    const have = { ...Object.fromEntries(ids.map((c, k) => [c, row.debts[slot][k]])), credit: Math.max(0, row.credits[slot]) };
    for (const k of [...ids, 'credit']) {
      const d = Math.trunc(+delta[k]) || 0; if (!d) continue;
      const a = Math.max(-have[k], Math.min(d, 99));        // non scendere sotto zero
      if (!a) continue;
      applied[k] = a; next[k] = (Number(cur[k]) || 0) + a;
      if (!next[k]) delete next[k];
    }
    if (!Object.keys(applied).length) return { week: row.sunday, applied, prev: cur };
    await this.s.setDoc('weeks', row.sunday, { adj: { [personId]: adjPatch(next, ids) } });
    await this.log('adjust', { week: row.sunday, who: personId, d: applied, text: logText || Object.entries(applied).map(([k, v]) => `${k}: ${v > 0 ? '+' : ''}${v}`).join(', ') });
    return { week: row.sunday, applied, prev: cur };
  }
  /** Annulla un adjustBalance (ripristina la correzione precedente di quella persona in quella settimana). */
  async restoreAdjust(week, personId, prev) {
    this.need(this.admin);
    await this.s.setDoc('weeks', week, { adj: { [personId]: adjPatch(prev || {}, this.choreIds) } });
  }
  /** Toglie (off=true) o rimette il badge TR/CDM a una persona (solo admin): `house.badgeOff`. Il badge guadagnato per le regole resta calcolato, ma non si mostra. */
  async setBadgeOff(personId, kind, off = true) {
    this.need(this.admin);
    if (!['tr', 'cdm'].includes(kind) || !(this.house.roommates || []).some((r) => r.id === personId)) throw new Error('invalid');
    await this.s.setHouse({ badgeOff: { [personId]: { [kind]: off ? true : null } } });
    await this.log('badge', { who: personId, text: `${kind.toUpperCase()} ${off ? '−' : '+'}` });
  }
  async toggleTask(sunday, taskId, chore, done) {
    this.need(this.canTask(sunday, chore));
    await this.s.setDoc('weeks', sunday, { tasksDone: { [taskId]: done ? { by: this.me || 'admin', at: this.ctx.now().toISOString() } : null } });
    const t = (this.house.tasks || []).find((x) => x.id === taskId);
    if (done && t) await this.log('task', { text: t.text });
  }

  // ---- scambi turno ----
  async requestSwap({ week, myChore, otherId, otherChore }) {
    this.need(!!this.me && feature(this.house, 'requests'));
    const id = uid();
    await this.s.setDoc('requests', id, { week, from: this.me, to: otherId, fromChore: myChore, toChore: otherChore, status: 'pending', at: this.ctx.now().toISOString() });
    return id;
  }
  async answerSwap(reqId, accept) {
    const rq = this.s.state.requests[reqId]; this.need(rq && (rq.to === this.me || this.admin));
    this.need(rq.status === 'pending');                       // già accettato/rifiutato (es. vecchia notifica, doppio tocco)
    if (!accept) return this.s.setDoc('requests', reqId, { status: 'declined', answeredAt: this.ctx.now().toISOString() });
    const row = this.row(rq.week); this.need(!!row);
    // settimana chiusa, o nel frattempo i turni sono cambiati (l'admin ha riassegnato): lo scambio toglierebbe il turno a un terzo
    if (isRequestStale(rq, this.out().rows, this.today()) || row.assigned[this.ci(rq.fromChore)] !== rq.from || row.assigned[this.ci(rq.toChore)] !== rq.to) throw new Error('expired');
    const patch = swapPatch(row, { chore: rq.fromChore, personId: rq.from }, { chore: rq.toChore, personId: rq.to });
    await this.s.setDoc('weeks', rq.week, { swap: patch });
    await this.s.setDoc('requests', reqId, { status: 'accepted', answeredAt: this.ctx.now().toISOString() });
    await this.log('swap', { week: rq.week, chore: rq.fromChore, who: rq.to });
  }
  async cancelSwap(reqId) { const rq = this.s.state.requests[reqId]; this.need(rq && (rq.from === this.me || this.admin)); await this.s.delDoc('requests', reqId); }

  // ---- assenze/viaggi ----
  async addTrip({ personId, from, to, note }) {
    this.need(this.canTrip(personId));
    if (to && dayNum(to) <= dayNum(from)) throw new Error('invalid');
    const id = uid();
    await this.s.setDoc('trips', id, { personId, from, to: to || null, note: note || null, by: this.me || 'admin', at: this.ctx.now().toISOString() });
    await this.log('trip', { who: personId });
    return id;
  }
  async removeTrip(id) { const t = this.s.state.trips[id]; this.need(t && this.canTrip(t.personId)); await this.s.delDoc('trips', id); }

  // ---- compiti condivisi (spazzatura, ecc.) ----
  async completeShared(taskId) {
    this.need(!!this.me || this.admin);
    const t = (this.house.shared || []).find((x) => x.id === taskId); this.need(!!t);
    const st = ((this.house.sharedState || {})[taskId]) || {};
    const history = [...(st.history || []), { by: this.me || 'admin', at: this.ctx.now().toISOString() }].slice(-30);
    await this.s.setHouse({ sharedState: { [taskId]: { history } } });
    await this.log('shared', { text: t.text });
  }
  /** Annulla l'ultimo "fatto" (solo chi l'ha segnato o l'admin). */
  async undoShared(taskId) {
    const st = ((this.house.sharedState || {})[taskId]) || {}; const history = [...(st.history || [])];
    const last = history[history.length - 1]; this.need(!!last && (this.admin || last.by === this.me));
    history.pop(); await this.s.setHouse({ sharedState: { [taskId]: { history } } });
  }
  async saveShared(list) {
    this.need(this.admin);
    const clean = list.map((t) => ({ id: t.id || uid(), text: String(t.text || '').trim().slice(0, 60), every: Math.max(1, Math.min(60, parseInt(t.every, 10) || 1)), enabled: t.enabled !== false })).filter((t) => t.text);
    await this.s.setHouse({ shared: clean });
  }

  // ---- scorte ----
  async addNeed(text, urgent = false) {
    this.need(!!this.me || this.admin);
    const clean = String(text || '').trim().slice(0, 80); if (!clean) throw new Error('invalid');
    const id = uid(); await this.s.setDoc('needs', id, { text: clean, urgent: !!urgent, by: this.me || 'admin', at: this.ctx.now().toISOString(), done: false });
    await this.log('need', { text: clean }); this.kick(); return id;
  }
  async setNeedDone(id, done) { await this.s.setDoc('needs', id, { done: !!done, doneBy: done ? (this.me || 'admin') : null, doneAt: done ? this.ctx.now().toISOString() : null }); if (done) this.kick(); }
  async removeNeed(id) { await this.s.delDoc('needs', id); }
  /** Rimette in lista voci già note (annulla di «Svuota»): `list` = [{id, text, urgent, by, at, done, doneBy, doneAt}]. Una sola scrittura. */
  async restoreNeeds(list) {
    this.need(!!this.me || this.admin);
    const ops = (list || []).filter((x) => x && x.id && x.text).map(({ id, ...data }) => ({ coll: 'needs', id, data, set: true }));
    if (ops.length) await this.s.write(ops);
  }
  async clearBought() { const ops = Object.entries(this.s.state.needs).filter(([, n]) => n.done).map(([id]) => ({ coll: 'needs', id, del: true })); if (ops.length) await this.s.write(ops); }

  // ---- ultimo che esce ----
  async setLastOut(itemId, on) {
    this.need(!!this.me || this.admin);
    await this.s.setHouse({ lastOut: { checked: { [itemId]: on ? { by: this.me || 'admin', at: this.ctx.now().toISOString() } : null } } });
  }
  async resetLastOut() { this.need(!!this.me || this.admin); await this.s.setHouse({ lastOut: { checked: null, doneBy: null } }); }
  async finishLastOut() { this.need(!!this.me || this.admin); await this.s.setHouse({ lastOut: { doneBy: this.me || 'admin', doneAt: this.ctx.now().toISOString() } }); }

  // ---- admin ----
  async setHouse(patch) {
    this.need(this.admin);
    // chi cambia le regole (o le rende obbligatorie) le ha appena scritte: non rimandarlo alla schermata "leggi le regole"
    const ack = !!(this.me && patch && ((patch.rules && patch.rules.version) || patch.requireRules === true));
    const v = ack ? String((patch.rules && patch.rules.version) || this.rulesVersion()) : null;
    if (ack && this.ctx.localRulesAckSave) this.ctx.localRulesAckSave(v);   // prima della scrittura: il rerender non deve vedere "non letto"
    await this.s.setHouse(patch);
    if (ack) await this.touchMember({ rulesAck: { version: v, at: this.ctx.now().toISOString() } }).catch(() => {});
  }
  /**
   * Salva l'elenco delle mansioni (solo admin): `list` = [{id?, name, icon, effort 1-5}] nell'ordine voluto (è l'ordine del motore).
   * Senza id (o con id nuovo) = mansione nuova: id `c_<random>` e `from` = lunedì della settimana prossima (niente debiti nel passato).
   * Una mansione esistente che non compare più non si cancella (servirebbe allo storico): riceve `to` = domenica scorsa, quindi
   * sparisce dalla settimana corrente in poi; se non era mai entrata in turno (from futuro) si toglie davvero.
   * Una mansione con `to` già passato che ricompare nell'elenco torna in turno dalla settimana prossima. Ritorna l'elenco salvato.
   */
  async saveChores(list) {
    this.need(this.admin);
    const cur = currentSunday(this.house, this.ctx.now());
    const next = addDays(cur, 1), lastSun = addDays(cur, -7);
    const old = choresOf(this.house); const oldById = Object.fromEntries(old.map((c) => [c.id, c]));
    const oldPos = Object.fromEntries(old.map((c, i) => [c.id, i]));
    const out = []; const seen = new Set();
    for (const x of list || []) {
      if (!x) continue;
      const name = cleanChoreName(x.name);
      const o = x.id && oldById[x.id];
      if (!o && !(typeof name === 'string' ? name : name.it || name.en)) continue;   // nuova senza nome: ignorata
      const id = o ? x.id : (x.id && /^c_[a-z0-9]{4,16}$/.test(x.id) && !seen.has(x.id) ? x.id : newChoreId());
      if (seen.has(id)) continue; seen.add(id);
      const c = { id, name: o && !x.name ? o.name : name, icon: String(x.icon || (o && o.icon) || 'dot').slice(0, 24), effort: clampEffort(x.effort ?? (o && o.effort)) };
      if (!o) c.from = next;
      else { if (o.from) c.from = o.from; if (o.to && dayNum(o.to) >= dayNum(cur) - 6) c.to = o.to; else if (o.to) c.from = next; }
      out.push(c);
    }
    for (const o of old) {
      if (seen.has(o.id)) continue;
      if (o.from && dayNum(o.from) > dayNum(cur)) continue;          // mai entrata in turno: si toglie davvero
      const item = { id: o.id, name: o.name, icon: o.icon, effort: o.effort, ...(o.from ? { from: o.from } : {}), to: o.to && o.to < lastSun ? o.to : lastSun };
      // resta nella sua posizione rispetto alle altre mansioni già esistenti: l'ordine di choresOf decide anche le settimane
      // passate, spostarla in fondo riscriverebbe lo storico (es. togliendo «Pavimenti», la prima)
      const k = out.findIndex((c) => c.id in oldPos && oldPos[c.id] > oldPos[o.id]);
      if (k < 0) out.push(item); else out.splice(k, 0, item);
    }
    if (!out.some((c) => !c.to)) throw new Error('invalid');          // almeno una mansione in turno
    if (out.length > 12) throw new Error('invalid');
    await this.s.setHouse({ chores: out });
    await this.log('settings', {});
    return out;
  }
  async setRoommates(list) {
    this.need(this.admin);
    // `to` = uscita CERTA (cambia i turni); `expectedTo` = uscita solo prevista/indicativa (non influisce sul piano); vuoti = "non si sa"
    const clean = list.map((r) => ({ id: r.id || uid(), name: String(r.name || '').trim(), slot: Math.max(1, Math.min(MAX_SLOTS, Math.trunc(+r.slot) || 1)), from: r.from || null, to: r.to || null, ...(!r.to && r.expectedTo ? { expectedTo: r.expectedTo } : {}), ...(r.color ? { color: r.color } : {}) })).filter((r) => r.name);
    await this.s.write({ coll: 'house', data: { roommates: clean } });
    await this.log('roommates', {});
  }
  /** Prova dal server a tutte le persone con notifiche attive (una richiesta per persona: arriva a tutti i suoi dispositivi). Ritorna quante. */
  async testAll() {
    this.need(this.admin);
    const people = new Set(Object.values(this.s.state.members || {}).filter((m) => m && m.personId && m.push && m.push.endpoint).map((m) => m.personId));
    const at = this.ctx.now().toISOString();
    for (const to of people) await this.s.setDoc('requests', 'tst' + uid(), { kind: 'test', to, from: this.me || 'admin', status: 'info', at });
    return people.size;
  }
  async nudge(personId, text) {
    this.need(this.admin || !!this.me);
    const id = uid(); await this.s.setDoc('requests', 'n' + id, { kind: 'nudge', to: personId, text: text || '', status: 'pending', at: this.ctx.now().toISOString() });
  }

  /** Passa il ruolo di admin a un'altra persona con un nuovo PIN. I dispositivi admin precedenti vengono bloccati (adminEpoch). */
  async changeAdmin({ personId, pin }) {
    this.need(this.admin);
    if (!personById(this.house, personId) || String(pin || '').length < 4) throw new Error('invalid');
    const salt = newSalt();
    await this.s.setHouse({ adminIds: [personId], adminEpoch: (this.house.adminEpoch || 1) + 1, adminSalt: salt, adminHash: await hashPin(pin, salt) });
    await this.log('settings', {});
  }

  // ---- codice casa ----
  /** Genera un nuovo codice: copia tutto, verifica, poi cancella la vecchia casa (il vecchio link smette di funzionare). */
  async rotateCode({ leavingPersonIds = [] } = {}) {
    this.need(this.admin);
    const members = this.s.state.members || {};
    const drop = Object.entries(members).filter(([, m]) => leavingPersonIds.includes(m.personId)).map(([id]) => id);
    const newId = randomCode(12);
    const oldId = this.house.id;
    const prev = [...(this.house.prevIds || []), oldId].slice(-5);
    const r = await this.s.b.cloneTo(newId, { dropDevices: drop, patchHouse: { prevIds: prev, rotatedAt: this.ctx.now().toISOString(), createdAt: this.house.createdAt } });
    if (!r.ok) throw new Error('clone-failed');
    await this.s.b.wipe();
    return { newId, oldId };
  }
  /** Persone uscite (data "fino al" passata) dopo l'ultima rotazione del codice: servono a ricordare di cambiare il link. */
  leftSinceRotation() {
    const h = this.house; const today = this.today();
    const rot = h.rotatedAt ? h.rotatedAt.slice(0, 10) : '';
    return (h.roommates || []).filter((r) => r.to && r.to < today && r.to >= (rot || '0000-00-00') && !(h.ignoreLeft || {})[r.id]);
  }

  /** Persone senza data di uscita certa ma con "uscita prevista" (indicativa) entro `days` giorni o già passata: servono a ricordare di organizzare il cambio. */
  expectedExits(days = 21) {
    const today = this.today(); const lim = addDays(today, days);
    return (this.house.roommates || []).filter((r) => !r.to && r.expectedTo && r.expectedTo <= lim && !(this.house.ignoreLeft || {})[r.id])
      .map((r) => ({ ...r, overdue: r.expectedTo < today, inDays: dayNum(r.expectedTo) - dayNum(today) }));
  }

  // ---- regole da leggere ----
  rulesVersion() { return String((this.house.rules && this.house.rules.version) || 1); }
  rulesRequired() { return this.house.requireRules !== false && feature(this.house, 'rules'); }
  async acceptRules() {
    this.need(!!this.me);
    await this.touchMember({ rulesAck: { version: this.rulesVersion(), at: this.ctx.now().toISOString() } });
  }
  rulesAccepted() {
    if (this.ctx.localRulesAck && this.ctx.localRulesAck() === this.rulesVersion()) return true; // ricordato su questo dispositivo (i dati del cloud possono arrivare dopo)
    const m = (this.s.state.members || {})[this.ctx.deviceId]; return !!(m && m.rulesAck && m.rulesAck.version === this.rulesVersion());
  }

  // ---- dispositivi / accessi ----
  async touchMember(patch) {
    if (!this.ctx.deviceId) return;
    await this.s.setDoc('members', this.ctx.deviceId, { ...patch, lastSeen: this.ctx.now().toISOString(), personId: this.me || null, isAdmin: !!this.admin });
  }
  async recordView(screen) {
    if (!this.ctx.deviceId) return;
    await this.s.setDoc('views', uid(), { at: this.ctx.now().toISOString(), device: this.ctx.deviceId, personId: this.me || null, screen });
  }
}

/** Esporta/importa backup JSON della casa. */
export function exportBackup(state) {
  const data = JSON.parse(JSON.stringify({ ...state, members: {}, views: {} }));
  if (data.house) delete data.house.kick;   // il token GitHub non finisce mai in un file di backup/esportazione
  return { app: 'casa-pulita', version: 1, exportedAt: new Date().toISOString(), data };
}
export function importBackupOps(backup, keepHouseId) {
  if (!backup || backup.app !== 'casa-pulita' || !backup.data || !backup.data.house) throw new Error('invalid');
  const d = backup.data; const ops = [];
  ops.push({ coll: 'house', data: { ...d.house, id: keepHouseId || d.house.id }, set: true });
  for (const c of ['weeks', 'trips', 'needs', 'log', 'requests']) for (const [id, v] of Object.entries(d[c] || {})) ops.push({ coll: c, id, data: v, set: true });
  return ops;
}

// Le azioni che generano una notifica chiedono al server di controllare subito (vedi js/kick.js).
for (const m of ['requestCover', 'offerCover', 'answerCover', 'requestSwap', 'answerSwap', 'assignCover', 'nudge', 'testAll', 'setDelay']) {   // (autoCover chiama già kick)
  const f = Actions.prototype[m];
  Actions.prototype[m] = async function (...a) { const r = await f.apply(this, a); this.kick(); return r; };
}
