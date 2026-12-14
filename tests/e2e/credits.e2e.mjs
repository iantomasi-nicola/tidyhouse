// Scheda «Crediti e penalità» in Classifica: riposi, recuperi (per mansione) e penalità per persona.
import assert from 'node:assert/strict';
import { start, seed } from './helpers.mjs';

const env = await start();
const results = [];
async function scenario(name, fn) { try { await fn(); results.push(true); console.log('  ok   ' + name); } catch (e) { results.push(false); console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 6).join('\n       ')); } }
const DONE = { result: { floor: 'done', bathroom: 'done', kitchen: 'done' } };
const weeks = { '2026-10-04': DONE, '2026-10-11': DONE, '2026-10-18': DONE, '2026-10-25': { result: { floor: 'skipped', bathroom: 'done', kitchen: 'done' } } };

await scenario('Crediti e penalità: una riga per persona con riposi, recuperi per mansione e penalità; admin vede il tasto di correzione', async () => {
  const page = await env.page({ now: '2026-10-28T10:00:00', seed: seed({ me: 'anna', admin: true, weeks, houseExtra: { requireRules: false } }) });
  await page.goto(env.url + '/#/stats'); await page.waitForSelector('[data-testid="credits-card"]', { timeout: 8000 });
  assert.equal(await page.locator('[data-testid^="credit-"]').count(), 3, 'tre persone');
  const txt = await page.locator('[data-testid="credits-card"]').innerText();
  assert.match(txt, /Crediti e penalità/); assert.match(txt, /1 recupero \(Pavimenti 1\)/); assert.match(txt, /nessuna penalità/);
  const who = await page.evaluate(() => { const r = window.__app.calc.out.rows.find((x) => x.sunday === '2026-10-25'); return r.assigned[0]; });
  assert.match(await page.locator(`[data-testid="cr-mk-${who}"]`).innerText(), /1 recupero/);
  await page.evaluate((id) => window.__app.actions.adjustBalance(id, { credit: 1 }), who === 'carla' ? 'bruno' : 'carla'); await page.waitForTimeout(700);
  const other = who === 'carla' ? 'bruno' : 'carla';
  assert.match(await page.locator(`[data-testid="cr-rest-${other}"]`).innerText(), /1 riposo/);
  assert.equal(await page.locator('[data-act="credits-edit"]').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'nessun overflow');
  await page.close();
  const np = await env.page({ now: '2026-10-28T10:00:00', seed: seed({ me: 'bruno', admin: false, weeks, houseExtra: { requireRules: false } }) });
  await np.goto(env.url + '/#/stats'); await np.waitForSelector('[data-testid="credits-card"]');
  assert.equal(await np.locator('[data-act="credits-edit"]').count(), 0, 'solo admin');
  await np.close();
});

console.log(results.every(Boolean) ? 'tutti gli scenari OK' : 'FALLITI');
await env.close?.(); process.exit(results.every(Boolean) ? 0 : 1);
