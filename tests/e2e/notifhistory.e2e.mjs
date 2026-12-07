// Cronologia notifiche inviate (admin): Impostazioni → Notifiche → «Cronologia notifiche inviate».
import assert from 'node:assert/strict';
import { start, seed } from './helpers.mjs';

const env = await start();
const results = [];
async function scenario(name, fn) { try { await fn(); results.push(true); console.log('  ok   ' + name); } catch (e) { results.push(false); console.log('  FAIL ' + name + '\n       ' + String(e && e.stack || e).split('\n').slice(0, 5).join('\n       ')); } }

const withLog = (s) => {
  const id = s['cp:houses'][0].id; const st = s[`cp:h:${id}`];
  st.log = {
    n1: { at: '2026-10-28T08:05:00.000Z', by: 'server', type: 'notif', p: { who: 'bruno', kind: 'late', title: 'Sei in ritardo', text: 'Manca ancora da segnare: Bagno.', ok: true } },
    n2: { at: '2026-10-28T08:05:00.000Z', by: 'server', type: 'notif', p: { who: 'carla', kind: 'nudges', title: 'Promemoria dalla casa', text: 'I tuoi coinquilini ti ricordano: è il momento di pulire e segnare il turno.', ok: false } },
    n3: { at: '2026-10-24T16:00:00.000Z', by: 'server', type: 'notif', p: { who: 'anna', kind: 'friAbsence', title: 'Sei via questa settimana?', text: 'Segna l\'assenza entro stasera.', ok: true } },
  };
  return s;
};

await scenario('Cronologia notifiche: elenco per giorno, chi/cosa/quando, consegna fallita, solo admin', async () => {
  const page = await env.page({ now: '2026-10-28T10:00:00', seed: withLog(seed({ me: 'anna', admin: true, houseExtra: { requireRules: false } })) });
  await page.goto(env.url + '/#/settings/notif-house'); await page.waitForTimeout(1200);
  assert.ok(await page.getByText('Cronologia notifiche inviate').count(), 'riga nella sezione notifiche della casa');
  await page.getByText('Cronologia notifiche inviate').first().click(); await page.waitForTimeout(500);
  assert.ok(await page.locator('#layer .sheet.on .nh-item').count(), 'si apre dalla riga');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await page.evaluate(() => import('/js/notifhistory.js').then((m) => m.openNotifHistorySheet(window.__app)));
  await page.waitForSelector('#layer .sheet.on .nh-item'); await page.waitForTimeout(450);
  const sheet = page.locator('#layer .sheet.on');
  assert.equal(await sheet.locator('.nh-item').count(), 3);
  const txt = await sheet.innerText();
  assert.match(txt, /Bruno · Sei in ritardo/); assert.match(txt, /Manca ancora da segnare: Bagno\./);
  assert.match(txt, /Carla · Promemoria dalla casa/); assert.match(txt, /Non consegnata/);
  assert.match(txt, /Anna · Sei via questa settimana\?/);
  assert.equal(await sheet.locator('[data-testid="nh-day"]').count(), 2, 'raggruppate per giorno');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'nessun overflow');
  await page.close();
  // la riga nel registro attività è leggibile
  const p2 = await env.page({ now: '2026-10-28T10:00:00', seed: withLog(seed({ me: 'anna', admin: true, houseExtra: { requireRules: false } })) });
  await p2.goto(env.url + '/#/activity'); await p2.waitForTimeout(1000);
  assert.match(await p2.locator('body').innerText(), /Notifica a Bruno: Sei in ritardo/);
  await p2.close();
});

await scenario('Cronologia notifiche: da non admin il foglio non si apre', async () => {
  const page = await env.page({ now: '2026-10-28T10:00:00', seed: withLog(seed({ me: 'bruno', admin: false, houseExtra: { requireRules: false } })) });
  await page.goto(env.url + '/#/'); await page.waitForTimeout(800);
  const opened = await page.evaluate(() => import('/js/notifhistory.js').then((m) => !!m.openNotifHistorySheet(window.__app)));
  assert.equal(opened, false);
  await page.close();
});

console.log(results.every(Boolean) ? 'tutti gli scenari OK' : 'FALLITI');
await env.close?.(); process.exit(results.every(Boolean) ? 0 : 1);
