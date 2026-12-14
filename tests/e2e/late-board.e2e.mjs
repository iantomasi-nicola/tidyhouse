// Bacheca dei ritardi in Home: chi ha ancora un turno della settimana scorsa, giorni di ritardo, «Ricordaglielo» anonimo.
import assert from 'node:assert/strict';
import { start, seed } from './helpers.mjs';

const env = await start();
const results = [];
async function scenario(name, fn) { try { await fn(); results.push(true); console.log('  ok   ' + name); } catch (e) { results.push(false); console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 6).join('\n       ')); } }
const DONE = { result: { floor: 'done', bathroom: 'done', kitchen: 'done' } };
const weeks = { '2026-10-04': DONE, '2026-10-11': DONE, '2026-10-18': DONE, '2026-10-25': { result: { floor: 'done' } } };   // bagno e cucina della settimana scorsa non segnati

await scenario('Bacheca dei ritardi: chi è in ritardo, giorni, nudge anonimo; nessun ritardo → niente widget', async () => {
  const page = await env.page({ now: '2026-10-28T10:00:00', seed: seed({ me: 'anna', admin: true, weeks, houseExtra: { requireRules: false } }) });
  await page.goto(env.url + '/#/'); await page.waitForSelector('[data-widget="late"]', { timeout: 8000 });
  const items = page.locator('[data-testid="late-item"]');
  assert.ok((await items.count()) >= 1, 'almeno un ritardatario');
  assert.match(await page.locator('[data-widget="late"]').innerText(), /in ritardo da 3 giorni/);
  const others = page.locator('[data-testid="late-item"] [data-act="late-nudge"]');
  if (await others.count()) {
    const who = await others.first().getAttribute('data-who');
    await others.first().click(); await page.waitForTimeout(600);
    const q = await page.evaluate((w) => Object.values(window.__app.state.requests).filter((r) => r.kind === 'nudge' && r.to === w), who);
    assert.equal(q.length, 1); assert.equal(q[0].from, undefined, 'anonimo: nessun mittente salvato');
    assert.equal(await others.first().isDisabled(), true, 'un solo tocco');
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  await page.close();
  const ok = await env.page({ now: '2026-10-28T10:00:00', seed: seed({ me: 'anna', admin: true, weeks: { ...weeks, '2026-10-25': DONE }, houseExtra: { requireRules: false } }) });
  await ok.goto(env.url + '/#/'); await ok.waitForTimeout(1200);
  assert.equal(await ok.locator('[data-widget="late"]').count(), 0, 'nessun ritardo: niente bacheca');
  await ok.close();
});

console.log(results.every(Boolean) ? 'tutti gli scenari OK' : 'FALLITI');
await env.close?.(); process.exit(results.every(Boolean) ? 0 : 1);
