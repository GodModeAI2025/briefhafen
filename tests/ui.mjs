// Plays the finished page in Chromium, Firefox and WebKit. Pick with BROWSERS=chromium,webkit and STEPS=Suchen, pictures with SHOTS=folder.
// Nothing leaves the machine: every request that is not for this page is answered here and written down.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import * as playwright from 'playwright';
import { picture, paper } from '../scripts/demo-files.mjs';
import { createGraph, recipient } from '../src/mail/probe.js';
import { RIGHTS } from '../src/mail/login.js';
import { fillAreas } from '../src/demo-areas.js';
import { TABLES, OWNED } from '../src/core/store.js';
import { protectionChecks } from './protection.mjs';

const root = new URL('..', import.meta.url);
const axe = readFileSync(new URL('node_modules/axe-core/axe.min.js', root), 'utf8');
// Each run owns its test page, earlier versions and disposable browser profiles.
const dir = mkdtempSync(join(tmpdir(), 'briefhafen-ui-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
execFileSync(process.execPath, ['scripts/build.mjs', '--test'], { cwd: root, env: { ...process.env, BRIEFHAFEN_TEST_DIR: dir } });
const TESTED = pathToFileURL(join(dir, 'index.html')).href;
const SHIPPED = new URL('index.html', root).href;
// Signing in needs an address of its own, a file has none.
let served = new URL(TESTED);
const server = createServer((q, a) => a.setHeader('Content-Type', 'text/html; charset=utf-8').end(readFileSync(served))).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const HOME = `http://localhost:${server.address().port}/`;
const CLIENT = '11111111-2222-3333-4444-555555555555';
const MICROSOFT = /^https:\/\/(graph\.microsoft|outlook\.office|login\.microsoftonline)\.com\//;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type, content-range, prefer', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
const NOW = new Date('2026-12-22T10:40:00');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const png = picture(8, 8);
const eml = (id, subject, more = '') => `From: Ole Brandt <ole@werkstatt.example>\r\nTo: mira@hafen.example\r\nSubject: ${subject}\r\nDate: Mon, 21 Dec 2026 09:00:00 +0100\r\nMessage-ID: <${id}@werkstatt.example>\r\n${more}\r\nHallo aus der Datei ${id}.\r\n`;

async function check(name) {
  const browser = await playwright[name].launch();
  const errors = [];
  const done = [];
  const open = async ({ url = TESTED, width = 1440, height = 900, before, context, ...more } = {}) => {
    context ||= await browser.newContext({ viewport: { width, height }, locale: 'de-DE', timezoneId: 'Europe/Berlin', colorScheme: 'light', ...more });
    const page = await context.newPage();
    page.outside = [];
    await page.route(/^(?!file:|data:|blob:|about:)/, (r) => {
      if (r.request().url().startsWith(HOME) || (context.office && MICROSOFT.test(r.request().url()))) return r.fallback();
      page.outside.push(r.request().url());
      return r.fulfill({ contentType: 'image/png', body: png });
    });
    page.on('pageerror', (e) => errors.push(String(e.stack || e)));
    await page.clock.setFixedTime(NOW);
    if (before) await page.addInitScript(before);
    await page.goto(url);
    await page.waitForSelector('#start:not([hidden]), #work:not([hidden])');
    return page;
  };
  const trial = async (options) => {
    const page = await open(options);
    await page.click('text=Probierpostfach öffnen');
    await page.waitForFunction(() => document.querySelectorAll('.row').length > 7 && /Stand/.test(document.querySelector('.side-foot').textContent));
    return page;
  };
  const row = (page, text) => page.locator('.row', { hasText: text }).first();
  const folder = (page, text) => page.locator('.folder', { hasText: text });
  const read = async (page, text) => {
    await row(page, text).click({ position: { x: 200, y: 30 } });
    await page.waitForFunction((t) => document.querySelector('.subject-line h2')?.textContent.includes(t) && document.querySelector('.mail.open :is(.mail-frame,.plain-text)'), text);
  };
  const gone = (page, text) => page.waitForFunction((t) => ![...document.querySelectorAll('.row')].some((r) => r.textContent.includes(t)), text);
  const heading = (page, text) => page.waitForFunction((t) => document.querySelector('#list h2').textContent === t, text);
  const says = (page, text) => page.waitForFunction((t) => document.querySelector('#toast').textContent.includes(t), text);
  const frame = (page) => page.frameLocator('.mail.open .mail-frame').first();
  const model = (page, f, arg) => page.evaluate(`(${f})(window.briefhafen.app, ${JSON.stringify(arg)})`);
  const where = (page, subject) => model(page, (app, s) => app.roleOf(app.model.all('messages').find((m) => m.subject === s)), subject);
  // What has reached the server, once the waiting changes are through.
  const server = async (page, subject) => {
    await page.waitForFunction(() => !window.briefhafen.app.model.all('ops').length);
    return model(page, (app, s) => {
      const m = app.graph.all().find((x) => x.subject === s);
      return { read: m.isRead, flag: m.flag.flagStatus, folder: m.parentFolderId === 'purged' ? 'purged' : app.graph.folder(m.parentFolderId).displayName };
    }, subject);
  };
  const accessible = async (page, what, rules = {}) => {
    if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(axe);
    // Half faded in, every text has too little contrast.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished)));
    const found = await page.evaluate(async (rules) => (await window.axe.run(document, { resultTypes: ['violations'], iframes: false, rules })).violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target + ' ' + (n.any[0]?.message || '')).join(' | ')), rules);
    assert.deepEqual(found, [], what);
  };
  const shot = async (page, title) => {
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${process.env.SHOTS}/${name}-${title}.png` });
  };
  // The real way through the program: its own address, its own database, the real sign-in and the real fetch.
  // Only the answers of Microsoft are made here. All tabs of one context share the same two mailboxes.
  const office = async ({ keep = false, width = 1440, height = 900, before, ...more } = {}) => {
    const o = { asked: [], at: NOW.getTime(), who: 'mira', refuse: '', dead: false, hold: null, live: new Map(), codes: new Map(), sent: () => o.mail.mira.outbound };
    const now = () => o.at;
    const sharedTokens = new Set();
    const text = (s) => ({ contentType: 'html', content: '<p>' + s + '</p>' });
    const hours = (n) => new Date(o.at - n * 36e5).toISOString();
    const [ole, selma, mira, bo] = [recipient('ole@werft.example', 'Ole Brandt'), recipient('selma@hafen.example', 'Selma Aydin'), recipient('mira@hafen.example', 'Mira Falk'), recipient('bo@verein.example', 'Bo Lind')];
    const a = createGraph({ now, tokens: (t) => o.live.get(t) === 'mira' });
    const b = createGraph({ now, tokens: (t) => o.live.get(t) === 'bo', user: { id: 'bo', displayName: 'Bo Lind', mail: 'bo@verein.example', userPrincipalName: 'bo@verein.example' } });
    o.mail = { mira: a, bo: b };
    a.deliver({ subject: 'Planken für den Steg', from: ole, toRecipients: [mira], ccRecipients: [selma], body: text('Reichen dir zwölf Stück?'), receivedDateTime: hours(2) });
    a.deliver({ subject: 'Schlüssel gefunden', from: selma, body: text('Er lag im Kahn.'), receivedDateTime: hours(5), isRead: true });
    a.deliver({ subject: 'Alte Planken', from: ole, body: text('Die kommen weg.'), receivedDateTime: hours(24 * 60), isRead: true });
    a.deliver({ subject: 'Halb fertig', isDraft: true, isRead: true, toRecipients: [ole], body: text('Das fehlt noch.'), receivedDateTime: hours(8), attachments: [{ name: 'plan.txt', contentType: 'text/plain', contentBytes: btoa('Plan') }, { name: 'alt.txt', contentType: 'text/plain', contentBytes: btoa('Alt') }] }, 'drafts');
    b.deliver({ subject: 'Beitrag für das nächste Jahr', from: ole, toRecipients: [bo], body: text('Bleibt gleich.'), receivedDateTime: hours(3) });
    const context = keep
      ? await playwright[name].launchPersistentContext(mkdtempSync(join(dir, 'profil-')), { viewport: { width, height }, locale: 'de-DE', timezoneId: 'Europe/Berlin', colorScheme: 'light', ...more })
      : await browser.newContext({ viewport: { width, height }, locale: 'de-DE', timezoneId: 'Europe/Berlin', colorScheme: 'light', ...more });
    o.context = context;
    context.office = o;
    const reply = (r, status, body, headers = {}) => r.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json', ...headers }, body: body === null ? '' : body instanceof Uint8Array ? Buffer.from(body) : typeof body === 'string' ? body : JSON.stringify(body) });
    async function sign(r, q, u) {
      if (u.pathname.endsWith('/authorize')) {
        const p = Object.fromEntries(u.searchParams);
        assert.ok(p.redirect_uri === HOME && p.code_challenge_method === 'S256' && p.client_id === CLIENT);
        const code = 'code-' + o.codes.size;
        o.codes.set(code, { ...p, who: o.who });
        const back = new URLSearchParams(o.refuse ? { state: p.state, error: 'access_denied', error_description: o.refuse } : { state: p.state, code });
        return r.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(p.redirect_uri + '#' + back)})</script>` });
      }
      const p = Object.fromEntries(new URLSearchParams(q.postData()));
      let who = p.refresh_token?.split('/')[1];
      if (o.dead && who) return reply(r, 400, { error: 'invalid_grant', error_description: 'AADSTS700084: The refresh token was issued to a single page app and has expired.' });
      const grant = o.codes.get(p.code);
      if (grant) {
        assert.equal(createHash('sha256').update(p.code_verifier).digest('base64url'), grant.code_challenge);
        who = grant.who;
        o.dead = false;
      }
      const access = 'zugang-' + who + '-' + o.live.size;
      o.live.set(access, who);
      if (who === 'mira' && p.scope.split(' ').includes('Mail.ReadWrite.Shared')) sharedTokens.add(access);
      const { user, rights } = o.mail[who];
      for (const x of Object.values(RIGHTS)) if (p.scope.split(' ').includes(x)) rights.add(x);
      const part = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
      return reply(r, 200, { access_token: access, refresh_token: 'folge/' + who, expires_in: 3600, scope: p.scope, id_token: grant && ['', part({ aud: CLIENT, nonce: grant.nonce, tid: o.personal ? '9188040d-6c67-4c5b-b112-36a304b66dad' : 'firma', oid: user.id, name: user.displayName, preferred_username: user.mail }), ''].join('.') });
    }
    await context.route(MICROSOFT, async (r) => {
      const q = r.request();
      const u = new URL(q.url());
      if (q.method() === 'OPTIONS') return reply(r, 204, null);
      if (u.hostname === 'login.microsoftonline.com') return sign(r, q, u);
      const headers = await q.allHeaders();
      const token = headers.authorization?.slice(7);
      let graph = o.mail[o.live.get(token)] || a;
      let body = q.postDataBuffer();
      let target = q.url();
      if (o.team && sharedTokens.has(token)) {
        graph = o.team;
        const address = '/users/team%40hafen.example/';
        if (u.pathname === '/v1.0/$batch') {
          const batch = JSON.parse(body);
          for (const r of batch.requests) {
            assert.ok(r.url.startsWith(address), 'Ordner des freigegebenen Postfachs');
            r.url = r.url.replace(address, '/me/');
          }
          body = Buffer.from(JSON.stringify(batch));
        } else {
          assert.ok(u.pathname.startsWith('/v1.0' + address), 'Jeder Lese- und Schreibzugriff bleibt beim gemeinsamen Postfach');
          target = target.replace(address, '/me/');
        }
      }
      try {
        o.asked.push(q.method() + ' ' + q.url());
        await o.hold?.(q.method() + ' ' + q.url());
        const x = await graph.handle({ method: q.method(), url: target, headers, body: body && (q.method() === 'PUT' ? new Uint8Array(body) : body.toString()) });
        await reply(r, x.status, x.body, x.headers);
      } catch {
        await r.abort('failed').catch(() => {});
      }
    });
    const pages = [];
    o.page = async () => {
      const page = await open({ url: HOME, context, before });
      pages.push(page);
      return page;
    };
    o.tick = async (ms) => context.clock.setFixedTime((o.at += ms));
    o.synced = (page) => page.waitForFunction(() => /Stand/.test(document.querySelector('.side-foot')?.textContent) && document.querySelector('.row'));
    // Tokens belong to one tab, so every tab signs in once.
    o.connect = async (page, who = 'mira') => {
      o.who = who;
      const back = page.waitForResponse(/\/token$/);
      if (await page.locator('.apart button').count()) await page.locator('.apart button').first().click();
      else {
        if (await page.locator('.way').count() && (await page.locator('.way').first().isVisible())) await page.click('.way >> text=Microsoft-Konto verbinden');
        else {
          await page.click('.side-foot [aria-label=Öffnen]');
          await page.click('.menu >> text=Microsoft-Konto verbinden');
        }
        await page.locator('dialog input').first().fill(CLIENT);
        await page.click('dialog >> text=Bei Microsoft anmelden');
      }
      await back;
      await o.synced(page);
    };
    o.close = () => {
      assert.deepEqual(pages.flatMap((p) => p.outside), [], 'alle Anfragen gingen an das nachgestellte Microsoft');
      return context.close();
    };
    return o;
  };
  // Everything to tap is large enough and nothing sticks out.
  const fits = async (page, what) => {
    const bad = await page.evaluate(async () => {
      // Not in the middle of sliding in
      await Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {})));
      const seen = [...document.querySelectorAll('button,input,select,textarea,summary,a,[role=option]')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('[hidden],.editor,.steps') && (!document.querySelector('dialog') || e.closest('dialog')));
      const area = (e) => (/checkbox|radio/.test(e.type) ? e.closest('label') : e).getBoundingClientRect();
      const small = seen.filter((e) => area(e).width < 44 || area(e).height < 43.5).map((e) => (e.getAttribute('aria-label') || e.textContent || e.id) + ' ' + [area(e).width, area(e).height]);
      // A week on the phone rolls sideways in itself.
      const out = seen.filter((e) => !e.closest('.is-week .hours')).filter((e) => area(e).right > innerWidth + 1 || area(e).left < -1).map((e) => (e.getAttribute('aria-label') || e.textContent || e.id) + ' ragt hinaus');
      return [...small, ...out, ...(document.documentElement.scrollWidth > innerWidth ? ['Seite rollt quer'] : [])];
    });
    assert.deepEqual(bad, [], what);
  };
  // An event wherever it stands in the calendar
  const entry = (page, text) => page.locator('#calendar [data-key]', { hasText: text }).first();
  const drafts = (page, state = 'draft') => model(page, (app, s) => app.model.all('drafts').filter((d) => d.state === s).map(({ key, subject, html, to, rev, files, error }) => ({ key, subject, html, to, rev, error, files: files.map((f) => f.name) })), state);
  const editor = (page) => page.locator('#compose .editor');
  const stored = (page) => page.waitForFunction(() => document.querySelector('.saved')?.dataset.saved === 'true');
  // Fills a letter the way a person does.
  const letter = async (page, { to, subject, text }) => {
    await page.click('[data-command=new]');
    await editor(page).waitFor();
    if (to) await page.fill('#c-to', to);
    if (subject) await page.fill('#c-subject', subject);
    await editor(page).click({ position: { x: 30, y: 24 } });
    if (text) await page.keyboard.type(text);
  };
  const press = (page) => page.click('#compose .bar >> text=Senden');
  // Sends, and lets the time for taking it back pass.
  const post = async (o, page) => {
    await press(page);
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await o.tick(10001);
    await page.evaluate(() => window.briefhafen.app.sync(true));
  };
  const step = async (title, run) => {
    if (!new RegExp(process.env.STEPS || '').test(title)) return;
    try {
      if ((await run()) === false) return;
    } catch (e) {
      e.message = `${name}, ${title}: ${e.message}`;
      throw e;
    }
    done.push(title);
  };

  await step('Startseite', async () => {
    for (const colorScheme of ['light', 'dark'])
      for (const [width, height] of [[1440, 900], [820, 1180], [390, 844]]) {
        const page = await open({ width, height, colorScheme });
        assert.equal(await page.locator('.way').count(), 3);
        assert.match(await page.locator('.limits').textContent(), /IMAP, POP3 und SMTP/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await accessible(page, 'Startseite ' + colorScheme + width);
        await shot(page, `start-${colorScheme}-${width}`);
        assert.deepEqual(page.outside, []);
        await page.context().close();
      }
  });

  await step('Lesen', async () => {
    const page = await trial();
    assert.match(await page.locator('[data-notice=trial]').textContent(), /nichts wird verschickt/);
    const number = async (f) => (await folder(page, f).locator('.number').allTextContents()).join();
    assert.deepEqual(await Promise.all(['Posteingang', 'Entwürfe', 'Gesendet', 'Gelöscht', 'Junk', 'Bootshaus'].map(number)), ['6', '2', '', '', '2', '1']);
    assert.deepEqual((await page.locator('.group').allTextContents()).slice(0, 3), ['Heute', 'Gestern', 'Letzte Woche']);
    await read(page, 'Angebot 118');
    assert.equal(await page.locator('.mail').count(), 5, 'ganzes Gespräch mit den eigenen Antworten');
    assert.match(await frame(page).locator('body').innerText(), /zweiten Januarwoche/);
    await page.waitForFunction(() => document.querySelector('.folder .number').textContent === '5');
    assert.equal((await server(page, 'AW: Seeschwalbe: Angebot 118')).read, true);
    await page.locator('.mail-head').nth(3).click();
    await page.waitForFunction(() => document.querySelectorAll('.mail.open .mail-frame').length === 2);
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('.file')]);
    assert.equal(file.suggestedFilename(), 'Angebot 118.pdf');
    assert.deepEqual(readFileSync(await file.path()), paper());
    await page.locator('.mail.open .to').first().click();
    assert.match(await page.locator('.details').textContent(), /Ole Brandt <ole.brandt@werkstatt.example>/);
    await read(page, 'Dein Paket kommt');
    assert.equal(await page.locator('.plain-text a').getAttribute('href'), 'https://www.paketdienst.example/ablage/47110815');
    await folder(page, 'Entwürfe').click();
    await heading(page, 'Entwürfe');
    assert.match(await row(page, 'Liegeplatz').textContent(), /An Segelverein.*Entwurf/);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.icon')].filter((i) => !i.firstElementChild).length), 0, 'jedes Symbol ist gezeichnet');
    assert.deepEqual(page.outside, []);
    await page.context().close();
  });

  await step('Webbilder', async () => {
    const page = await trial();
    await read(page, 'Der Kran dreht sich');
    await page.waitForTimeout(500);
    assert.deepEqual(page.outside, [], 'ohne Klick geht nichts hinaus, auch kein Hintergrundbild');
    const middle = await frame(page).locator('table table').first().evaluate((t) => { const r = t.getBoundingClientRect(); return [r.width, Math.abs(r.left + r.width / 2 - innerWidth / 2)]; });
    assert.ok(middle[0] === 600 && middle[1] < 2, 'Tabellenlayout bleibt erhalten: ' + middle);
    assert.ok(await frame(page).locator('img').first().evaluate((i) => i.naturalWidth === 640), 'Bild aus der Mail selbst');
    // In a slim pane the letter shrinks as a whole and grows back again.
    const fits = () => page.waitForFunction(() => { const f = document.querySelector('.mail.open .mail-frame'); const d = f.contentDocument; return d.documentElement.scrollWidth <= f.clientWidth && Math.abs(d.documentElement.offsetHeight - f.offsetHeight) < 3 && Number(d.body.style.zoom || 1); }).then((r) => r.jsonValue());
    assert.equal(await fits(), 1);
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForFunction(() => document.querySelector('.mail.open .mail-frame').clientWidth < 500);
    await page.waitForTimeout(200);
    assert.ok((await fits()) < 0.8);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => document.querySelector('.mail.open .mail-frame').contentDocument.body.style.zoom === '');
    await page.click('text=Bilder laden');
    await page.waitForFunction(() => !document.querySelector('.pictures'));
    for (let i = 0; i < 40 && page.outside.length < 4; i++) await page.waitForTimeout(100);
    assert.deepEqual([...new Set(page.outside)].map((u) => new URL(u).pathname).sort(), ['/eis.jpg', '/markt.jpg', '/o.gif', '/wellen.png']);
    await page.context().close();
  });

  await step('Warnungen und gefährliche Anhänge', async () => {
    const page = await trial();
    await read(page, 'Dein Konto wird heute gesperrt');
    const said = await page.locator('.warning li').allTextContents();
    assert.equal(said.length, 4);
    assert.match(said.join(), /service@musterbank.example.*andere Domain.*nicht bestätigen.*führt aber zu musterbank.sicher-pruefen.example/s);
    await folder(page, 'Junk').click();
    await read(page, 'Letzte Mahnung');
    let saved = 0;
    page.on('download', () => saved++);
    await page.click('.file.danger');
    await page.click('dialog >> text=Abbrechen');
    await page.waitForTimeout(200);
    assert.equal(saved, 0);
    await page.click('.file.danger');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('dialog >> text=Trotzdem sichern')]);
    assert.equal(file.suggestedFilename(), 'Rechnung_88-2291.pdf.exe');
    await page.context().close();
  });

  await step('Schreiben', async () => {
    const page = await trial();
    const out = (i = -1) => model(page, (app, i) => app.graph.outbound.at(i), i);
    const now = () => model(page, async (app) => {
      await app.model.commit({ drafts: { put: app.model.all('drafts').filter((d) => d.state === 'waiting').map((d) => ({ ...d, sendAt: 0 })) } });
      await app.sync();
    });
    const give = (what, type, data, file) => page.evaluate(({ what, type, data, file }) => {
      const t = new DataTransfer();
      for (const [k, v] of Object.entries(data || {})) t.setData(k, v);
      if (file) t.items.add(new File([Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))], file.name, { type: file.type }));
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: t });
      document.querySelector(what).dispatchEvent(e);
    }, { what, type, data, file });
    const chips = (line) => page.locator(`[data-line=${line}] .chip`).allTextContents().then((l) => l.map((t) => t.trim()));
    const html = () => model(page, () => document.querySelector('.editor').innerHTML);
    const tool = (id) => page.click(`[data-tool=${id}]`);
    await model(page, (app) => app.model.set('signature.probe', 'Mira Falk\nHafenbüro'));

    // Addresses: suggested, typed, pasted. A wrong one stays as text and stops the sending.
    await page.keyboard.press('n');
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Mira Falk\nHafenbüro/);
    await page.keyboard.type('jon');
    await page.waitForFunction(() => document.querySelector('#c-to-hits [aria-selected=true]')?.textContent.includes('jonte.petersen@hafen.example'));
    await page.keyboard.press('Enter');
    await page.keyboard.type('neu@werft.example,');
    await give('#c-to', 'paste', { 'text/plain': 'Rike Thomsen <rike@lesekreis.example>\nkaputt@' });
    assert.deepEqual(await chips('to'), ['Jonte Petersen', 'neu@werft.example', 'Rike Thomsen']);
    assert.equal(await page.inputValue('#c-to'), 'kaputt@');
    await page.click('.copies');
    await page.keyboard.type('selma@hafen.example');
    await page.keyboard.press('Tab');
    assert.deepEqual(await chips('cc'), ['selma@hafen.example']);
    await press(page);
    await page.waitForFunction(() => /Keine gültige Adresse: kaputt@/.test(document.querySelector('.trouble').textContent));
    await page.fill('#c-to', '');
    await page.focus('#c-to');
    await page.keyboard.press('Backspace');
    assert.deepEqual(await chips('to'), ['Jonte Petersen', 'neu@werft.example']);

    // The text. Undo is the browser's own and must know these steps.
    await editor(page).click({ position: { x: 30, y: 24 } });
    await page.keyboard.type('Erste Zeile nrafe');
    await page.keyboard.press('Shift+Home');
    await tool('bold');
    await tool('italic');
    await tool('underline');
    assert.match(await html(), /^<div>(<(b|strong|i|em|u)>){3}Erste Zeile nrafe/, 'Buchstaben sind hier nur Buchstaben');
    assert.equal(await page.locator('[data-tool=bold]').getAttribute('aria-pressed'), 'true');
    for (const id of ['bold', 'italic', 'underline']) await tool(id);
    assert.match(await html(), /^<div>Erste Zeile nrafe<\/div>/);
    await tool('insertUnorderedList');
    assert.match(await html(), /<ul><li>.*Erste Zeile nrafe.*<\/li><\/ul>/);
    await tool('insertUnorderedList');
    assert.doesNotMatch(await html(), /<ul>/);
    await tool('insertOrderedList');
    assert.match(await html(), /<ol><li>/);
    await tool('insertOrderedList');
    await page.keyboard.press('End');
    await tool('quote');
    assert.match(await html(), /<blockquote>.*Erste Zeile nrafe.*<\/blockquote>/);
    assert.equal(await page.locator('[data-tool=quote]').getAttribute('aria-pressed'), 'true');
    await tool('quote');
    assert.doesNotMatch(await html(), /<blockquote>/);
    await tool('quote');
    // Without a window WebKit takes everything back at once, on an empty page as well. There the button has to do.
    name === 'webkit' ? await tool('quote') : await page.keyboard.press(mod + '+z');
    assert.doesNotMatch(await html(), /<blockquote>/, 'Zitat zurückgenommen');
    assert.match(await editor(page).innerText(), /Erste Zeile nrafe[\s\S]*Mira Falk/);
    // Links: only real addresses, on the marked words
    await editor(page).evaluate((e) => {
      const text = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      while (text.nextNode() && !/nrafe/.test(text.currentNode.data));
      getSelection().setBaseAndExtent(text.currentNode, text.currentNode.data.indexOf('nrafe'), text.currentNode, text.currentNode.data.indexOf('nrafe') + 5);
    });
    await page.waitForTimeout(50);
    await tool('link');
    await page.fill('dialog input', 'javascript:alert(1)');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /keine Webadresse/.test(document.querySelector('.dialog-error').textContent));
    await page.fill('dialog input', 'hafen.example/plan');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.editor a')?.href === 'https://hafen.example/plan' && document.querySelector('.editor a').textContent === 'nrafe');
    // Pasted markup is cleaned, also of what would call home
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await give('.editor', 'paste', { 'text/html': '<p onclick="x()">Aus dem <b>Netz</b></p><script>alert(1)</scr' + 'ipt><img src="https://spur.example/p.gif"><a href="javascript:alert(1)">böse</a><form><input name="k"></form>', 'text/plain': 'x' });
    assert.match(await html(), /Aus dem <b>Netz<\/b>/);
    assert.doesNotMatch(await html(), /onclick|script|spur|javascript|<input|<form/);
    await give('.editor', 'paste', { 'text/plain': 'Zeile <eins>\nZeile zwei' });
    assert.match(await editor(page).innerText(), /Zeile <eins>\n+Zeile zwei/);
    // A picture in the text, files at the bottom
    await page.setInputFiles('#c-pictures', { name: 'Kai.png', mimeType: 'image/png', buffer: picture() });
    await page.waitForFunction(() => document.querySelector('.editor img')?.src.startsWith('data:image/png'));
    await page.setInputFiles('#c-pictures', { name: 'Text.png', mimeType: 'image/png', buffer: Buffer.from('kein Bild') });
    await says(page, '„Text.png“ geht nicht als Bild im Text.');
    await page.setInputFiles('#c-files', { name: 'Angebot.pdf', mimeType: 'application/pdf', buffer: paper() });
    await page.locator('.letter .file', { hasText: 'Angebot.pdf' }).waitFor();
    await give('#compose', 'drop', null, { name: 'Notiz.txt', type: 'text/plain', data: btoa('Hallo') });
    await page.waitForFunction(() => /Zusammen/.test(document.querySelector('.letter .files').textContent));
    await page.click('[aria-label="Angebot.pdf entfernen"]');
    await page.click('.important');
    await page.fill('#c-subject', 'Alles dran');
    await page.keyboard.press(mod + '+Enter');
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await now();
    await says(page, 'nur im Probierpostfach');
    let m = await out();
    assert.deepEqual([m.toRecipients, m.ccRecipients].map((l) => l.map((r) => r.emailAddress.address)), [['jonte.petersen@hafen.example', 'neu@werft.example'], ['selma@hafen.example']]);
    assert.equal(m.importance, 'high');
    assert.deepEqual(m.attachments.map((a) => [a.name, a.isInline]), [['Bild1.png', true], ['Notiz.txt', false]]);
    assert.match(m.body.content, /<img[^>]* src="cid:[^"]+@briefhafen\.invalid"/);
    assert.ok(m.body.content.includes(m.attachments[0].contentId) && !/data:image/.test(m.body.content));
    assert.match(m.body.content, /Hafenbüro/);
    assert.doesNotMatch(m.body.content, /font-size/, 'was die Browser beim Umformen dazuschreiben, bleibt hier');

    // Two questions, and "no" leads back into the letter
    await letter(page, { to: 'ida@hafen.example', text: 'Die Liste ist im Anhang.' });
    await press(page);
    assert.match(await page.locator('dialog').textContent(), /Der Betreff ist leer.*keiner an der Nachricht/s);
    await page.click('dialog >> text=Abbrechen');
    assert.equal(await editor(page).count(), 1);
    await page.click('[aria-label="Entwurf verwerfen"]');
    await page.click('#toast >> text=Rückgängig');
    await folder(page, 'Entwürfe').click();
    await row(page, 'Ohne Betreff').waitFor();
    assert.match(await folder(page, 'Entwürfe').textContent(), /3/);
    await row(page, 'Ohne Betreff').click({ position: { x: 200, y: 30 } });
    await page.click('#reader [data-command=delete]');
    await says(page, 'Gelöscht');
    await gone(page, 'Ohne Betreff');

    // Answers. The quote comes from the server, its own address is left out.
    await folder(page, 'Posteingang').click();
    await read(page, 'wer macht was');
    await page.keyboard.press('a');
    await editor(page).waitFor();
    assert.ok((await chips('to')).length + (await chips('cc')).length > 1);
    assert.ok(![...(await chips('to')), ...(await chips('cc'))].includes('Mira Falk'));
    assert.match(await page.inputValue('#c-subject'), /^AW: /);
    await page.keyboard.type('Ich mache den Salat.');
    await page.click('.quoted summary');
    await page.waitForSelector('.preview-box iframe');
    await press(page);
    await now();
    m = await out();
    assert.match(m.body.content, /Salat[\s\S]*<hr>/, 'Antwort über dem Zitat');
    assert.equal(m.internetMessageHeaders[0].name, 'In-Reply-To');
    await read(page, 'Angebot 118');
    await page.keyboard.press('f');
    await editor(page).waitFor();
    assert.deepEqual(await page.locator('.letter .file b').allTextContents(), ['Angebot 118.pdf']);
    await page.keyboard.type('ida@hafen.example');
    await page.keyboard.press('Tab');
    await press(page);
    await now();
    assert.deepEqual((await out()).attachments.map((a) => a.name), ['Angebot 118.pdf']);

    // A draft that lay in the mailbox is written on and replaces itself
    await folder(page, 'Entwürfe').click();
    await row(page, 'Einladung zum Sommerfest').dblclick({ position: { x: 200, y: 30 } });
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Akkordeon/);
    await editor(page).click();
    await page.keyboard.press(mod === 'Meta' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type(' Bis dann!');
    await page.waitForFunction(() => window.briefhafen.app.model.all('drafts').length === 1);
    assert.equal(await page.locator('.row', { hasText: 'Einladung zum Sommerfest' }).count(), 1, 'steht nur einmal da');
    await press(page);
    await now();
    assert.match((await out()).body.content, /Akkordeon[\s\S]*Bis dann!/);
    await gone(page, 'Einladung zum Sommerfest');
    assert.deepEqual(page.outside, [], 'nichts ging ins Netz');
    await page.context().close();
  });

  await step('Senden und zurückholen', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await letter(page, { to: 'ole@werft.example', subject: 'Planken', text: 'Zwölf Stück bitte.' });
    await stored(page);
    assert.equal((await drafts(page))[0].subject, 'Planken');
    await press(page);
    await says(page, 'Wird in 10 Sekunden gesendet.');
    assert.equal(await page.locator('#compose .editor').count(), 0);
    await o.tick(9000);
    await page.click('#toast >> text=Zurückholen');
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Zwölf Stück bitte\./);
    await o.tick(60000);
    await page.waitForTimeout(300);
    assert.equal(o.sent().length, 0, 'zurückgeholt bleibt zurückgeholt');
    await page.keyboard.press(mod + '+Enter');
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await o.tick(10001);
    await page.evaluate(() => window.briefhafen.app.sync(true));
    await says(page, 'Gesendet.');
    assert.equal(o.sent().length, 1);
    assert.equal(o.sent()[0].subject, 'Planken');
    assert.match(o.sent()[0].body.content, /Zwölf Stück bitte\./);
    assert.deepEqual(await model(page, (app) => app.model.all('drafts')), []);
    await folder(page, 'Gesendet').click();
    await row(page, 'Planken').waitFor();
    // Sent, still typing and closed all at once: neither hangs nor goes out twice
    await letter(page, { to: 'ole@werft.example', subject: 'Hektik', text: 'Schnell.' });
    await page.evaluate(() => {
      const keys = setInterval(() => {
        const e = document.querySelector('#compose .editor');
        e ? e.dispatchEvent(new InputEvent('input', { bubbles: true })) : clearInterval(keys);
      });
      for (const b of ['.main', '.shut']) document.querySelector('#compose ' + b).click();
    });
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await editor(page).waitFor({ state: 'detached' });
    assert.deepEqual((await drafts(page, 'waiting')).map((d) => d.subject), ['Hektik']);
    assert.equal((await drafts(page)).length, 0);
    await o.close();
  });

  await step('Zwei Tabs', async () => {
    const o = await office();
    const one = await o.page();
    await o.connect(one);
    const two = await o.page();
    await row(two, 'Planken').waitFor();
    await o.connect(two);
    // The same draft in both
    await letter(one, { to: 'ole@werft.example', subject: 'Geteilt', text: 'Aus dem ersten Tab.' });
    await stored(one);
    await folder(two, 'Entwürfe').click();
    await row(two, 'Geteilt').dblclick({ position: { x: 200, y: 30 } });
    await two.waitForSelector('dialog');
    assert.match(await two.locator('dialog').textContent(), /schon offen.*anderen Tab geschrieben/s);
    await two.click('dialog >> text=Abbrechen');
    assert.equal(await editor(two).count(), 0);
    assert.equal(await editor(one).count(), 1);
    // Taken over with the very last words, before the first tab has saved them by itself
    await editor(one).click();
    await one.keyboard.press('End');
    await one.keyboard.type(' Und noch etwas.');
    await row(two, 'Geteilt').dblclick({ position: { x: 200, y: 30 } });
    await two.click('dialog >> text=Hier weiterschreiben');
    await editor(two).waitFor();
    assert.match(await editor(two).innerText(), /Aus dem ersten Tab\. Und noch etwas\./);
    await says(one, 'in einem anderen Tab geschrieben');
    assert.equal(await editor(one).count(), 0);
    assert.equal((await drafts(two)).length, 1);
    // A tab that does not react loses the draft after a moment, but nothing it writes later is lost or overwrites
    await one.evaluate(() => (window.taub = BroadcastChannel.prototype.postMessage, BroadcastChannel.prototype.postMessage = () => {}));
    await folder(one, 'Entwürfe').click();
    await row(one, 'Geteilt').dblclick({ position: { x: 200, y: 30 } });
    await one.click('dialog >> text=Hier weiterschreiben');
    await editor(one).waitFor();
    await one.evaluate(() => (BroadcastChannel.prototype.postMessage = window.taub));
    await editor(one).click();
    await one.keyboard.press('End');
    await one.keyboard.type(' Tab eins war schneller.');
    await stored(one);
    await editor(two).click();
    await two.keyboard.press('End');
    await two.keyboard.type(' Tab zwei schreibt auch.');
    await says(two, 'Deine Fassung liegt jetzt als eigener Entwurf daneben.');
    await two.waitForFunction(() => window.briefhafen.app.model.all('drafts').length === 2);
    const both = (await drafts(two)).map((d) => d.html).sort();
    assert.ok(both.some((h) => /eins war schneller/.test(h) && !/zwei/.test(h)) && both.some((h) => /zwei schreibt/.test(h) && !/eins war/.test(h)), both.join());

    // One mail due in both tabs at the same time goes out once
    await two.click('#compose .shut');
    await one.fill('#c-subject', 'Nur einmal');
    await press(one);
    await two.waitForFunction(() => window.briefhafen.app.model.all('drafts').some((d) => d.state === 'waiting'));
    await o.tick(10001);
    await Promise.all([one, two, one, two].map((p) => p.evaluate(() => window.briefhafen.app.sync(true))));
    assert.deepEqual(o.sent().map((m) => m.subject), ['Nur einmal']);

    // Recalled in one tab while the other is about to send. The second tab has not heard of it yet.
    await letter(one, { to: 'ole@werft.example', subject: 'Doch nicht', text: 'Vergiss es.' });
    await press(one);
    await two.waitForFunction(() => window.briefhafen.app.model.all('drafts').some((d) => d.subject === 'Doch nicht' && d.state === 'waiting'));
    let reached;
    const arrived = new Promise((ok) => (reached = ok));
    let go;
    const gate = new Promise((ok) => (go = ok));
    // The second tab stands in the middle of its run, with the lock in hand, right before the outbox.
    await model(two, (app) => app.actions.patch([app.model.all('messages').find((m) => m.subject === 'Schlüssel gefunden')], { flag: 'flagged' }));
    o.hold = (what) => (/\$batch/.test(what) ? (reached(), gate) : null);
    await o.tick(10001);
    const running = two.evaluate(() => window.briefhafen.app.sync(true));
    await arrived;
    await one.click('#toast >> text=Zurückholen');
    await editor(one).waitFor();
    go();
    o.hold = null;
    await running;
    assert.deepEqual(o.sent().map((m) => m.subject), ['Nur einmal'], 'nach dem Zurückholen geht nichts mehr hinaus');
    assert.deepEqual((await drafts(one)).map((d) => d.subject).includes('Doch nicht'), true);

    // The other way round: the second tab already sends, so the first is told that it is too late.
    await press(one);
    await two.waitForFunction(() => window.briefhafen.app.model.all('drafts').some((d) => d.subject === 'Doch nicht' && d.state === 'waiting'));
    const [begun, start] = [Promise.withResolvers(), Promise.withResolvers()];
    o.hold = (what) => (/^POST .*\/me\/messages$/.test(what) ? (begun.resolve(), start.promise) : null);
    await o.tick(10001);
    const sending = two.evaluate(() => window.briefhafen.app.sync(true));
    await begun.promise;
    await one.click('#toast >> text=Zurückholen');
    await says(one, 'Zu spät, die Nachricht ist schon unterwegs.');
    start.resolve();
    o.hold = null;
    await sending;
    assert.deepEqual(o.sent().map((m) => m.subject), ['Nur einmal', 'Doch nicht']);
    assert.equal((await drafts(one, 'waiting')).length, 0);
    await o.close();
  });

  await step('Tab schließen', async () => {
    const o = await office();
    let page = await o.page();
    await o.connect(page);
    // Closed in the moment after the last key, before the draft was saved by itself
    await letter(page, { to: 'ole@werft.example', subject: 'Eilig', text: 'Letztes Wort.' });
    assert.equal(await page.locator('.saved').getAttribute('data-saved'), 'false');
    await page.close();
    page = await o.page();
    await page.waitForFunction(() => window.briefhafen.app.model.all('drafts').length === 1);
    assert.match((await drafts(page))[0].html, /Letztes Wort\./);
    assert.equal(await editor(page).count(), 0, 'ein neuer Tab drängt den Entwurf nicht auf');
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('briefhafen.notiz')).length), 0);
    // Reloaded, it lies open again in the same tab
    await folder(page, 'Entwürfe').click();
    await row(page, 'Eilig').dblclick({ position: { x: 200, y: 30 } });
    await editor(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Noch eins.');
    await page.reload();
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Letztes Wort\. Noch eins\./);
    assert.equal((await drafts(page)).length, 1);
    // What was thrown away does not come back
    await editor(page).click();
    await page.keyboard.type('x');
    await page.click('[aria-label="Entwurf verwerfen"]');
    await says(page, 'Entwurf verworfen');
    await page.reload();
    await row(page, 'Planken').waitFor();
    assert.equal((await drafts(page)).length, 0);
    await o.close();
  });

  await step('Speicher voll', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await letter(page, { to: 'ole@werft.example', subject: 'Voll', text: 'Eins.' });
    await stored(page);
    await page.evaluate(() => {
      window.heil = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = () => { throw new DOMException('voll', 'QuotaExceededError'); };
    });
    await page.keyboard.type(' Zwei.');
    await page.waitForFunction(() => /Der Speicher des Browsers ist voll.*nur noch in diesem Fenster/.test(document.querySelector('.trouble').textContent));
    assert.equal(await page.locator('.saved').getAttribute('data-saved'), 'false', 'nichts heißt gesichert, was es nicht ist');
    const asks = () => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; });
    assert.equal(await asks(), true, 'vor dem Schließen wird gefragt');
    await page.click('#compose .shut');
    assert.equal(await editor(page).count(), 1, 'und zu bleibt der Entwurf auch nicht');
    await page.evaluate(() => (IDBDatabase.prototype.transaction = window.heil));
    await editor(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Drei.');
    await stored(page);
    assert.equal(await page.locator('.trouble').textContent(), '');
    assert.equal(await asks(), false);
    assert.match((await drafts(page))[0].html, /Eins\. Zwei\. Drei\./);
    await o.close();
  });

  await step('Anhänge im Bestand', async () => {
    // WebKit stores no Blobs in a private window and loses them in a real one. Bytes stay in both.
    for (const keep of [false, true]) {
      const o = await office({ keep });
      const page = await o.page();
      await o.connect(page);
      await letter(page, { to: 'ole@werft.example', subject: 'Mit Plan', text: 'Siehe unten.' });
      // Playwright does not see the pieces of a large upload in WebKit, so a small file has to do there.
      const large = Buffer.alloc(name === 'webkit' ? 5000 : 5e6, 'Hafen');
      await page.setInputFiles('#c-files', [{ name: 'Angebot.pdf', mimeType: 'application/pdf', buffer: paper() }, { name: 'groß.bin', mimeType: 'application/octet-stream', buffer: large }]);
      await page.locator('.letter .file', { hasText: 'groß.bin' }).waitFor();
      await stored(page);
      await page.reload();
      await page.locator('.letter .file', { hasText: 'groß.bin' }).waitFor();
      await post(o, page);
      assert.equal(o.sent().length, 1);
      assert.deepEqual(o.sent()[0].attachments.map((a) => a.name), ['Angebot.pdf', 'groß.bin']);
      assert.ok(Buffer.from(o.sent()[0].attachments[0].contentBytes, 'base64').equals(paper()) && Buffer.from(o.sent()[0].attachments[1].contentBytes, 'base64').equals(large));
      // A draft from the mailbox: one file is taken out, the other stays where it is
      await folder(page, 'Entwürfe').click();
      await row(page, 'Halb fertig').dblclick({ position: { x: 200, y: 30 } });
      await page.click('[aria-label="alt.txt entfernen"]');
      await editor(page).click();
      await page.keyboard.type('Jetzt schon. ');
      await post(o, page);
      assert.deepEqual(o.sent()[1].attachments.map((a) => a.name), ['plan.txt']);
      assert.match(o.sent()[1].body.content, /Jetzt schon/);
      await o.close();
    }
  });

  await step('Ein Anhang übersteht jedes Neuschreiben', async () => {
    const o = await office({ keep: true });
    const page = await o.page();
    await o.connect(page);
    // Stored as a Blob by an earlier version
    if (name !== 'webkit') {
      const text = await model(page, async (app) => {
        const { store } = app.model;
        await store.write({ drafts: { put: [{ key: 'probe', account: app.online()[0].key, state: 'draft', files: [{ name: 'a', blob: new Blob(['alt']) }] }] } });
        const back = await store.get('drafts', 'probe');
        await store.write({ drafts: { del: ['probe'] } });
        return back.files[0].blob.text();
      });
      assert.equal(text, 'alt');
    }
    for (let i = 0; i < 6; i++) {
      await letter(page, { to: 'ole@werft.example', subject: 'Plan ' + i, text: 'Eins.' });
      await page.setInputFiles('#c-files', [{ name: 'Angebot.pdf', mimeType: 'application/pdf', buffer: paper() }, { name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('Plan ' + i) }]);
      await page.locator('.letter .file', { hasText: 'plan.txt' }).waitFor();
      await stored(page);
      await page.reload();
      await page.locator('.letter .file', { hasText: 'plan.txt' }).waitFor();
      await editor(page).click();
      await page.keyboard.type('Zwei. ');
      await stored(page);
      // As it lies in the database, not as the page sees it
      const kinds = await page.evaluate(() => new Promise((ok, no) => {
        const open = indexedDB.open('briefhafen');
        open.onerror = () => no(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('drafts').objectStore('drafts').getAll();
          all.onsuccess = () => (open.result.close(), ok(all.result.flatMap((d) => d.files.map((f) => f.blob instanceof Blob))));
        };
      }));
      assert.deepEqual(kinds, [false, false]);
      await post(o, page);
      const m = o.sent().at(-1);
      assert.equal(m.subject, 'Plan ' + i);
      assert.deepEqual(m.attachments.map((a) => a.name), ['Angebot.pdf', 'plan.txt']);
      assert.equal(Buffer.from(m.attachments[1].contentBytes, 'base64').toString(), 'Plan ' + i);
    }
    await o.close();
  });

  await step('Anmeldung', async () => {
    // As a file it says why not, and where it works
    for (const colorScheme of ['light', 'dark']) {
      const file = await open({ colorScheme });
      await file.click('.way >> text=Microsoft-Konto verbinden');
      assert.match(await file.locator('dialog').textContent(), /als Datei geöffnet.*npm start.*http:\/\/localhost:8317\/.*https/s);
      await accessible(file, 'Hinweis bei Dateien');
      await shot(file, `verbinden-datei-${colorScheme}`);
      assert.deepEqual(file.outside, []);
      await file.context().close();
    }
    const o = await office();
    const page = await o.page();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await page.click('.way >> text=Microsoft-Konto verbinden');
      assert.equal(await page.locator('.redirect').textContent(), HOME);
      await accessible(page, 'Verbinden ' + colorScheme);
      await shot(page, `verbinden-${colorScheme}`);
      await page.keyboard.press('Escape');
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.click('.way >> text=Microsoft-Konto verbinden');
    await page.locator('dialog input').first().fill('keine Kennung');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /32 Ziffern und Buchstaben/.test(document.querySelector('.dialog-error').textContent));
    // Refused at first
    o.refuse = 'AADSTS65004: User declined to consent.';
    await page.locator('dialog input').first().fill(CLIENT);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-notice=login]');
    assert.match(await page.locator('[data-notice=login]').textContent(), /Die Anmeldung wurde abgebrochen oder nicht freigegeben\. Hast du die IT darum gebeten, warte auf ihre Antwort.*\(AADSTS65004\)/);
    assert.equal(new URL(page.url()).hash, '', 'die Antwort bleibt nicht in der Adresse');
    o.refuse = '';
    await page.click('[data-notice=login] button >> text=Noch einmal');
    assert.equal(await page.locator('dialog input').first().inputValue(), CLIENT);
    await page.click('dialog >> text=Bei Microsoft anmelden');
    await o.synced(page);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).length), 0, 'Zugänge stehen nur im Tab');

    // The sign-in runs out while a letter is open
    await letter(page, { to: 'ole@werft.example', subject: 'Lange Leitung', text: 'Anfang.' });
    await stored(page);
    o.dead = true;
    o.live.clear();
    await page.evaluate(() => window.briefhafen.app.sync());
    await page.waitForSelector('.apart');
    assert.equal(await page.locator('.side-foot .state').textContent(), 'Nicht verbunden');
    assert.deepEqual(await page.locator('#notices .notice[role=alert]:visible').allTextContents(), [], 'ein ruhiger Hinweis, keine Fehlermeldung');
    await editor(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Letztes Wort.');
    // Somebody else signs in by mistake
    o.who = 'bo';
    await page.click('.apart button');
    await page.waitForSelector('[data-notice=login]');
    assert.match(await page.locator('[data-notice=login]').textContent(), /bo@verein.example, dieses Postfach gehört aber zu mira@hafen.example/);
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Anfang\. Letztes Wort\./, 'der Entwurf liegt wieder offen, auch wenn die Anmeldung scheitert');
    // Sent without a connection it waits, and goes out once after signing in
    await press(page);
    await says(page, 'Liegt im Postausgang, bis das Postfach verbunden ist.');
    await o.tick(60000);
    await folder(page, 'Postausgang').click();
    await row(page, 'Lange Leitung').click({ position: { x: 200, y: 30 } });
    await page.waitForFunction(() => /sobald das Postfach verbunden ist/.test(document.querySelector('.mail-body')?.textContent));
    await page.reload();
    await page.waitForSelector('[data-notice=login]');
    assert.match(await page.locator('[data-notice=login]').textContent(), /Im Postausgang wartet Post/);
    assert.equal(o.sent().length, 0);
    await o.connect(page);
    await page.waitForFunction(() => !window.briefhafen.app.model.all('drafts').length);
    assert.deepEqual(o.sent().map((m) => m.subject), ['Lange Leitung']);
    // This time the sign-in works, and the letter lies there with its very last words
    await letter(page, { to: 'ole@werft.example', subject: 'Zweiter Anlauf', text: 'Bleib hier.' });
    o.dead = true;
    o.live.clear();
    await page.evaluate(() => window.briefhafen.app.sync());
    await page.waitForSelector('.apart');
    await editor(page).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Bis zuletzt.');
    await page.click('.apart button');
    await page.waitForSelector('.apart', { state: 'detached' });
    await o.synced(page);
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Bleib hier\. Bis zuletzt\./);
    await o.close();
  });

  await step('Konten', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    assert.equal(await folder(page, 'Alle Posteingänge').count(), 0);
    await o.connect(page, 'bo');
    await folder(page, 'Alle Posteingänge').click();
    await heading(page, 'Alle Posteingänge');
    await row(page, 'Beitrag für das nächste Jahr').waitFor();
    assert.match(await row(page, 'Beitrag für').textContent(), /bo@verein.example/);
    assert.match(await row(page, 'Planken für den Steg').textContent(), /mira@hafen.example/);
    assert.match(await folder(page, 'Alle Posteingänge').textContent(), /2/);
    await accessible(page, 'Zwei Konten');
    await shot(page, 'konten-light');
    // Marked across both mailboxes: archiving works for each, moving does not
    await row(page, 'Beitrag für').click({ position: { x: 200, y: 30 } });
    await row(page, 'Schlüssel gefunden').click({ modifiers: [mod], position: { x: 200, y: 30 } });
    await page.waitForFunction(() => document.querySelector('.marking').textContent.includes('2 markiert'));
    assert.equal(await page.locator('.marks-bar [data-command=move]').isDisabled(), true);
    await page.click('.marks-bar [data-command=archive]');
    await says(page, '2 Nachrichten archiviert');
    await page.waitForFunction(() => !window.briefhafen.app.model.all('ops').length);
    assert.deepEqual([o.mail.mira, o.mail.bo].map((g) => g.all().filter((m) => m.parentFolderId === g.folder('archive').id).map((m) => m.subject)), [['Schlüssel gefunden'], ['Beitrag für das nächste Jahr']]);
    await page.keyboard.press(mod + '+z');
    await row(page, 'Beitrag für').waitFor();
    await row(page, 'Beitrag für').dragTo(page.locator('section[aria-label="Mira Falk"] .folder', { hasText: 'Archiv' }), { sourcePosition: { x: 200, y: 30 } });
    await says(page, 'Von einem Postfach in ein anderes lässt sich nichts verschieben.');
    // The sender chooses mailbox and signature
    await model(page, (app) => { const key = (n) => app.accounts().find((a) => a.name === n).key; return app.model.commit({ settings: { put: [{ key: 'signature.' + key('Mira Falk'), value: 'Gruß, Mira' }, { key: 'signature.' + key('Bo Lind'), value: 'Gruß, Bo' }] } }); });
    await folder(page, 'Alle Posteingänge').click();
    await letter(page, { to: 'ole@werft.example', subject: 'Von wem', text: 'Rat mal.' });
    const by = () => page.locator('#c-from').evaluate((e) => e.selectedOptions[0].textContent);
    const other = (await by()).startsWith('Bo') ? 'Mira Falk <mira@hafen.example>' : 'Bo Lind <bo@verein.example>';
    await page.selectOption('#c-from', { label: other });
    await page.selectOption('#c-from', { label: 'Bo Lind <bo@verein.example>' });
    assert.match(await editor(page).innerText(), /Rat mal\.[\s\S]*Gruß, Bo/);
    assert.doesNotMatch(await editor(page).innerText(), /Gruß, Mira/);
    await post(o, page);
    assert.deepEqual([o.mail.mira, o.mail.bo].map((g) => g.outbound.length), [0, 1]);
    assert.match(o.mail.bo.outbound[0].body.content, /Gruß, Bo/);

    // Taking one out removes only the copy, and says what is lost
    await page.locator('section[aria-label="Bo Lind"] .folder', { hasText: 'Posteingang' }).click();
    await letter(page, { subject: 'Nur hier', text: 'Entwurf.' });
    await stored(page);
    await page.click('#compose .shut');
    const second = await o.page();
    await folder(second, 'Alle Posteingänge').waitFor();
    await page.click('[aria-label=Einstellungen]');
    await page.click('[aria-label="Bo Lind entfernen"]');
    assert.match(await page.locator('dialog').last().textContent(), /nur die Kopie in diesem Browser.*ein Entwurf, der nur hier liegt/s);
    await page.click('dialog >> text="Entfernen" >> nth=-1');
    await page.waitForFunction(() => !document.querySelector('[aria-label="Bo Lind entfernen"]'));
    await page.click('dialog >> text=Fertig');
    assert.equal(await folder(page, 'Alle Posteingänge').count(), 0);
    const left = await page.evaluate(async () => { const { store } = window.briefhafen.app.model; const rest = {}; for (const t of ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops']) rest[t] = (await store.all(t)).filter((x) => !(x.account || x.key).startsWith(window.briefhafen.app.accounts()[0].key)).length; return rest; });
    assert.deepEqual(left, { accounts: 0, folders: 0, messages: 0, bodies: 0, drafts: 0, ops: 0 });
    assert.ok(o.mail.bo.all().some((m) => m.subject === 'Beitrag für das nächste Jahr' && m.parentFolderId === o.mail.bo.folder('inbox').id));
    await second.waitForFunction(() => ![...document.querySelectorAll('.folder')].some((f) => f.textContent.includes('Alle Posteingänge')));

    // Everything
    await letter(page, { subject: 'Weg damit', text: 'Auch der hier.' });
    await page.click('[aria-label=Einstellungen]');
    await page.click('dialog >> text=Alles Örtliche löschen');
    await page.click('dialog >> text="Alles löschen"');
    await page.waitForSelector('#start:not([hidden])');
    await second.waitForSelector('#start:not([hidden])');
    assert.deepEqual(await page.evaluate(async () => [Object.keys(localStorage), Object.keys(sessionStorage), (await Promise.all(['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops', 'settings'].map((t) => window.briefhafen.app.model.store.all(t)))).flat().length]), [[], [], 0]);
    assert.equal(o.mail.mira.all().filter((m) => m.parentFolderId === 'purged').length, 0);
    await o.close();
  });

  await step('Einstellungen', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    const dialog = async () => (await page.click('[aria-label=Einstellungen]'), page.waitForSelector('.settings'));
    const choose = (text) => page.locator('.segments label', { hasText: new RegExp('^' + text + '$') }).click();
    const setting = (key) => model(page, (app, k) => app.model.setting(k, null), key);
    await folder(page, 'Posteingang').click();
    await row(page, 'Alte Planken').waitFor();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await dialog();
      await accessible(page, 'Einstellungen ' + colorScheme);
      await shot(page, `einstellungen-${colorScheme}`);
      await page.click('dialog >> text=Fertig');
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await dialog();
    await choose('Dunkel');
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(10, 26, 31)');
    await choose('Dicht');
    await page.waitForFunction(() => document.documentElement.dataset.density === 'dense');
    await page.fill('.box textarea', 'Mira Falk\nHafenbüro');
    await page.click('text=Einzelne Buchstaben als Tasten');
    // A shorter window clears away what lies outside, a longer one brings it back
    await choose('30 Tagen');
    await page.waitForFunction(() => !window.briefhafen.app.model.all('messages').some((m) => m.subject === 'Alte Planken'));
    assert.ok(o.mail.mira.all().some((m) => m.subject === 'Alte Planken' && m.parentFolderId === o.mail.mira.folder('inbox').id), 'nur hier, nicht bei Microsoft');
    await choose('365 Tagen');
    await page.waitForFunction(() => window.briefhafen.app.model.all('messages').some((m) => m.subject === 'Alte Planken'));
    await choose('5 s');
    await page.waitForFunction(() => window.briefhafen.app.model.setting('wait') === 5);
    await page.click('dialog >> text=Tasten und Lizenzen');
    assert.match(await page.locator('dialog').last().textContent(), /DOMPurify/);
    await page.keyboard.press('Escape');
    await page.click('dialog >> text=Fertig');
    await page.reload();
    await o.synced(page);
    assert.deepEqual(await Promise.all(['theme', 'density', 'days', 'wait', 'keys'].map(setting)), ['dark', 'dense', 365, 5, false]);
    await page.keyboard.press('n');
    await page.waitForTimeout(100);
    assert.equal(await editor(page).count(), 0, 'Buchstaben sind abgeschaltet');
    // This time nothing pushes. The clock of the program rings by itself after five real seconds.
    await letter(page, { to: 'ole@werft.example', subject: 'Von selbst', text: 'Los.' });
    assert.match(await editor(page).innerText(), /Los\.[\s\S]*Mira Falk\nHafenbüro/);
    await press(page);
    await says(page, 'Wird in 5 Sekunden gesendet.');
    await o.tick(5000);
    await says(page, 'Gesendet.');
    // Without any delay it goes at once
    await dialog();
    await choose('Keine');
    await page.waitForFunction(() => window.briefhafen.app.model.setting('wait') === 0);
    await page.click('dialog >> text=Fertig');
    await letter(page, { to: 'ole@werft.example', subject: 'Sofort', text: 'Los.' });
    await press(page);
    for (let i = 0; i < 100 && o.sent().length < 2; i++) await page.waitForTimeout(100);
    assert.deepEqual(o.sent().map((m) => m.subject), ['Von selbst', 'Sofort']);
    await o.close();
  });

  await step('Postausgang', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    const text = (t) => page.waitForFunction((t) => document.querySelector('.mail-body')?.textContent.includes(t), t);
    // The answer to "send" is lost, and then the whole connection
    await letter(page, { to: 'ole@werft.example', subject: 'Funkloch', text: 'Ist es angekommen?' });
    o.mail.mira.fail({ match: /\/send$/, lost: true });
    // The first look belongs to the count before "send". How many follow depends on how busy this machine is.
    let dead = true;
    o.mail.mira.fail({ match: { test: (what) => dead && /select=isDraft/.test(what) }, offline: true, times: Infinity, after: 1 });
    await post(o, page);
    await folder(page, 'Postausgang').click();
    await row(page, 'Funkloch').click({ position: { x: 200, y: 30 } });
    await text('klärt Briefhafen in den nächsten Minuten');
    assert.match(await row(page, 'Funkloch').textContent(), /Unklar/);
    assert.equal(o.sent().length, 1);
    // It looks before it sends again
    dead = false;
    await page.click('[aria-label="Jetzt abgleichen"]');
    await gone(page, 'Funkloch');
    assert.equal(o.sent().length, 1, 'nicht doppelt');

    // Refused by Microsoft: said at once, and the person decides
    await letter(page, { to: 'ole@werft.example', subject: 'Abgelehnt', text: 'Bitte.' });
    o.mail.mira.fail({ match: /\/send$/, status: 403, code: 'ErrorAccessDenied' });
    await post(o, page);
    await says(page, 'Angehalten: Abgelehnt.');
    await folder(page, 'Posteingang').click();
    await page.click('#toast >> text=Ansehen');
    await row(page, 'Abgelehnt').click({ position: { x: 200, y: 30 } });
    await text('Angehalten.');
    await page.click('#reader [data-command=resend]');
    await says(page, 'Gesendet.');
    assert.deepEqual(o.sent().map((m) => m.subject), ['Funkloch', 'Abgelehnt']);

    // No connection at all: it waits and says so
    await letter(page, { to: 'ole@werft.example', subject: 'Offline', text: 'Später.' });
    o.mail.mira.fail({ match: /^POST .*\/me\/messages$/, offline: true });
    await press(page);
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await o.tick(10001);
    await says(page, 'Noch nicht gesendet.');
    await row(page, 'Offline').click({ position: { x: 200, y: 30 } });
    await text('versucht es von selbst wieder');
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await gone(page, 'Offline');
    assert.equal(o.sent().length, 3);

    // On its way: too late to take back
    let go;
    o.hold = (what) => (/\/send$/.test(what) ? new Promise((ok) => (go = ok)) : null);
    await letter(page, { to: 'ole@werft.example', subject: 'Unterwegs', text: 'Gleich.' });
    await press(page);
    await says(page, 'Wird in 10 Sekunden gesendet.');
    // Open already when its time is up: what stands there changes with it.
    await row(page, 'Unterwegs').click({ position: { x: 200, y: 30 } });
    await text('Bis dahin kannst du sie zurückholen');
    await o.tick(10001);
    const sending = page.evaluate(() => window.briefhafen.app.sync(true));
    await text('nicht mehr zurückholen');
    assert.match(await page.frameLocator('.mail-body iframe').locator('body').innerText(), /Gleich\./);
    for (let i = 0; i < 50 && !go; i++) await page.waitForTimeout(100);
    assert.equal(await page.locator('#reader .bar-main button').count(), 0, 'nichts, was so täte, als ginge es noch');
    o.hold = null;
    go();
    await sending;
    assert.equal(o.sent().length, 4);
    await o.close();

    // All four side by side
    for (const [colorScheme, width] of [['light', 1440], ['dark', 1440], ['light', 390]]) {
      const page = await trial({ colorScheme, width, height: width < 700 ? 844 : 900 });
      // The states are set by hand, so the outbox must not clear them up.
      await model(page, (app) => (app.engine('probe').outbox.run = async () => {}, app.model.commit({ drafts: { put: [
        ['waiting', 'Bretter für die Bühne', 'ole.brandt@werkstatt.example', 'Ole Brandt', ''],
        ['running', 'Schlüssel für Halle 2', 'vorstand@segelverein.example', 'Segelverein am Kai', ''],
        ['unsure', 'Antwort an die Bücherei', 'ausleihe@buecherei.example', 'Bücherei am Markt', 'Keine Verbindung zu Microsoft.'],
        ['stopped', 'Bilder vom Sommerfest', 'ida@hafen.example', 'Ida Lorenz', 'Microsoft verweigert das Recht dazu.'],
      ].map(([state, subject, address, name, error], i) => ({ key: 'z' + i, account: 'probe', kind: 'new', to: [{ name, address }], cc: [], bcc: [], rest: {}, subject, html: '<div>Hallo,</div><div>die Sache ist geklärt.</div>', preview: 'Hallo, die Sache ist geklärt.', files: [], importance: 'normal', state, attempted: state !== 'waiting', sendAt: Date.now() + 9000, at: Date.now() - i * 6e5, rev: 2, error })) } })));
      if (width < 700) await page.click('.open-side');
      await folder(page, 'Postausgang').click();
      await page.waitForFunction(() => document.querySelectorAll('.row').length === 4);
      assert.deepEqual(await page.locator('.row em').allTextContents().then((l) => l.map((t) => t.trim())), ['Wartet', 'Wird gesendet', 'Unklar', 'Angehalten']);
      for (const subject of ['Bretter für die Bühne', 'Schlüssel für Halle 2', 'Antwort an die Bücherei', 'Bilder vom Sommerfest']) {
        await row(page, subject).click({ position: { x: 200, y: 30 } });
        await page.waitForFunction((s) => document.querySelector('.subject-line h2')?.textContent === s && document.querySelector('.mail-body :is(.hint, .warning) p'), subject);
        await accessible(page, subject + colorScheme);
        if (width < 700) await page.waitForFunction(() => document.body.dataset.pane === 'reader').then(() => fits(page, subject));
        await shot(page, `postausgang-${subject.split(' ')[0]}-${colorScheme}-${width}`);
        if (width < 700) await page.goBack();
      }
      assert.equal((await drafts(page, 'waiting')).length, 1, 'ansehen holt nichts zurück');
      await page.context().close();
    }
  });

  await step('Schreiben schmal', async () => {
    for (const colorScheme of ['light', 'dark']) {
      const before = () => Object.defineProperty(window, 'visualViewport', { value: Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 }) });
      const page = await trial({ width: 390, height: 844, colorScheme, before, ...(name === 'firefox' ? {} : { hasTouch: true, isMobile: true }) });
      const pane = (p) => page.waitForFunction((x) => document.body.dataset.pane === x, p);
      await page.click('.write-here');
      await pane('compose');
      await page.keyboard.type('selma@hafen.example,');
      await page.click('.copies');
      await page.keyboard.type('jon');
      await page.waitForSelector('#c-cc-hits:not([hidden])');
      await fits(page, 'Vorschläge');
      await shot(page, `schreiben-vorschlag-${colorScheme}-390`);
      await page.keyboard.press('Enter');
      await page.fill('#c-subject', 'Anlegen am Donnerstag');
      await page.setInputFiles('#c-files', { name: 'Liegeplan Winter mit einem langen Namen.pdf', mimeType: 'application/pdf', buffer: paper() });
      await editor(page).click();
      await page.keyboard.type('Hallo Selma,');
      await fits(page, 'Schreiben');
      await accessible(page, 'Schreiben schmal ' + colorScheme);
      await shot(page, `schreiben-${colorScheme}-390`);
      // The keyboard comes up: 844 points of page, 480 of them to be seen, moved down a little as iOS does.
      // A real one cannot be had here, only its measurements.
      const keyboard = (height, offsetTop) => page.evaluate(([height, offsetTop]) => { Object.assign(visualViewport, { height, offsetTop }); visualViewport.dispatchEvent(new Event('resize')); }, [height, offsetTop]);
      await keyboard(480, 60);
      for (let i = 1; i < 16; i++) {
        await page.keyboard.press('Enter');
        await page.keyboard.type('Zeile ' + i);
      }
      await keyboard(470, 60);
      const seen = await page.evaluate(() => {
        const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom]; };
        const caret = getSelection().getRangeAt(0).getBoundingClientRect();
        return { send: box('#compose .bar .main'), tools: box('.tools-bar'), caret: [caret.top, caret.bottom], sheet: box('#compose .sheet') };
      });
      assert.ok(seen.send[0] >= 60 && seen.tools[1] <= 530.5 && seen.tools[0] >= seen.sheet[1] - 1, JSON.stringify(seen));
      assert.ok(seen.caret[0] >= seen.sheet[0] && seen.caret[1] <= seen.sheet[1], 'die Zeile mit der Schreibmarke bleibt zu sehen: ' + JSON.stringify(seen));
      assert.equal(await page.locator('[data-notice=trial]').isVisible(), false);
      assert.equal(await page.locator('.notice.reminder').evaluate((e) => getComputedStyle(e).visibility), 'hidden');
      assert.match(await page.locator('.saved').evaluate((e) => getComputedStyle(e, '::before').content), /Probierpostfach/);
      await fits(page, 'mit Tastatur');
      await shot(page, `schreiben-tastatur-${colorScheme}-390`);
      await page.click('[data-tool=bold]');
      await page.keyboard.type(' fett');
      assert.match(await editor(page).innerHTML(), /<b>.*fett/);
      await keyboard(844, 0);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('typing')), false);
      assert.equal(await page.locator('[data-notice=trial]').isVisible(), true);
      assert.equal(await page.locator('.notice.reminder').evaluate((e) => getComputedStyle(e).visibility), 'visible');
      // Back means saved
      await page.goBack();
      await pane('list');
      await says(page, 'Der Entwurf liegt in „Entwürfe“, aber nur bis zum Schließen.');
      await page.click('#toast >> text=Weiterschreiben');
      await pane('compose');
      assert.match(await editor(page).innerText(), /Zeile 15/);
      await press(page);
      await pane('list');
      await says(page, 'Wird in 10 Sekunden');
      await row(page, 'Lesekreis').click();
      await pane('reader');
      await page.click('#reader [data-command=reply]');
      await pane('compose');
      await page.click('#compose .back');
      await pane('reader');
      await page.goBack();
      await pane('list');
      // The other two sheets
      await page.click('.open-side');
      await pane('folders');
      await page.click('[aria-label=Einstellungen]');
      await fits(page, 'Einstellungen schmal');
      await accessible(page, 'Einstellungen schmal ' + colorScheme);
      await shot(page, `einstellungen-${colorScheme}-390`);
      await page.context().close();
      const file = await office({ width: 390, height: 844, colorScheme });
      const start = await file.page();
      await start.click('.way >> text=Microsoft-Konto verbinden');
      await fits(start, 'Verbinden schmal');
      await shot(start, `verbinden-${colorScheme}-390`);
      await file.close();
    }
  });

  await step('Schreiben hell und dunkel', async () => {
    for (const colorScheme of ['light', 'dark'])
      for (const [width, height] of [[1440, 900], [820, 1180]]) {
        const page = await trial({ colorScheme, width, height });
        await model(page, (app) => app.model.set('signature.probe', 'Mira Falk\nHafenbüro, Kai 4'));
await page.click(width < 1000 ? '.write-here' : '[data-command=new]');
        await page.fill('#c-subject', 'Slipwagen für das Frühjahr');
        await page.focus('#c-to');
        await page.keyboard.type('ole.brandt@werkstatt.example,vorstand@segelverein.example,');
        await editor(page).click({ position: { x: 30, y: 24 } });
        await page.keyboard.type('Hallo zusammen,');
        await page.keyboard.press('Enter');
        await page.keyboard.type('der Slipwagen kommt im März. Bis dahin brauchen wir:');
        await page.keyboard.press('Enter');
        await page.click('[data-tool=insertUnorderedList]');
        await page.keyboard.type('zwei Bretter, je drei Meter');
        await page.keyboard.press('Enter');
        await page.keyboard.type('acht Schrauben');
        await page.setInputFiles('#c-files', [{ name: 'Skizze.pdf', mimeType: 'application/pdf', buffer: paper() }, { name: 'Kai.png', mimeType: 'image/png', buffer: picture() }]);
        await page.locator('.letter .file', { hasText: 'Kai.png' }).waitFor();
        await page.click('.important');
        await accessible(page, 'Schreiben ' + colorScheme);
        await shot(page, `schreiben-${colorScheme}-${width}`);
        await page.fill('#c-to', 'kaputt@');
        await press(page);
        await page.waitForSelector('.trouble p');
        await accessible(page, 'Schreiben mit Hinweis ' + colorScheme);
        await page.fill('#c-to', '');
        await page.click('#compose .shut:visible');
        await read(page, 'Angebot 118');
        await page.keyboard.press('r');
        await editor(page).waitFor();
        await page.keyboard.type('Danke, das passt so.');
        await page.click('.quoted summary');
        await page.waitForSelector('.preview-box iframe');
        await page.waitForTimeout(200);
        await accessible(page, 'Antworten ' + colorScheme);
        await shot(page, `antworten-${colorScheme}-${width}`);
        await page.context().close();
      }
  });

  await step('Quelltext, EML und Druck', async () => {
    const page = await trial();
    await read(page, 'Dein Rad ist fertig');
    const choose = async (what) => {
      await page.click('#reader .bar [aria-label=Mehr]');
      await page.click('.menu >> text=' + what);
    };
    await choose('Quelltext ansehen');
    await page.waitForSelector('dialog .source');
    assert.match(await page.locator('dialog .source').textContent(), /Message-ID: [\s\S]*neues Ritzel/);
    await page.click('dialog >> text=Als EML sichern');
    // What is in it was written by somebody else, and Safari runs it as a page.
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('dialog >> text=Trotzdem sichern')]);
    assert.equal(file.suggestedFilename(), 'Dein Rad ist fertig.eml');
    await page.click('dialog footer >> text=Schließen');
    await choose('Drucken');
    // Firefox stops frames and timers of the page while it prints, so the waiting happens out here.
    let printed = '';
    for (let i = 0; i < 100 && !/neues Ritzel/.test(printed); i++) {
      await new Promise((r) => setTimeout(r, 100));
      printed = await page.evaluate(() => {
        const body = document.querySelector('.print-frame')?.contentDocument?.body;
        return body ? (body.firstElementChild?.shadowRoot?.textContent || '') + body.textContent : '';
      });
    }
    assert.match(printed, /Von: Fahrradladen.*neues Ritzel/s);
    assert.ok(!(await page.locator('.print-frame').getAttribute('sandbox')).includes('scripts'));
    await page.context().close();
  });

  await step('Ordnen und zurücknehmen', async () => {
    const page = await trial();
    await read(page, 'Dein Rad ist fertig');
    await page.click('#reader [data-command=archive]');
    await says(page, 'Archiviert');
    await gone(page, 'Dein Rad ist fertig');
    assert.match(await page.locator('.row.on').textContent(), /Lesekreis|Bodo/, 'die nächste Zeile ist dran');
    assert.equal((await server(page, 'Dein Rad ist fertig')).folder, 'Archiv');
    await page.click('#toast >> text=Rückgängig');
    await row(page, 'Dein Rad ist fertig').waitFor();
    assert.equal((await server(page, 'Dein Rad ist fertig')).folder, 'Posteingang');
    // Delete a whole conversation by key, take it back by key
    await read(page, 'wer macht was');
    await page.keyboard.press('Delete');
    await says(page, '4 Nachrichten gelöscht');
    await page.keyboard.press(mod + '+z');
    await says(page, 'Zurückgenommen');
    await row(page, 'wer macht was').waitFor();
    // Emptied elsewhere in the meantime: nothing or only a part of it comes back, and that is said.
    for (const [subject, left, text] of [['Winterlager', 0, 'Die Nachricht gibt es nicht mehr'], ['wer macht was', 1, 'Zurückgenommen: 4 Nachrichten gelöscht. Eine davon kam zurück, die anderen gibt es nicht mehr.']]) {
      const p = await trial();
      await read(p, subject);
      await p.keyboard.press('Delete');
      await says(p, 'elöscht');
      await model(p, async (app, left) => {
        await app.sync();
        for (const m of app.graph.all().filter((m) => m.parentFolderId === app.graph.folder('deleteditems').id).slice(left)) app.graph.purge(m);
        await app.sync();
      }, left);
      await p.keyboard.press(mod + '+z');
      await says(p, text);
      await p.context().close();
    }
    // Marks
    await read(page, 'Ablesung der Heizung');
    await page.keyboard.press('s');
    await row(page, 'Ablesung').locator('.flagged').waitFor();
    await page.keyboard.press('u');
    await page.waitForFunction(() => document.querySelector('.row.on').classList.contains('unread'));
    await page.waitForTimeout(900);
    assert.deepEqual(await server(page, 'Ablesung der Heizung am 14. Januar'), { read: false, flag: 'flagged', folder: 'Posteingang' }, 'bleibt ungelesen, obwohl sie offen ist');
    // Junk and back
    await page.click('#reader [data-command=junk]');
    await says(page, 'Junk');
    await folder(page, 'Junk').click();
    await read(page, 'Ablesung der Heizung');
    await page.click('#reader [aria-label="Kein Junk"]');
    await gone(page, 'Ablesung');
    assert.equal(await where(page, 'Ablesung der Heizung am 14. Januar'), 'inbox');
    // Move by dialog
    await folder(page, 'Posteingang').click();
    await read(page, 'Winterlager');
    await page.click('#reader [data-command=move]');
    await page.fill('dialog input', 'segel');
    await page.keyboard.press('Enter');
    await says(page, 'Verschoben nach „Segelverein“');
    assert.equal((await server(page, 'Winterlager: bitte Namen an die Boote')).folder, 'Segelverein');
    // Move several by dragging
    await row(page, 'Zwei Bücher').click({ position: { x: 200, y: 30 } });
    await row(page, 'Buchung bestätigt').click({ modifiers: [mod], position: { x: 200, y: 30 } });
    await page.waitForFunction(() => document.querySelector('.marking').textContent.includes('2 markiert'));
    await row(page, 'Zwei Bücher').dragTo(folder(page, 'Rechnungen'), { sourcePosition: { x: 200, y: 30 } });
    await says(page, '2 Nachrichten verschoben nach „Rechnungen“');
    assert.equal((await server(page, 'Zwei Bücher sind fällig')).folder, 'Rechnungen');
    // A range, and nothing happens to what is not marked
    await page.locator('.row').nth(0).click({ position: { x: 200, y: 30 } });
    await page.locator('.row').nth(2).click({ modifiers: ['Shift'], position: { x: 200, y: 30 } });
    await page.waitForFunction(() => document.querySelectorAll('.row.on').length === 3);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.row.on').length === 1);
    // For good, after a question
    await folder(page, 'Gelöscht').click();
    await read(page, 'Winterrabatt');
    await page.keyboard.press('Delete');
    await page.click('dialog >> text=Abbrechen');
    await row(page, 'Winterrabatt').waitFor();
    await page.keyboard.press('Delete');
    await page.click('dialog footer >> text=Endgültig löschen');
    await gone(page, 'Winterrabatt');
    assert.equal((await server(page, 'Winterrabatt auf Beleuchtung')).folder, 'purged');
    await page.click('[data-command=empty]');
    assert.match(await page.locator('dialog').textContent(), /„Gelöscht“ leeren/);
    await page.click('dialog footer >> text=Ordner leeren');
    await page.waitForSelector('.nothing');
    assert.equal(await page.locator('[data-command=empty]:visible').count(), 0);
    await page.context().close();
  });

  await step('Suchen', async () => {
    const page = await trial();
    await page.keyboard.press('/');
    await page.keyboard.type('von:jonte tor');
    await heading(page, 'Suche');
    await page.waitForFunction(() => /^2 Treffer im Geladenen|^Ein Treffer|^0 Treffer/.test(document.querySelector('.info').textContent));
    await page.fill('.search input', '');
    await heading(page, 'Posteingang');
    await page.focus('.search input');
    await page.click('.words >> text=hat:anhang');
    await page.waitForFunction(() => /Treffer/.test(document.querySelector('.info').textContent));
    assert.ok((await page.locator('.row').allTextContents()).every((t) => /Angebot/.test(t)));
    await page.fill('.search input', 'klampe');
    await page.waitForFunction(() => /^0 Treffer im Geladenen/.test(document.querySelector('.info').textContent));
    await page.click('text=Auf dem Server suchen');
    await row(page, 'Kleine Reparatur am Mast').waitFor();
    assert.match((await page.locator('.group').allTextContents()).join(), /Auf dem Server gefunden/);
    await read(page, 'Kleine Reparatur');
    await page.keyboard.press('s');
    await says(page, 'Gekennzeichnet');
    assert.equal((await server(page, 'Kleine Reparatur am Mast')).flag, 'flagged', 'auch ein Fund vom Server lässt sich ordnen');
    await page.context().close();
  });

  await step('Ältere und Filter', async () => {
    const page = await trial();
    await page.click('.tabs >> text=Ungelesen');
    await page.waitForFunction(() => document.querySelectorAll('.row').length === 6);
    await read(page, 'Dein Paket');
    await page.waitForFunction(() => !document.querySelector('.row.on').classList.contains('unread'));
    assert.equal(await page.locator('.row').count(), 6, 'was gerade offen ist, bleibt stehen');
    await row(page, 'Angebot 118').click();
    await gone(page, 'Dein Paket');
    await page.click('.tabs >> text=Alle');
    await page.locator('#list .scroller').evaluate((e) => (e.scrollTop = 1e6));
    await page.click('text=Ältere Nachrichten laden');
    await page.waitForFunction(() => window.briefhafen.app.model.all('messages').some((m) => m.subject === 'Kleine Reparatur am Mast'));
    await page.waitForFunction(() => !document.querySelector('.list-end button'));
    await page.click('[aria-label=Sortieren]');
    await page.click('.menu >> text=Nach Absender');
    await page.waitForFunction(() => /Bodo|Bücherei/.test(document.querySelector('.row').textContent) && !document.querySelector('.group'));
    await page.context().close();
  });

  await step('Tastatur', async () => {
    const page = await trial();
    const on = (text) => page.waitForFunction((t) => document.querySelectorAll('.row.on').length === 1 && document.querySelector('.row.on').textContent.includes(t), text);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await on('Ole Brandt');
    await page.keyboard.press('End');
    await on('Liegeplätze');
    await page.keyboard.press('Home');
    await on('Paketdienst');
    assert.ok(await page.evaluate(() => document.getElementById(document.querySelector('.rows').getAttribute('aria-activedescendant'))?.classList.contains('at')));
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await page.waitForFunction(() => document.querySelectorAll('.row.on').length === 3);
    await page.keyboard.press('Escape');
    await read(page, 'Der Kran dreht sich');
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'sheet');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('#reader .sheet').scrollTop > 200);
    await page.keyboard.press('Shift+Space');
    await page.waitForFunction(() => document.querySelector('#reader .sheet').scrollTop < 5);
    // After a click into the letter the keys still belong to the program
    await frame(page).locator('b').first().click();
    await page.keyboard.press('e');
    await says(page, 'Archiviert');
    const before = await model(page, (app) => app.model.all('messages').filter((m) => app.roleOf(m) === 'inbox').length);
    await page.keyboard.press('/');
    await page.keyboard.type('esu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+e');
    assert.equal(await model(page, (app) => app.model.all('messages').filter((m) => app.roleOf(m) === 'inbox').length), before, 'Buchstaben wirken nicht beim Tippen');
    await model(page, (app) => app.model.set('keys', false));
    await page.locator('.rows').focus();
    await page.keyboard.press('e');
    await page.waitForTimeout(150);
    assert.equal(await model(page, (app) => app.model.all('messages').filter((m) => app.roleOf(m) === 'inbox').length), before, 'abgeschaltet');
    await model(page, (app) => app.model.set('keys', true));
    await page.keyboard.press('?');
    assert.match(await page.locator('dialog').textContent(), /Entf.*Löschen/s);
    assert.match(await page.locator('dialog .keys').textContent(), /N.*Neue Nachricht.*R.*Antworten/s);
    await accessible(page, 'Tasten');
    await page.keyboard.press('Escape');
    // The widths of the columns
    await page.focus('#split-list');
    const wide = await page.locator('#list').evaluate((e) => e.offsetWidth);
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#list').evaluate((e) => e.offsetWidth), wide + 16);
    const spot = await page.locator('#split-folders').boundingBox();
    await page.mouse.move(spot.x, 400);
    await page.mouse.down();
    await page.mouse.move(spot.x + 40, 400, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(() => window.briefhafen.app.model.setting('widths').folders === 276 && document.querySelector('#folders').offsetWidth === 276);
    await page.context().close();
  });

  await step('Schmal', async () => {
    for (const colorScheme of ['light', 'dark']) {
      const page = await trial({ width: 390, height: 844, colorScheme, ...(name === 'firefox' ? {} : { hasTouch: true, isMobile: true }) });
      const pane = (p) => page.waitForFunction((x) => document.body.dataset.pane === x, p);
      await fits(page, 'Liste');
      await accessible(page, 'Liste schmal ' + colorScheme);
      await shot(page, `liste-${colorScheme}-390`);
      await row(page, 'Dein Konto wird').click();
      await pane('reader');
      await page.waitForSelector('.warning');
      await fits(page, 'Nachricht');
      await accessible(page, 'Nachricht schmal ' + colorScheme);
      await shot(page, `lesen-${colorScheme}-390`);
      await page.goBack();
      await pane('list');
      await row(page, 'Dein Konto wird').click();
      await pane('reader');
      await page.click('[data-command=delete]');
      await pane('list');
      await gone(page, 'Dein Konto wird');
      await page.click('.open-side');
      await pane('folders');
      await fits(page, 'Ordner');
      await accessible(page, 'Ordner schmal ' + colorScheme);
      await shot(page, `ordner-${colorScheme}-390`);
      await folder(page, 'Rechnungen').click();
      await pane('list');
      await heading(page, 'Rechnungen');
      await page.locator('.pick').first().click();
      await page.locator('.row').nth(1).click();
      await page.waitForFunction(() => document.querySelector('.marking').textContent.includes('2 markiert'));
      await fits(page, 'Markieren');
      await page.locator('.marks-bar [data-command=archive]').click();
      await says(page, '2 Nachrichten archiviert');
      await page.context().close();
    }
  });

  await step('Hell und dunkel', async () => {
    for (const colorScheme of ['light', 'dark'])
      for (const [width, height] of [[1440, 900], [820, 1180]]) {
        const page = await trial({ colorScheme, width, height });
        await read(page, 'Angebot 118');
        await page.waitForTimeout(900);
        await accessible(page, 'Lesen ' + colorScheme);
        await shot(page, `lesen-${colorScheme}-${width}`);
        await read(page, 'Dein Konto wird');
        await accessible(page, 'Warnung ' + colorScheme);
        await shot(page, `warnung-${colorScheme}-${width}`);
        await page.click('.pictures button', { timeout: 300 }).catch(() => {});
        await read(page, 'Der Kran');
        await shot(page, `rundbrief-${colorScheme}-${width}`);
        await page.locator('.row').nth(4).click({ modifiers: ['Shift'] });
        await accessible(page, 'Markiert ' + colorScheme);
        await shot(page, `markiert-${colorScheme}-${width}`);
        await page.keyboard.press('Escape');
        await row(page, 'Ida Lorenz').click({ button: 'right' });
        // An open menu holds the focus like a dialog, it needs no landmark around it.
        await accessible(page, 'Menü ' + colorScheme, { region: { enabled: false } });
        await shot(page, `menue-${colorScheme}-${width}`);
        await page.keyboard.press('Escape');
        await page.fill('.search input', 'seeschwalbe');
        await heading(page, 'Suche');
        await accessible(page, 'Suche ' + colorScheme);
        await shot(page, `suche-${colorScheme}-${width}`);
        await page.fill('.search input', '');
        await heading(page, 'Posteingang');
        await page.click('#reader [data-command=move]');
        await accessible(page, 'Verschieben ' + colorScheme);
        await shot(page, `verschieben-${colorScheme}-${width}`);
        await page.keyboard.press('Escape');
        if (width < 1000) {
          await page.click('.open-side');
          await page.waitForTimeout(300);
          await accessible(page, 'Ordner ' + colorScheme);
          await shot(page, `ordner-${colorScheme}-${width}`);
        } else
          for (const density of ['dense', 'airy']) {
            await model(page, (app, d) => app.model.set('density', d), density);
            await page.waitForTimeout(150);
            await accessible(page, density + colorScheme);
            await shot(page, `${density}-${colorScheme}-${width}`);
          }
        await page.context().close();
      }
    // The setting wins over the system
    const page = await trial({ colorScheme: 'light' });
    await model(page, (app) => app.model.set('theme', 'dark'));
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(10, 26, 31)');
    await page.context().close();
  });

  await step('Maildateien', async () => {
    const page = await open();
    const mbox = `From a Mon Dec 21 09:00:00 2026\n${eml('m1', 'Erste aus dem Archiv').replace(/\r/g, '')}\nFrom a Mon Dec 21 09:00:00 2026\n${eml('m2', 'Zweite aus dem Archiv').replace(/\r/g, '')}`;
    await page.setInputFiles('#files', [
      { name: 'eins.eml', mimeType: 'message/rfc822', buffer: Buffer.from(eml('e1', 'Eine einzelne Mail')) },
      { name: 'archiv.mbox', mimeType: 'application/mbox', buffer: Buffer.from(mbox) },
      { name: 'kaputt.eml', mimeType: 'message/rfc822', buffer: Buffer.from('nur Text') },
    ]);
    await says(page, '3 Mails geöffnet. Eine Datei ließ sich nicht als Mail lesen.');
    await heading(page, 'archiv.mbox');
    await read(page, 'Zweite aus dem Archiv');
    assert.match(await page.locator('.plain-text').textContent(), /Hallo aus der Datei m2/);
    await page.click('#reader .bar [aria-label=Mehr]');
    await page.click('.menu >> text=Quelltext ansehen');
    assert.match(await page.locator('dialog .source').textContent(), /Message-ID: <m2@werkstatt.example>/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#reader [data-command=junk]').isDisabled(), true, 'Dateien haben keinen Junk-Ordner');
    await page.keyboard.press('e');
    await says(page, 'Archiviert');
    await page.reload();
    await folder(page, /^\s*Archiv\s*$/).click();
    await row(page, 'Zweite aus dem Archiv').waitFor();
    // The same file again changes nothing, dropped this time
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], 'eins.eml'));
      for (const type of ['dragover', 'drop']) dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    }, eml('e1', 'Eine einzelne Mail'));
    await says(page, 'Eine war schon da.');
    await heading(page, 'Geöffnete Mails');
    // The trial never touches the real store
    await page.click('[aria-label=Öffnen]');
    await page.click('.menu >> text=Probierpostfach');
    await row(page, 'Dein Paket').waitFor();
    await page.click('text=Verlassen');
    await row(page, 'Eine einzelne Mail').waitFor();
    assert.equal(await model(page, (app) => app.model.all('messages').length), 3);
    // A second window sees changes
    const other = await open({ context: page.context() });
    await folder(other, 'Geöffnete Mails').click();
    await read(other, 'Eine einzelne Mail');
    await other.keyboard.press('e');
    await says(other, 'Archiviert');
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await gone(page, 'Eine einzelne Mail');
    assert.deepEqual([...page.outside, ...other.outside], []);
    await page.context().close();
  });

  await step('Echter Bestand', async () => {
    const page = await open();
    const connect = () => page.evaluate(async () => {
      const { app, trialGraph } = window.briefhafen;
      app.graph = trialGraph();
      app.engines.clear();
      if (!app.model.get('accounts', 'konto')) await app.model.commit({ accounts: { put: [{ key: 'konto', kind: 'graph', address: 'mira@hafen.example', name: 'Mira Falk', clientId: '00000000-0000-0000-0000-000000000000', tenant: 'common' }] } });
      await app.syncOne('konto');
    });
    await connect();
    await row(page, 'Dein Paket').waitFor();
    await read(page, 'Dein Rad ist fertig');
    await page.reload();
    await row(page, 'Dein Paket').waitFor();
    await page.waitForFunction(() => /Nicht verbunden/.test(document.querySelector('.side-foot').textContent));
    await read(page, 'Dein Rad ist fertig');
    await row(page, 'Winterlager').click();
    await page.waitForSelector('.mail .hint button');
    await page.keyboard.press('e');
    await says(page, 'Archiviert');
    assert.equal(await model(page, (app) => app.model.all('ops').filter((o) => o.kind === 'move').length), 1, 'ohne Verbindung wartet die Änderung');
    await connect();
    assert.equal((await server(page, 'Winterlager: bitte Namen an die Boote')).folder, 'Archiv');
    assert.deepEqual(page.outside, [], 'ohne Anmeldung keine Anfrage an Microsoft');
    await page.context().close();
  });

  await step('Ohne Speicher', async () => {
    const page = await open({ before: () => Object.defineProperty(window, 'indexedDB', { get: () => { throw new DOMException('gesperrt', 'SecurityError'); } }) });
    assert.match(await page.locator('[data-notice=storage]').textContent(), /kein dauerhaftes Speichern/);
    await page.setInputFiles('#files', [{ name: 'eins.eml', mimeType: 'message/rfc822', buffer: Buffer.from(eml('e1', 'Eine einzelne Mail')) }]);
    await row(page, 'Eine einzelne Mail').waitFor();
    await page.context().close();
    // Writing works there too, but nothing is called saved
    const o = await office({ before: () => Object.defineProperty(window, 'indexedDB', { get: () => { throw new DOMException('gesperrt', 'SecurityError'); } }) });
    const other = await o.page();
    await o.connect(other);
    await letter(other, { to: 'ole@werft.example', subject: 'Flüchtig', text: 'Nur hier.' });
    await stored(other);
    assert.equal(await other.locator('.saved').textContent(), 'Nur bis zum Schließen gemerkt');
    assert.equal(await other.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; }), true);
    o.dead = true;
    o.live.clear();
    await other.evaluate(() => window.briefhafen.app.sync());
    await other.click('.apart button');
    await says(other, 'gingen bei der Anmeldung verloren');
    assert.match(await editor(other).innerText(), /Nur hier/);
    await other.click('#compose .shut');
    await says(other, 'nur bis zum Schließen');
    assert.equal(await other.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; }), true, 'auch ein geschlossener Entwurf hält das Fenster auf');
    await other.click('.apart button');
    await says(other, 'gingen bei der Anmeldung verloren');
    await o.close();
  });

  // Puts a mail into the trial mailbox and opens it.
  const deliver = async (page, mail) => {
    await model(page, async (app, m) => (app.graph.deliver(m), await app.sync()), { from: recipient('ole@werft.example', 'Ole Brandt'), receivedDateTime: '2026-12-22T09:30:00Z', ...mail });
    await row(page, mail.subject).waitFor();
  };
  const htmlMail = (subject, content, more = {}) => ({ subject, body: { contentType: 'html', content }, ...more });

  await step('Versand klären', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await letter(page, { to: 'ole@werft.example', subject: 'Verschollen', text: 'Alt.' });
    o.mail.mira.fail({ match: /\/send$/, offline: true });
    await post(o, page);
    await folder(page, 'Postausgang').click();
    await row(page, 'Verschollen').click({ position: { x: 200, y: 30 } });
    await page.waitForFunction(() => window.briefhafen.app.model.all('drafts')[0]?.state === 'unsure');
    // After some minutes the person may decide. Microsoft works the first order off only now.
    await o.tick(6 * 60000);
    await page.evaluate(() => window.briefhafen.app.sync(true));
    await says(page, 'Angehalten: Verschollen');
    await page.click('#reader [data-command=edit]');
    await page.fill('#c-subject', 'Verschollen, neu');
    const first = o.mail.mira.all().find((m) => m.subject === 'Verschollen');
    const token = [...o.live].find(([, who]) => who === 'mira')[0];
    await o.mail.mira.handle({ method: 'POST', url: 'https://graph.microsoft.com/v1.0/me/messages/' + first.key + '/send', headers: { authorization: 'Bearer ' + token, prefer: 'IdType="ImmutableId"' } });
    await post(o, page);
    await says(page, 'frühere Fassung ging doch noch hinaus');
    assert.deepEqual(o.sent().map((m) => m.subject), ['Verschollen']);
    assert.equal(o.mail.mira.folder(first.parentFolderId).displayName, 'Gesendete Elemente', 'der Beleg bleibt liegen');
    await o.close();
  });

  await step('Tab stirbt beim Senden', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await letter(page, { to: 'ole@werft.example', subject: 'Mittendrin', text: 'Gleich.' });
    await stored(page);
    await model(page, async (app) => {
      const [d] = app.model.all('drafts');
      await app.model.commit({ drafts: { put: [{ ...d, state: 'running', attempted: true, attemptedAt: Date.now(), own: true, serverId: 'I000001' }] } });
    });
    await page.close({ runBeforeUnload: false });
    const next = await o.page();
    await next.waitForSelector('[data-notice=login] >> text=Versand einer Nachricht wurde unterbrochen');
    await folder(next, 'Postausgang').click();
    await row(next, 'Mittendrin').click({ position: { x: 200, y: 30 } });
    await next.waitForSelector('.mail-body >> text=Verbinde das Postfach, dann klärt Briefhafen');
    assert.ok(await next.locator('.mail-body >> text=Verbinden').last().isVisible());
    await o.context.close();
  });

  await step('Sperre beim Wechsel ins Probierpostfach', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    let go;
    const gate = new Promise((ok) => (go = ok));
    let held = false;
    o.hold = () => ((held = true), gate);
    // One run hangs at Microsoft and another is asked for. Then the trial opens.
    await model(page, (app) => {
      const { request } = navigator.locks;
      window.asked = [];
      navigator.locks.request = (name, ...more) => (window.asked.push(name), request.call(navigator.locks, name, ...more));
      window.key = app.online()[0].key;
      app.syncOne(window.key);
      app.syncOne(window.key);
      window.engine = app.engine(window.key);
    });
    while (!held) await page.waitForTimeout(20);
    await model(page, (app) => app.run('openTrial'));
    await page.waitForSelector('[data-notice=trial]');
    o.hold = null;
    go();
    await page.waitForFunction(() => !window.engine.running);
    assert.equal(await page.evaluate(() => window.asked.filter((n) => n.endsWith('.sync.' + window.key)).length), 2, 'auch der zweite Lauf hält die Sperre');
    await o.context.close();
  });

  await step('Entwurf anderswo geändert', async () => {
    const both = async (o) => {
      const page = await o.page();
      await o.connect(page);
      await folder(page, 'Entwürfe').click();
      await row(page, 'Halb fertig').dblclick();
      await editor(page).waitFor();
      await page.fill('#c-subject', 'Halb fertig, von hier');
      const there = o.mail.mira.all().find((m) => m.subject === 'Halb fertig');
      o.mail.mira.patch(there, { body: { contentType: 'html', content: '<p>Vom Telefon.</p>' } });
      await post(o, page);
      return { page, there };
    };
    const o = await office({ keep: name === 'webkit' });
    const { page, there } = await both(o);
    await says(page, 'an einem anderen Gerät geändert');
    assert.equal(o.sent().length, 0);
    assert.equal(there.body.content, '<p>Vom Telefon.</p>');
    // Both are there to compare
    await folder(page, 'Entwürfe').click();
    await row(page, 'Halb fertig').waitFor();
    await folder(page, 'Postausgang').click();
    await row(page, 'Halb fertig, von hier').click({ position: { x: 200, y: 30 } });
    await page.click('#reader [data-command=resend]');
    await says(page, 'Gesendet.');
    assert.deepEqual(o.sent()[0].attachments.map((a) => a.name), ['plan.txt', 'alt.txt']);
    assert.equal(there.isDraft, true);
    // The same when a first attempt from here has already written its text into the draft
    await folder(page, 'Entwürfe').click();
    await row(page, 'Halb fertig').dblclick();
    await editor(page).waitFor();
    await page.fill('#c-subject', 'Zweiter Versuch');
    o.mail.mira.fail({ match: /\/send$/, status: 403 });
    await post(o, page);
    await says(page, 'Angehalten');
    o.mail.mira.patch(there, { subject: 'Am Telefon weiter', body: { contentType: 'html', content: '<p>Neuer Text.</p>' } });
    there.attachments.push({ id: 'neu', name: 'preise.xlsx', contentType: 'x/y', contentBytes: btoa('Preise'), size: 6 });
    const resend = async () => {
      await folder(page, 'Postausgang').click();
      await row(page, 'Zweiter Versuch').click({ position: { x: 200, y: 30 } });
      await page.click('#reader [data-command=resend]');
    };
    await resend();
    await says(page, 'an einem anderen Gerät geändert');
    assert.equal(o.sent().length, 1);
    assert.deepEqual([there.subject, there.body.content, there.attachments.length], ['Am Telefon weiter', '<p>Neuer Text.</p>', 3]);
    await resend();
    await says(page, 'Gesendet.');
    assert.deepEqual(o.sent()[1].attachments.map((a) => a.name), ['plan.txt', 'alt.txt']);
    await o.close();
  });

  const idle = (page) => page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);

  await step('Entwurf am Telefon geändert, hier vor dem Abgleich geöffnet', async () => {
    const o = await office({ keep: name === 'webkit' });
    const page = await o.page();
    await o.connect(page);
    await folder(page, 'Entwürfe').click();
    await row(page, 'Halb fertig').waitFor();
    await idle(page);
    const there = o.mail.mira.all().find((m) => m.subject === 'Halb fertig');
    o.mail.mira.patch(there, { subject: 'Neuer Betreff', toRecipients: [recipient('chefin@werft.example', 'Chefin')], ccRecipients: [recipient('ida@werft.example', 'Ida')], importance: 'high', body: { contentType: 'html', content: '<p>Neuer Text vom Telefon.</p>' } });
    await row(page, 'Halb fertig').dblclick();
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Neuer Text vom Telefon/);
    assert.equal(await page.inputValue('#c-subject'), 'Neuer Betreff');
    const chips = async (line) => (await page.locator(`[data-line=${line}] .chip`).allTextContents()).map((t) => t.trim());
    assert.deepEqual([await chips('to'), await chips('cc'), await page.locator('.important').getAttribute('aria-pressed')], [['Chefin'], ['Ida'], 'true']);
    await post(o, page);
    await says(page, 'Gesendet.');
    assert.deepEqual(o.sent().map((m) => [m.subject, m.toRecipients.map((x) => x.emailAddress.address), m.importance, m.attachments.length]), [['Neuer Betreff', ['chefin@werft.example'], 'high', 2]]);
    await o.close();
  });

  await step('Verworfen, zurückgenommen und dann gesendet', async () => {
    for (const how of ['verworfen', 'in der Liste gelöscht']) {
      const o = await office({ keep: name === 'webkit' });
      const page = await o.page();
      await o.connect(page);
      await folder(page, 'Entwürfe').click();
      await row(page, 'Halb fertig').dblclick();
      await editor(page).waitFor();
      await page.fill('#c-subject', 'Halb fertig, von hier');
      await stored(page);
      if (how === 'verworfen') await page.click('[aria-label="Entwurf verwerfen"]');
      else {
        await page.click('#compose .shut');
        await row(page, 'Halb fertig, von hier').click({ position: { x: 200, y: 30 } });
        await page.keyboard.press('Delete');
      }
      await says(page, how === 'verworfen' ? 'Entwurf verworfen' : 'Gelöscht');
      const up = async () => { await page.waitForFunction(() => !window.briefhafen.app.model.all('ops').length); await idle(page); };
      await up();
      await page.click('#toast button');
      await says(page, 'Zurückgenommen');
      await up();
      await row(page, 'Halb fertig, von hier').dblclick();
      await editor(page).waitFor();
      await post(o, page);
      await says(page, 'Gesendet.');
      assert.deepEqual(o.sent().map((m) => [m.subject, m.attachments.map((a) => a.name)]), [['Halb fertig, von hier', ['plan.txt', 'alt.txt']]], how);
      await o.close();
    }
  });

  // Files that are read only after window.go(), and two that cannot be read at all.
  const slowly = () => {
    const { arrayBuffer } = Blob.prototype;
    const { readAsDataURL } = FileReader.prototype;
    window.wait = () => { window.gate = new Promise((ok) => (window.go = ok)); };
    window.wait();
    File.prototype.arrayBuffer = async function () { await window.gate; if (this.name.startsWith('kaputt')) throw new DOMException('weg', 'NotReadableError'); return arrayBuffer.call(this); };
    FileReader.prototype.readAsDataURL = function (f) { window.gate.then(() => readAsDataURL.call(this, f)); };
  };
  const pdfs = (...names) => names.map((n) => ({ name: n, mimeType: 'application/pdf', buffer: paper() }));

  await step('Nach „Senden“ weitergeschrieben', async () => {
    const page = await trial({ before: slowly });
    const trouble = (text) => page.waitForFunction((t) => document.querySelector('.trouble')?.textContent.includes(t), text);
    await letter(page, { to: 'ole@werft.example', subject: 'Mit Plan', text: 'Bitte ansehen.' });
    await page.setInputFiles('#c-files', pdfs('plan.pdf'));
    await press(page);
    await trouble('„plan.pdf“ wird noch gelesen');
    const goOn = async (text) => {
      // The key "End" does not move the caret in every browser on a Mac.
      await editor(page).evaluate((e) => { e.focus(); getSelection().selectAllChildren(e.lastElementChild || e); getSelection().collapseToEnd(); });
      await page.keyboard.type(text);
    };
    await goOn(' Und noch ei');
    await trouble('Du hast weitergeschrieben.');
    await page.evaluate(() => window.go());
    await says(page, 'Du hast weitergeschrieben. Zum Senden noch einmal drücken.');
    assert.equal((await drafts(page, 'waiting')).length, 0, 'mitten im Satz geht nichts hinaus');
    await page.keyboard.type('n Satz.');
    // Pressed again while something else is still being read, all of it is meant. A picture that arrives is no typing.
    await page.evaluate(() => window.wait());
    await page.setInputFiles('#c-files', pdfs('zwei.pdf'));
    await page.setInputFiles('#c-pictures', { name: 'bild.png', mimeType: 'image/png', buffer: png });
    await press(page);
    await trouble('„zwei.pdf“, „bild.png“ werden noch gelesen');
    await goOn(' Gruß');
    await trouble('Du hast weitergeschrieben.');
    await press(page);
    await trouble('noch gelesen');
    // One more file at the last moment goes along as well.
    await page.setInputFiles('#c-files', pdfs('drei.pdf'));
    await page.evaluate(() => window.go());
    await says(page, 'Wird in 10 Sekunden gesendet.');
    const [d] = await drafts(page, 'waiting');
    assert.match(d.html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' '), /Bitte ansehen\. Und noch ein Satz\. Gruß/);
    assert.match(d.html, /<img/);
    assert.deepEqual(d.files, ['plan.pdf', 'zwei.pdf', 'drei.pdf']);
    await page.context().close();
  });

  await step('Eine unlesbare Datei nimmt die anderen nicht mit', async () => {
    const page = await trial({ before: slowly });
    await page.evaluate(() => window.go());
    await letter(page, { to: 'ole@werft.example', subject: 'Vier Dateien', text: 'Bitte.' });
    await page.setInputFiles('#c-files', pdfs('eins.pdf', 'kaputt.pdf', 'kaputt2.pdf', 'zwei.pdf'));
    await says(page, '„kaputt.pdf“, „kaputt2.pdf“ ließen sich nicht lesen.');
    assert.deepEqual(await page.locator('.letter .file b').allTextContents(), ['eins.pdf', 'zwei.pdf']);
    await stored(page);
    assert.deepEqual((await drafts(page))[0].files, ['eins.pdf', 'zwei.pdf']);
    await page.setInputFiles('#c-pictures', [{ name: 'keins.png', mimeType: 'image/png', buffer: Buffer.from('nichts') }, { name: 'gut.png', mimeType: 'image/png', buffer: png }]);
    await says(page, '„keins.png“ geht nicht als Bild im Text.');
    assert.equal(await editor(page).locator('img').count(), 1);
    // Sending still stops, so that nobody misses that one is not there.
    await page.evaluate(() => window.wait());
    await page.setInputFiles('#c-files', pdfs('kaputt.pdf', 'drei.pdf'));
    await press(page);
    await page.evaluate(() => window.go());
    await says(page, '„kaputt.pdf“ ließ sich nicht lesen.');
    await page.waitForTimeout(200);
    assert.equal((await drafts(page, 'waiting')).length, 0);
    assert.deepEqual(await page.locator('.letter .file b').allTextContents(), ['eins.pdf', 'zwei.pdf', 'drei.pdf']);
    await page.context().close();
  });

  await step('Datei und Bild noch in Arbeit', async () => {
    const page = await trial({ before: () => {
      window.gate = new Promise((ok) => (window.go = ok));
      const { arrayBuffer } = Blob.prototype;
      File.prototype.arrayBuffer = async function () { await window.gate; return arrayBuffer.call(this); };
      const { readAsDataURL } = FileReader.prototype;
      FileReader.prototype.readAsDataURL = function (f) { window.gate.then(() => readAsDataURL.call(this, f)); };
    } });
    const wait = () => page.evaluate(() => { window.gate = new Promise((ok) => (window.go = ok)); });
    await letter(page, { to: 'ole@werft.example', subject: 'Mit Plan', text: 'Bitte ansehen.' });
    await page.setInputFiles('#c-files', { name: 'plan.pdf', mimeType: 'application/pdf', buffer: paper() });
    await page.waitForSelector('.letter .file >> text=Wird gelesen');
    await press(page);
    await page.waitForTimeout(300);
    assert.equal((await drafts(page, 'waiting')).length, 0, 'ohne die Datei geht nichts hinaus');
    await page.evaluate(() => window.go());
    await says(page, 'Wird in 10 Sekunden gesendet.');
    assert.deepEqual((await drafts(page, 'waiting'))[0].files, ['plan.pdf']);
    // A picture belongs into the letter it was meant for
    await wait();
    await letter(page, { subject: 'Erster', text: 'Hier das Bild ' });
    await page.setInputFiles('#c-pictures', { name: 'eins.png', mimeType: 'image/png', buffer: png });
    await model(page, (app) => void app.run('new'));
    await page.waitForTimeout(200);
    await page.evaluate(() => window.go());
    await page.waitForFunction(() => document.querySelector('#c-subject')?.value === '');
    await page.fill('#c-subject', 'Zweiter');
    await stored(page);
    const list = await drafts(page);
    assert.match(list.find((d) => d.subject === 'Erster').html, /<img/);
    assert.doesNotMatch(list.find((d) => d.subject === 'Zweiter').html, /<img/);
    await page.context().close();
  });

  await step('Eine Datei, die nie fertig gelesen wird', async () => {
    // Like one in the cloud without a network
    const before = () => {
      const never = new Promise(() => {});
      const { arrayBuffer } = Blob.prototype;
      File.prototype.arrayBuffer = function () { return this.name.startsWith('wolke') ? never : arrayBuffer.call(this); };
      const { readAsDataURL } = FileReader.prototype;
      FileReader.prototype.readAsDataURL = function (f) { if (!f.name.startsWith('wolke')) readAsDataURL.call(this, f); };
    };
    const files = (page, ...names) => page.setInputFiles('#c-files', names.map((n) => ({ name: n, mimeType: 'application/pdf', buffer: paper() })));
    const page = await trial({ before });
    await letter(page, { to: 'ole@werft.example', subject: 'Zwei Dateien', text: 'Bitte ansehen.' });
    await files(page, 'wolke.pdf', 'plan.pdf');
    await press(page);
    // Says at once what it waits for, and taking it out lets the rest go.
    await page.waitForFunction(() => /wolke\.pdf“ wird noch gelesen/.test(document.querySelector('.trouble').textContent), null, { timeout: 2000 });
    assert.equal((await drafts(page, 'waiting')).length, 0);
    await page.click('[aria-label="wolke.pdf entfernen"]');
    await says(page, 'Wird in 10 Sekunden gesendet.');
    assert.deepEqual((await drafts(page, 'waiting')).map((d) => d.files), [['plan.pdf']]);
    // Closing in every way: the text stays, the missing file is named.
    const ways = {
      'Kreuz': () => page.click('#compose .shut'),
      'andere Nachricht': () => row(page, 'Dein Rad ist fertig').click({ position: { x: 200, y: 30 } }),
      'neue Nachricht': () => model(page, (app) => void app.run('new')),
    };
    for (const [subject, leave] of Object.entries(ways)) {
      await letter(page, { subject, text: 'Bleibt da.' });
      await (subject === 'Kreuz' ? files(page, 'wolke.pdf') : page.setInputFiles('#c-pictures', { name: 'wolke.pdf', mimeType: 'image/png', buffer: png }));
      await page.waitForFunction(() => document.querySelector('.saved').textContent === 'Datei wird gelesen');
      await leave();
      await page.waitForFunction((s) => document.querySelector('#c-subject')?.value !== s, subject, { timeout: 5000 });
      await says(page, '„wolke.pdf“ war noch nicht gelesen und fehlt im Entwurf.');
      assert.match((await drafts(page)).find((d) => d.subject === subject).html, /Bleibt da/);
    }
    await page.context().close();
    // Taken over by another tab
    const o = await office({ before });
    const one = await o.page();
    await o.connect(one);
    await letter(one, { subject: 'Geteilt', text: 'Von hier.' });
    await stored(one);
    await files(one, 'wolke.pdf');
    const two = await o.page();
    await folder(two, 'Entwürfe').click();
    await row(two, 'Geteilt').dblclick({ position: { x: 200, y: 30 } });
    await two.click('dialog >> text=Hier weiterschreiben');
    await editor(two).waitFor();
    await one.waitForFunction(() => /anderen Tab geschrieben.*„wolke.pdf“ war noch nicht gelesen/.test(document.querySelector('#toast').textContent));
    assert.equal((await drafts(two)).length, 1, 'es bleibt ein Entwurf');
    await o.close();
  });

  await step('Nachrichten markieren auf jeder Breite', async () => {
    for (const [width, height, more] of [[820, 1180, { hasTouch: true }], [1440, 900, {}]]) {
      const page = await trial({ width, height, ...more });
      const hit = (text) => (more.hasTouch ? row(page, text).tap({ position: { x: 200, y: 30 } }) : row(page, text).click({ position: { x: 200, y: 30 } }));
      const ended = () => page.waitForFunction(() => !document.querySelector('.list-head.marked'));
      const shows = (n) => page.waitForFunction((n) => document.querySelector('.list-head.marked .marking b')?.textContent === n + ' markiert', n);
      await page.click('#list [aria-label=Sortieren]');
      await page.click('.menu >> text=Nachrichten markieren');
      await hit('Dein Rad ist fertig');
      await hit('Dein Paket kommt');
      await shows(2);
      await hit('Dein Paket kommt');
      await hit('Dein Rad ist fertig');
      // Over is it only with the cross.
      await shows(0);
      await page.click('.marking [aria-label="Markierung aufheben"]');
      await ended();
      if (more.hasTouch) {
        await page.context().close();
        continue;
      }
      // Twice in a row does not open it
      await page.click('#list [aria-label=Sortieren]');
      await page.click('.menu >> text=Nachrichten markieren');
      await folder(page, 'Entwürfe').click();
      await heading(page, 'Entwürfe');
      await page.click('#list [aria-label=Sortieren]');
      await page.click('.menu >> text=Nachrichten markieren');
      await page.locator('.row').first().dblclick({ position: { x: 200, y: 30 } });
      await page.waitForTimeout(200);
      assert.equal(await editor(page).count(), 0);
      // Marked with the keyboard key, a plain click goes back to reading as before
      await folder(page, 'Posteingang').click();
      await row(page, 'Dein Rad ist fertig').click({ modifiers: [mod], position: { x: 200, y: 30 } });
      await row(page, 'Dein Paket kommt').click({ modifiers: [mod], position: { x: 200, y: 30 } });
      await shows(2);
      await read(page, 'Dein Rad ist fertig');
      await ended();
      await page.context().close();
    }
  });

  await step('Viele Ordner im Hintergrund', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    const g = o.mail.mira;
    const body = { contentType: 'html', content: '<p>x</p>' };
    const at = (n) => new Date(o.at - n * 6e4).toISOString();
    for (let i = 0; i < 30; i++) g.deliver({ subject: 'Akte ' + i, body, receivedDateTime: at(i) }, g.addFolder('Ordner ' + i));
    const big = g.addFolder('Zentrallager');
    for (let i = 0; i < 1500; i++) g.deliver({ subject: 'Nr ' + i, body, receivedDateTime: at(i), isRead: true }, big);
    // The minute never passes here. What is left out by a run would never come.
    await page.evaluate(() => { const { setTimeout } = window; window.setTimeout = (f, ms, ...a) => (ms === 60000 ? 0 : setTimeout(f, ms, ...a)); });
    o.hold = () => new Promise((ok) => setTimeout(ok, 60));
    await page.evaluate(() => void window.briefhafen.app.sync());
    const left = () => model(page, (app) => app.model.folders(app.online()[0].key).filter((f) => !f.sync?.done).map((f) => f.name));
    await page.waitForFunction(() => window.briefhafen.app.model.folders(window.briefhafen.app.online()[0].key).filter((f) => f.sync?.done && /^Ordner/.test(f.name)).length > 5);
    assert.ok((await left()).length > 15);
    // Reading a new message has to reach the server and stops the loading for it
    await read(page, 'Planken für den Steg');
    await page.waitForFunction(() => !window.briefhafen.app.model.all('ops').length && window.briefhafen.app.model.all('messages').find((m) => m.subject === 'Planken für den Steg').read);
    // A due mail and a folder just clicked do not wait for the big one
    await page.waitForFunction((k) => window.briefhafen.app.model.all('folders').find((f) => f.id === k)?.sync, big, { timeout: 30000 });
    await letter(page, { to: 'ole@werft.example', subject: 'Eilig', text: 'Bitte gleich.' });
    await model(page, async (app) => { await app.model.set('wait', 0); });
    await press(page);
    await says(page, 'Gesendet.');
    await folder(page, 'Zentrallager').waitFor();
    assert.deepEqual([o.sent().length, (await left()).includes('Zentrallager')], [1, true], 'die Mail ging mitten im Laden hinaus');
    await page.waitForFunction(() => window.briefhafen.app.model.folders(window.briefhafen.app.online()[0].key).every((f) => f.sync?.done), null, { timeout: 40000 });
    assert.equal(await model(page, (app, k) => app.model.all('messages').filter((m) => m.folder === k).length, big), 1500);
    await o.close();
  });

  await step('Postfach entfernen neben einem anderen Tab', async () => {
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    // Stored by another tab a moment ago, this one has not heard of it yet.
    await model(page, async (app) => {
      const m = app.model.all('messages')[0];
      await app.model.store.write({ accounts: { put: [{ key: m.account + '2', kind: 'file', name: 'Anderes', address: '' }] }, messages: { put: [{ ...m, key: m.account + '|fremd', id: 'fremd' }] }, bodies: { put: [{ key: m.account + '|fremd', text: 'geheim' }, { key: m.account + '|verwaist', text: 'geheim' }, { key: m.account + '2|bleibt', text: 'anderes Postfach' }] } });
    });
    await page.click('[aria-label=Einstellungen]');
    await page.click('dialog >> text=Entfernen');
    await page.locator('dialog >> text=Entfernen').last().click();
    await page.waitForFunction(() => !window.briefhafen.app.online().length);
    assert.deepEqual(await model(page, async (app) => [(await app.model.store.all('messages')).length, (await app.model.store.all('bodies')).map((b) => b.text)]), [0, ['anderes Postfach']]);
    assert.ok(await page.evaluate(() => !!document.activeElement.closest('dialog')), 'der Fokus bleibt im Fenster');
    await o.close();
    // While another tab reads a large folder: it hands over after the page it is at.
    const p = await office();
    const one = await p.page();
    await p.connect(one);
    const two = await p.page();
    await p.connect(two);
    for (const x of [one, two]) await x.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    const g = p.mail.mira;
    const big = g.addFolder('Lager');
    for (let i = 0; i < 3000; i++) g.deliver({ subject: 'Lager ' + i, body: { contentType: 'html', content: '<p>x</p>' }, receivedDateTime: new Date(p.at - (i + 100) * 6e4).toISOString(), isRead: true }, big);
    let asked = 0;
    p.hold = () => (asked++, new Promise((ok) => setTimeout(ok, 80)));
    await one.evaluate(() => void window.briefhafen.app.sync());
    await one.waitForFunction((k) => window.briefhafen.app.model.all('folders').find((f) => f.id === k)?.sync, big, { timeout: 30000 });
    await two.click('[aria-label=Einstellungen]');
    await two.click('dialog >> text=Entfernen');
    const before = asked;
    await two.locator('dialog >> text=Entfernen').last().click();
    await two.waitForFunction(() => !window.briefhafen.app.online().length);
    assert.ok(asked - before < 10, `noch ${asked - before} von 60 Seiten`);
    assert.deepEqual(await model(two, (app) => app.model.store.all('messages')), []);
    await one.waitForFunction(() => !window.briefhafen.app.online().length);
    assert.ok(await one.evaluate(() => !Object.keys(sessionStorage).some((k) => k.startsWith('briefhafen.tokens.'))));
    await p.close();
  });

  await step('Von einem entfernten Postfach bleibt nichts', async () => {
    const drop = async (page) => {
      await page.click('[aria-label=Einstellungen]');
      await page.click('dialog >> text=Entfernen');
      await page.locator('dialog >> text=Entfernen').last().click();
      await page.waitForFunction(() => !window.briefhafen.app.online().length);
      await page.keyboard.press('Escape');
    };
    const left = (page) => model(page, async (app) => (await Promise.all(['folders', 'messages', 'bodies', 'drafts', 'ops'].map((t) => app.model.store.all(t)))).flat().map((x) => x.subject || x.key));
    // The way back is still on the screen.
    const o = await office();
    const page = await o.page();
    await o.connect(page);
    await letter(page, { to: 'ole@werft.example', subject: 'Streng geheim', text: 'Geheim.' });
    await stored(page);
    await page.click('[aria-label="Entwurf verwerfen"]');
    await says(page, 'Entwurf verworfen');
    await drop(page);
    await page.click('#toast button');
    await says(page, 'ließ sich nicht zurücknehmen');
    assert.deepEqual(await left(page), []);
    await o.close();
    // Another tab has not heard of it yet: it goes on writing there, and the text of a mail is on its way.
    const p = await office();
    const one = await p.page();
    await p.connect(one);
    const two = await p.page();
    await p.connect(two);
    await idle(one);
    await idle(two);
    await letter(two, { to: 'ole@werft.example', subject: 'Streng geheim', text: 'Geheim.' });
    await stored(two);
    let free = null;
    p.hold = async (what) => { if (/attachments\?/.test(what)) await new Promise((ok) => (free = ok)); };
    await two.evaluate(() => {
      const { app } = window.briefhafen;
      window.text = app.body(app.model.all('messages').find((m) => m.subject === 'Schlüssel gefunden')).catch(() => {});
      const { setTimeout } = window;
      window.setTimeout = (f, ms, ...a) => (ms === 300 ? 0 : setTimeout(f, ms, ...a));
    });
    while (!free) await two.waitForTimeout(20);
    await drop(one);
    free();
    await two.evaluate(() => window.text);
    await two.keyboard.type(' Noch mehr.');
    await two.waitForFunction(() => !document.querySelector('#compose .editor'));
    assert.deepEqual(await left(one), []);
    await p.close();
  });

  await step('Zwei Tabs: wer klickt, wartet nicht auf den anderen', async () => {
    const o = await office();
    const one = await o.page();
    await o.connect(one);
    const two = await o.page();
    await o.connect(two);
    await idle(one);
    await idle(two);
    const g = o.mail.mira;
    const fill = (title, n) => { const id = g.addFolder(title); for (let i = 0; i < n; i++) g.deliver({ subject: title + ' ' + i, body: { contentType: 'html', content: '<p>x</p>' }, receivedDateTime: new Date(o.at - (i + 100) * 6e4).toISOString(), isRead: true }, id); return id; };
    const big = fill('Lager', 3000);
    fill('Zuletzt', 3);
    for (const p of [one, two]) await p.evaluate(() => { const { setTimeout } = window; window.setTimeout = (f, ms, ...a) => (ms === 60000 ? 0 : setTimeout(f, ms, ...a)); });
    o.hold = () => new Promise((ok) => setTimeout(ok, 80));
    await one.evaluate(() => void window.briefhafen.app.sync());
    await one.waitForFunction((k) => window.briefhafen.app.model.all('folders').find((f) => f.id === k)?.sync, big, { timeout: 30000 });
    await folder(two, 'Zuletzt').click();
    await row(two, 'Zuletzt 0').waitFor({ timeout: 20000 });
    const done = () => model(one, (app, k) => !!app.model.all('folders').find((f) => f.id === k).sync?.done, big);
    assert.equal(await done(), false, 'der große Ordner lädt noch');
    await one.waitForFunction((k) => window.briefhafen.app.model.all('folders').find((f) => f.id === k).sync?.done, big, { timeout: 60000 });
    assert.equal(await model(one, (app, k) => app.model.all('messages').filter((m) => m.folder === k).length, big), 3000);
    await o.close();
  });

  await step('Versteckter Text in Links', async () => {
    const page = await trial();
    const hidden = (style, text) => `<span style="${style}">${text}</span>`;
    const bad = {
      leer: 'https://bank' + hidden('display:none', ' ') + '.example/konto',
      klammer: 'https://bank' + hidden('display:none', ')') + '.example/konto',
      winzig: 'https://bank' + hidden('font-size:0', ' x ') + '.example/konto',
      unsichtbar: 'bank' + hidden('visibility:hidden;position:absolute', 'x ') + '.example',
      durchsichtig: 'bank' + hidden('color:transparent;font-size:5px', ' x ') + '.example',
      deckkraft: 'bank' + hidden('opacity:0;font-size:5px', ' x ') + '.example',
      dahinter: 'https://bank.example' + hidden('display:none', '.boese.example'),
      davor: hidden('display:none', 'https://boese.example/?') + 'https://bank.example/konto',
      weiss: hidden('color:#fff;font-size:5px', 'https://boese.example/?') + 'https://bank.example/konto',
      abgeschnitten: hidden('display:inline-block;width:0;height:0;overflow:hidden', 'https://boese.example/?') + 'https://bank.example/konto',
    };
    const good = {
      ehrlich: '<a href="https://bank.example/konto">' + hidden('display:none', 'Vorschau') + 'https://bank.example/konto</a>',
      wort: '<a href="https://boese.example/">' + hidden('display:none', 'Vorschau ') + 'Hier klicken</a>',
      geteilt: '<a href="https://bank.example/konto"><b>https://bank</b><i>.example</i><u>/konto</u></a>',
    };
    for (const [k, text] of Object.entries(bad)) await deliver(page, htmlMail('Fall ' + k + '.', `<p><a href="https://boese.example/x">${text}</a></p>`));
    for (const [k, text] of Object.entries(good)) await deliver(page, htmlMail('Fall ' + k + '.', `<p>${text}</p>`));
    const warned = () => page.locator('.mail.open .warning li').allTextContents();
    for (const k of Object.keys(bad)) {
      await read(page, 'Fall ' + k + '.');
      await page.waitForFunction(() => /„(https:\/\/)?bank\.example.*führt aber zu boese\.example/.test(document.querySelector('.mail.open .warning li')?.textContent), null, { timeout: 3000 }).catch(() => assert.fail(k + ' warnt nicht'));
      assert.equal((await warned()).length, 1, k);
    }
    for (const k of Object.keys(good)) {
      await read(page, 'Fall ' + k + '.');
      await page.waitForTimeout(400);
      assert.deepEqual(await warned(), [], k);
    }
    // Text that only the style sheet writes shows nowhere.
    await deliver(page, htmlMail('Fall Stil.', '<style>a::before,.z b::after{content:"https://bank.example/konto"!important;color:red}p::before{content:"Preis: "}</style><p><a class="z" href="https://boese.example/x"><b>weiter</b></a></p>'));
    await read(page, 'Fall Stil.');
    assert.deepEqual(await frame(page).locator('a').evaluate((a) => [getComputedStyle(a, '::before').content, getComputedStyle(a.firstChild, '::after').content, getComputedStyle(a.parentNode, '::before').content]), ['none', 'none', '"Preis: "']);
    await page.context().close();
  });

  await step('Getäuscht wird nicht', async () => {
    const page = await trial();
    await deliver(page, htmlMail('Konto prüfen', '<p>Text</p><a href="https://boese.example/"><b title="https://bank.example/">www.bank.example (sicher)</b></a><img src="cid:logo%zz">', {
      from: recipient('kasse@boese.example', 'service@bank.example'),
      attachments: [{ name: 'Vertrag.pdf', contentType: 'application/pdf', isInline: true, contentBytes: btoa('%PDF') }, { name: 'Rechnung\u202efdp.exe', isInline: true, contentId: 'x', contentBytes: 'QQ==' }],
    }));
    await read(page, 'Konto prüfen');
    assert.match((await page.locator('.warning li').allTextContents()).join(), /service@bank.example, geschickt.*kasse@boese.example.*www.bank.example \(sicher\).*führt aber zu boese.example/s);
    assert.equal(await frame(page).locator('[title]').count(), 1);
    assert.deepEqual(await page.locator('.mail.open .files b').allTextContents(), ['Vertrag.pdf', 'Rechnungfdp.exe'], 'was der Text nicht zeigt, steht bei den Anhängen');
    assert.match(await row(page, 'Konto prüfen').locator('.who').textContent(), /kasse@boese.example/);
    await page.click('#reader [data-command=forward]');
    assert.deepEqual(await page.locator('.letter .file b').allTextContents(), ['Vertrag.pdf', 'Rechnungfdp.exe']);
    await page.click('[aria-label="Rechnungfdp.exe entfernen"]');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Vertrag.pdf entfernen');
    await page.click('[aria-label="Vertrag.pdf entfernen"]');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Dateien anhängen');
    await page.fill('#c-to', 'ole@werft.example');
    await press(page);
    await model(page, async (app) => {
      await app.model.commit({ drafts: { put: app.model.all('drafts').map((d) => ({ ...d, sendAt: 0 })) } });
      await app.sync();
    });
    assert.deepEqual(await model(page, (app) => app.graph.outbound.at(-1).attachments.map((a) => a.name)), []);
    // An answer shows where it really goes
    await folder(page, 'Posteingang').click();
    await read(page, 'Konto prüfen');
    await page.click('#reader [data-command=reply]');
    assert.equal((await page.locator('[data-line=to] .chip').textContent()).trim(), 'kasse@boese.example');
    await page.click('[aria-label="Entwurf verwerfen"]');
    // The same with an @ that is none, and with signs nobody sees
    await deliver(page, htmlMail('Noch einmal prüfen', `<a href="https://boese.example/">${'\u200d'.repeat(200)}www.bank\u200d.example</a>`, { from: recipient('kasse@boese.example', 'service\uff20bank.example') }));
    await read(page, 'Noch einmal prüfen');
    assert.match((await page.locator('.warning li').allTextContents()).join(), /service@bank.example, geschickt.*kasse@boese.example.*„www.bank.example“, führt aber zu boese.example/s);
    assert.match(await row(page, 'Noch einmal prüfen').locator('.who').textContent(), /kasse@boese.example/);
    await page.click('#reader [data-command=reply]');
    assert.equal((await page.locator('[data-line=to] .chip').textContent()).trim(), 'kasse@boese.example');
    await page.click('[aria-label="Entwurf verwerfen"]');
    // With spaces too narrow to see, many spaces and a dot from another script
    const names = ['service\uff20bank\u200a.example', 'service\u200a\uff20bank.example', '\u200d' + ' '.repeat(600) + 'service\uff20bank.example', 'service\uff20bank\ua4f8example'];
    for (const [i, n] of names.entries()) await deliver(page, htmlMail('Fall ' + i + '.', '<p>Text</p>', { from: recipient('kasse@boese.example', n) }));
    for (const i of names.keys()) {
      await read(page, 'Fall ' + i + '.');
      assert.match((await page.locator('.mail.open .warning li').allTextContents()).join(), /service@bank\.example, geschickt.*kasse@boese\.example/, 'Name ' + i);
      assert.match(await row(page, 'Fall ' + i + '.').locator('.who').textContent(), /kasse@boese\.example/);
      assert.equal(await page.locator('.mail.open .people b').first().textContent(), 'kasse@boese.example');
      await page.click('#reader [data-command=reply]');
      assert.equal((await page.locator('[data-line=to] .chip').textContent()).trim(), 'kasse@boese.example');
      await page.click('[aria-label="Entwurf verwerfen"]');
    }
    await page.context().close();
  });

  await step('Anhänge sichern, als Datei geöffnet', async () => {
    // Opened as a file, everything asks that some browser runs as a page. With an address of its own only programs do.
    const odd = ['Plan.pdf', 'Bericht.docx', 'Seite.html', 'Post.eml', 'Notiz.unbekannt'];
    for (const [url, asks] of [[TESTED, odd.slice(1)], [HOME, []]]) {
      const p = await trial({ url });
      await deliver(p, htmlMail('Fünf Dateien', '<p>Anbei.</p>', { attachments: odd.map((n) => ({ name: n, contentType: 'x/y', contentBytes: 'QQ==' })) }));
      await read(p, 'Fünf Dateien');
      const asked = [];
      for (const n of odd) {
        const down = p.waitForEvent('download');
        await p.click(`.mail.open .file >> text=${n}`);
        const first = await Promise.race([down.then(() => ''), p.waitForSelector('dialog').then((d) => d.textContent())]);
        if (first) {
          assert.match(first, /womöglich als Seite/);
          asked.push(n);
          await p.click('dialog >> text=Trotzdem sichern');
        }
        assert.equal((await down).suggestedFilename(), n);
      }
      assert.deepEqual(asked, asks, url);
      await p.context().close();
    }
  });

  await step('Schnell beantwortet heißt gelesen', async () => {
    const page = await trial();
    await deliver(page, htmlMail('Kurze Frage', '<p>Ja oder nein?</p>'));
    await read(page, 'Kurze Frage');
    await page.click('#reader [data-command=reply]');
    await editor(page).waitFor();
    assert.equal((await server(page, 'Kurze Frage')).read, true);
    await page.context().close();
  });

  await step('Langsam gemachte Mail', async () => {
    const page = await trial();
    for (const [subject, html] of [['Leerraum', `<p style="background:url(${' '.repeat(200000)}x)">Text</p><style>p{background:url(${' '.repeat(200000)}x)}</style>`], ['Langer Link', `<a href="https://a.example/">${'a.'.repeat(100000)}</a>`]]) {
      await deliver(page, htmlMail(subject, html));
      const from = Date.now();
      await read(page, subject);
      assert.ok(Date.now() - from < 5000, subject + ' brauchte ' + (Date.now() - from) + ' ms');
    }
    await page.context().close();
  });

  await step('Kaputtes Bild und Listenknopf', async () => {
    const page = await trial();
    await letter(page, { to: 'ole@werft.example', subject: 'Einkauf', text: '' });
    await page.evaluate(() => {
      const t = new DataTransfer();
      t.setData('text/html', '<b>Fett</b><img src="data:image/png;base64,iVBORw0KG=o">');
      const e = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'clipboardData', { value: t });
      document.querySelector('.editor').dispatchEvent(e);
    });
    assert.equal(await editor(page).innerHTML().then((h) => [/Fett/.test(h), /<img/.test(h)].join()), 'true,false');
    await page.keyboard.press(mod + '+a');
    await page.keyboard.press('Backspace');
    for (const id of ['insertUnorderedList', 'insertOrderedList']) {
      await page.keyboard.type('Brot');
      await page.click(`[data-tool=${id}]`);
      await page.keyboard.type(' und Milch');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
    }
    assert.deepEqual((await editor(page).locator('li').allTextContents()).map((t) => t.replace(/\u00a0/g, ' ')), ['Brot und Milch', 'Brot und Milch']);
    await page.context().close();
  });

  await step('Als Datei geöffnet', async () => {
    const page = await trial({ before: () => { localStorage.setItem('briefhafen.notiz.x', '{kaputt'); localStorage.setItem('briefhafen.notiz.y', 'null'); } });
    await deliver(page, htmlMail('Die neue Seite', '<p>Anbei.</p>', { attachments: [{ name: 'seite.html', contentType: 'text/html', contentBytes: 'QQ==' }] }));
    await read(page, 'Die neue Seite');
    await page.click('.file >> text=seite.html');
    await page.waitForSelector('dialog >> text=alles lesen und löschen, was Briefhafen hier gespeichert hat');
    await page.click('dialog >> text=Abbrechen');
    await page.click('#notices >> text=Verlassen');
    await page.waitForSelector('#start:not([hidden])');
    await page.setInputFiles('#files', [{ name: 'eins.eml', mimeType: 'message/rfc822', buffer: Buffer.from(eml('e1', 'Eine einzelne Mail')) }]);
    await row(page, 'Eine einzelne Mail').waitFor();
    await page.click('[aria-label=Einstellungen]');
    await page.waitForSelector('dialog >> text=gerade als Datei geöffnet');
    await accessible(page, 'Einstellungen als Datei');
    await page.context().close();
  });

  await step('Kopf im Ausdruck', async () => {
    const page = await trial();
    await deliver(page, htmlMail('Gedruckt', '<style>body>div:first-of-type,div{display:none!important;visibility:hidden!important;opacity:0!important;height:0!important}</style><p>Von: jemand anderem</p>'));
    await read(page, 'Gedruckt');
    await model(page, (app) => app.run('print'));
    // From out here again, for Firefox.
    const there = () => page.evaluate(() => !!document.querySelector('.print-frame')?.contentDocument?.body?.textContent.includes('jemand anderem'));
    for (let i = 0; i < 100 && !(await there()); i++) await new Promise((r) => setTimeout(r, 100));
    const seen = await page.evaluate(() => {
      const host = document.querySelector('.print-frame').contentDocument.body.firstElementChild;
      const inside = (host.shadowRoot || host).querySelector('h1');
      const s = host.ownerDocument.defaultView.getComputedStyle(host);
      return [host.getBoundingClientRect().height > 60, inside.checkVisibility({ opacityProperty: true, visibilityProperty: true }), s.opacity, inside.parentNode.textContent.includes('ole@werft.example')];
    });
    assert.deepEqual(seen, [true, true, '1', true]);
    await page.context().close();
  });

  await step('Gefährlicher Anhang lesbar', async () => {
    for (const colorScheme of ['light', 'dark']) {
      const page = await trial({ colorScheme });
      await folder(page, 'Junk').click();
      await read(page, 'Letzte Mahnung');
      await accessible(page, 'Letzte Mahnung ' + colorScheme);
      await page.context().close();
    }
  });

  await step('Ordner an der Seite', async () => {
    const page = await trial({ width: 800 });
    const at = () => page.evaluate(() => (document.activeElement.querySelector('.name') || document.activeElement).textContent || document.activeElement.getAttribute('aria-label'));
    await page.click('.open-side');
    await page.waitForFunction(() => document.activeElement.matches('.folder[aria-current]'));
    assert.deepEqual(await page.evaluate(() => ['list', 'reader', 'compose'].map((id) => document.getElementById(id).inert)), [true, true, true]);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.matches('.open-side'));
    assert.equal(await page.evaluate(() => document.querySelector('#list').inert), false);
    await page.click('.open-side');
    await folder(page, 'Archiv').click();
    await heading(page, 'Archiv');
    await page.waitForFunction(() => document.activeElement.matches('.rows'));
    // Turned while it is open: nothing stays locked
    await page.click('.open-side');
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => document.body.dataset.pane === 'list' && !document.querySelector('#list').inert);
    assert.ok(await at());
    await page.context().close();
  });

  await step('Platz zum Lesen', async () => {
    const page = await trial();
    const long = 'sehr.lange.adresse.die.kaum.in.eine.zeile.passt@buchhaltung.werkstatt-am-alten-hafen.example';
    await deliver(page, htmlMail('Langer Absender', '<p>Guten Tag</p>', { from: recipient(long, 'Buchhaltung der Werkstatt am alten Hafen, Abteilung Rechnungen und Mahnungen') }));
    await read(page, 'Langer Absender');
    await model(page, (app) => app.model.set('widths', { folders: 340, list: 620 }));
    for (const width of [1440, 1024, 1000, 768, 720, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      if (width === 390) await row(page, 'Langer Absender').click();
      await page.waitForTimeout(250);
      const seen = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('#reader .bar button')].filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect());
        const a = document.querySelector('.mail.open .address');
        return { over: boxes.some((b, i) => i && b.left < boxes[i - 1].right - 1), out: boxes.at(-1).right > innerWidth + 1, room: document.querySelector('#reader').clientWidth, address: a?.textContent, cut: !a || a.scrollWidth > a.clientWidth + 1 || a.clientWidth < 100 };
      });
      assert.deepEqual([seen.over, seen.out, seen.address, seen.cut], [false, false, long, false], width + ': ' + JSON.stringify(seen));
      assert.ok(seen.room >= Math.min(width, 440), 'Lesebereich bei ' + width + ': ' + seen.room);
      await shot(page, 'absender-' + width);
    }
    await page.context().close();
  });

  await step('Suchwörter mit der Tastatur', async () => {
    const page = await trial();
    await page.keyboard.press('/');
    await page.waitForSelector('.words >> text=von:');
    // Safari only stops at buttons with the option key, unless its settings say otherwise.
    await page.keyboard.press(name === 'webkit' ? 'Alt+Tab' : 'Tab');
    await page.waitForFunction(() => document.activeElement.textContent === 'von:');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.matches('.search input') && document.activeElement.value === 'von:');
    await page.fill('.search input', '');
    await page.locator('.rows').focus();
    await page.waitForFunction(() => !document.querySelector('.words').checkVisibility());
    // Only conditions and no word: what was searched is said here too, also what is still missing
    await page.fill('.search input', 'ist:ungelesen');
    await page.waitForSelector('.list-end >> text=Bisher durchsucht: die letzten 90 Tage');
    await model(page, (app) => app.model.commit({ folders: { put: [{ ...app.model.all('folders').find((f) => !f.role), sync: null }] } }));
    await page.waitForSelector('.list-end >> text=Ein Ordner fehlt noch.');
    await page.context().close();
  });

  await step('Fokus geht nicht verloren', async () => {
    const page = await trial();
    const inList = () => page.waitForFunction(() => document.activeElement.matches('.rows'));
    await inList();
    await read(page, 'Der Kran dreht sich');
    await page.click('text=Bilder laden');
    await page.waitForFunction(() => document.activeElement.matches('#reader .sheet'));
    await page.keyboard.press('Escape');
    await inList();
    await page.click('#reader [data-command=archive]');
    await page.click('#toast >> text=Rückgängig');
    await says(page, 'Zurückgenommen');
    await inList();
    await page.click('#notices >> text=Verlassen');
    await page.waitForSelector('#start:not([hidden])');
    await page.setInputFiles('#files', [{ name: 'eins.eml', mimeType: 'message/rfc822', buffer: Buffer.from(eml('e1', 'Eine einzelne Mail')) }]);
    await row(page, 'Eine einzelne Mail').waitFor();
    await inList();
    await page.waitForFunction(() => document.querySelector('.info').textContent === 'Eine Nachricht');
    await model(page, (app) => app.actions.patch(app.model.all('messages'), { read: false }));
    await page.waitForFunction(() => document.querySelector('.info').textContent === 'Eine Nachricht, 1 ungelesen');
    await page.context().close();
  });

  await step('Neu gezeichnet mitten im Handgriff', async () => {
    const page = await trial();
    // A list that changes between pressing and releasing swallowed the click
    const flag = (flag) => model(page, (app, flag) => app.actions.patch(app.model.all('messages').filter((m) => m.subject === 'Dein Rad ist fertig'), { flag }), flag);
    const drawn = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok)))));
    const over = async (what) => {
      await what.scrollIntoViewIfNeeded();
      const b = await what.boundingBox();
      await page.mouse.move(b.x + Math.min(200, b.width / 2), b.y + b.height / 2);
      await page.mouse.down();
    };
    await over(row(page, 'Dein Rad ist fertig'));
    await flag('flagged');
    await drawn();
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.subject-line h2')?.textContent.includes('Dein Rad ist fertig'));
    await row(page, 'Dein Rad ist fertig').locator('.flagged').waitFor();
    await over(folder(page, 'Rechnungen'));
    await model(page, (app) => app.actions.patch(app.model.all('messages').filter((m) => m.subject === 'Dein Rad ist fertig'), { read: false }));
    await drawn();
    await page.mouse.up();
    await heading(page, 'Rechnungen');
    // Whoever holds it down for long still sees what is new.
    await folder(page, 'Posteingang').click();
    await over(row(page, 'Dein Rad ist fertig'));
    await flag('');
    await page.waitForFunction(() => ![...document.querySelectorAll('.row')].find((r) => r.textContent.includes('Dein Rad ist fertig')).querySelector('.flagged'));
    await page.mouse.up();
    // A window that closes gives the focus back once. Where the person goes after that is left alone.
    await page.focus('.rows');
    await page.keyboard.press('?');
    await page.waitForSelector('dialog');
    await page.evaluate(() => (document.querySelector('dialog').close(), document.querySelector('#split-list').focus()));
    await page.waitForFunction(() => !document.querySelector('dialog'));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'split-list');
    await page.context().close();
  });

  await step('Zählen, sortieren, markieren', async () => {
    const page = await trial();
    const rows = page.locator('.row');
    for (const i of [0, 1, 2]) await rows.nth(i).locator('.pick').click();
    await model(page, async (app) => {
      const t = app.target();
      await app.actions.patch(t.messages, { flag: '' });
      await app.actions.patch(t.heads.slice(0, 2), { flag: 'flagged' });
    });
    await page.click('.marks-bar [data-command=flag]');
    await says(page, 'Kennzeichen von 2 Nachrichten entfernt');
    await page.keyboard.press('Escape');
    await folder(page, 'Gesendet').click();
    await heading(page, 'Gesendet');
    await page.click('[aria-label=Sortieren]');
    assert.deepEqual(await page.locator('.menu button').evaluateAll((l) => l.map((b) => [b.getAttribute('role'), b.getAttribute('aria-checked'), b.querySelector('span').textContent].join())), ['menuitemradio,true,Nach Datum', 'menuitemradio,false,Nach Empfänger', 'menuitemradio,false,Nach Betreff', 'menuitemcheckbox,false,Reihenfolge umkehren', 'menuitemcheckbox,true,Gespräche zusammenfassen', 'menuitem,,Nachrichten markieren']);
    await accessible(page, 'Sortiermenü', { region: { enabled: false } });
    await page.click('.menu >> text=Nach Empfänger');
    await page.waitForTimeout(100);
    const names = (await page.locator('.row .who b').allTextContents()).map((n) => n.split(',')[0]);
    assert.ok(names.length > 3);
    assert.deepEqual(names, [...names].sort(new Intl.Collator('de', { sensitivity: 'base', numeric: true }).compare));
    await page.context().close();
    // On a phone, where nothing hovers
    const phone = await trial({ width: 390, height: 844, ...(name === 'firefox' ? {} : { hasTouch: true, isMobile: true }) });
    await phone.click('[aria-label=Sortieren]');
    await phone.click('.menu >> text=Nachrichten markieren');
    await phone.waitForSelector('.marking >> text=0 markiert');
    await phone.locator('.row').nth(1).click();
    await phone.locator('.row').nth(2).click();
    await phone.waitForSelector('.marking >> text=2 markiert');
    await accessible(phone, 'Markieren am Telefon');
    await fits(phone, 'Markieren am Telefon');
    await shot(phone, 'markieren-390');
    await phone.context().close();
  });

  await step('Gesichert am Telefon', async () => {
    const o = await office({ width: 390, height: 844 });
    const page = await o.page();
    await o.connect(page);
    await page.click('.write-here');
    await page.fill('#c-subject', 'Kurz');
    await stored(page);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      const seen = await page.locator('.saved').evaluate((e) => [e.textContent, e.scrollWidth <= e.clientWidth, e.scrollWidth, e.clientWidth, ...[...e.parentNode.children].map((x) => x.offsetWidth)]);
      assert.deepEqual(seen.slice(0, 2), ['Lokal gesichert 10:40', true], width + ': ' + seen);
    }
    await o.close();
  });

  await step('Umstieg von 0.2 mit offenem Tab und Entwurf mit Anhang', async () => {
    const oldFile = join(dir, 'alt-02.html');
    try {
      writeFileSync(oldFile, execFileSync('git', ['show', '593deb2:index.html'], { cwd: root, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      console.log(name + ': Umstieg von 0.2 übersprungen, die alte Fassung fehlt im Git-Verlauf.');
      return false;
    }
    const o = await office({ keep: name === 'webkit' });
    const snapshot = (page) => page.evaluate(async () => {
      const read = (r) => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
      const db = await read(indexedDB.open('briefhafen'));
      const drafts = await read(db.transaction('drafts').objectStore('drafts').getAll());
      const settings = await read(db.transaction('settings').objectStore('settings').getAll());
      db.close();
      return [db.version, drafts.map((d) => [d.subject, ...d.files.map((f) => new TextDecoder().decode(f.blob.bytes))]), settings.find((s) => s.key.startsWith('signature.'))?.value];
    });
    try {
      served = oldFile;
      const old = await o.page();
      await o.connect(old);
      await old.click('[aria-label=Einstellungen]');
      await old.locator('dialog textarea').first().fill('Aus 0.2');
      await old.click('dialog >> text=Fertig');
      await letter(old, { subject: 'Alt', text: 'Wichtig.' });
      await old.setInputFiles('#c-files', { name: 'anker.txt', mimeType: 'text/plain', buffer: Buffer.from('Zwölf') });
      await old.waitForSelector('#compose .file');
      await stored(old);
      const before = await snapshot(old);
      assert.deepEqual(before, [2, [['Alt', 'Zwölf']], 'Aus 0.2']);
      served = new URL('index.html', root);
      const page = await o.page();
      await row(page, 'Planken für den Steg').waitFor();
      for (const p of [old, page]) {
        assert.equal(await p.evaluate(() => typeof window.briefhafen), 'undefined');
        assert.deepEqual(await snapshot(p), before);
      }
      await old.fill('#c-subject', 'Geändert in 0.2');
      await old.click('#compose .shut');
      await folder(page, 'Entwürfe').click();
      await row(page, 'Geändert in 0.2').dblclick();
      await editor(page).waitFor();
      assert.match(await editor(page).innerText(), /Wichtig/);
      await page.fill('#c-subject', 'Geändert in der aktuellen Fassung');
      await page.click('#compose .shut');
      await folder(old, 'Entwürfe').click();
      await row(old, 'Geändert in der aktuellen Fassung').waitFor();
      assert.deepEqual(await snapshot(old), [2, [['Geändert in der aktuellen Fassung', 'Zwölf']], 'Aus 0.2']);
      assert.equal(o.sent().length, 0);
    } finally {
      served = new URL(TESTED);
      await o.close();
    }
  });

  await step('Umstieg von 0.3 mit Anmeldung und anschließendem Kennwortschutz', async () => {
    const old = join(dir, 'alt-03.html');
    try {
      writeFileSync(old, execFileSync('git', ['show', '55d8691:index.html'], { cwd: root, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      console.log(name + ': Umstieg von 0.3 übersprungen, die alte Fassung fehlt im Git-Verlauf.');
      return false;
    }
    const o = await office({ keep: name === 'webkit' });
    try {
      served = old;
      const p = await o.page();
      await o.connect(p);
      await letter(p, { subject: 'Alte Schleuse', text: 'Vom dritten Steg.' });
      await p.setInputFiles('#c-files', { name: 'anker.txt', mimeType: 'text/plain', buffer: Buffer.from('Alte Werft') });
      await p.waitForSelector('#compose .file');
      await stored(p);
      served = new URL('index.html', root);
      await p.reload();
      await o.synced(p);
      assert.equal(await p.evaluate(() => typeof window.briefhafen), 'undefined');
      await p.click('#protect-offer >> text=Einrichten');
      const dialog = p.locator('dialog[open]');
      await dialog.locator('input[type=password]').first().fill('Frische Brise 33');
      await dialog.locator('input[type=password]').last().fill('Frische Brise 33');
      await dialog.locator('input[type=checkbox]').check();
      await dialog.getByText('Ersatzschlüssel erstellen', { exact: true }).click();
      const spare = await dialog.locator('code').textContent();
      await dialog.locator('input[type=checkbox]').check();
      await dialog.getByText('Schutz einschalten', { exact: true }).click();
      await dialog.locator('input[type=password]').fill(spare);
      await dialog.getByText('Entsperren', { exact: true }).click();
      await o.synced(p);
      await p.waitForSelector('#compose .file');
      assert.equal(await p.locator('#c-subject').inputValue(), 'Alte Schleuse');
      assert.match(await editor(p).innerText(), /Vom dritten Steg/);
      assert.ok(await p.locator('#compose .file').first().innerText().then(s => s.includes('anker.txt')));
      assert.equal(o.sent().length, 0);
    } finally {
      served = new URL(TESTED);
      await o.close();
    }
  });

  await step('Umstieg von 0.1', async () => {
    // The page as it was delivered, out of the history of this project.
    const OLD = join(dir, 'alt.html');
    try {
      writeFileSync(OLD, execFileSync('git', ['show', '0161379:index.html'], { cwd: root, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      console.log(`${name}: Umstieg von 0.1 übersprungen, die alte Fassung liegt nur im Git-Verlauf.`);
      return false;
    }
    const raw = (page) => page.evaluate(async () => {
      const wait = (r) => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
      const db = await wait(indexedDB.open('briefhafen'));
      const all = {};
      for (const t of ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops', 'settings']) all[t] = JSON.stringify(await wait(db.transaction(t).objectStore(t).getAll()));
      const at = [db.version, [...db.objectStoreNames].sort()];
      db.close();
      return { all, at };
    });
    const o = await office({ keep: name === 'webkit' });
    served = OLD;
    try {
      const old = await o.page();
      await o.connect(old);
      assert.equal(await old.evaluate(() => typeof window.briefhafen), 'undefined', 'das ist wirklich die ausgelieferte alte Fassung');
      await read(old, 'Planken für den Steg');
      await old.click('[aria-label=Einstellungen]');
      await old.locator('dialog textarea').first().fill('Gruß aus 0.1');
      await old.click('dialog >> text=Fertig');
      await letter(old, { to: 'ole@werft.example', subject: 'Aus der alten Fassung', text: 'Noch nicht fertig.' });
      await old.locator('#compose input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('Zwölf Planken') });
      await old.locator('#compose', { hasText: 'plan.txt' }).waitFor();
      await stored(old);
      // Without net the change stays here and has to come along.
      o.hold = () => Promise.reject(Error('ohne Netz'));
      await old.click('#compose .shut');
      await row(old, 'Schlüssel gefunden').click({ position: { x: 200, y: 30 } });
      await old.keyboard.press('e');
      await gone(old, 'Schlüssel gefunden');
      await old.waitForTimeout(600);
      const before = await raw(old);
      assert.equal(before.at[0], 1);
      for (const t of ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops']) assert.ok(JSON.parse(before.all[t]).length, t + ' ist gefüllt');

      // The old tab is in the middle of writing. The new page waits for that and then goes on by itself.
      await old.evaluate(async () => {
        const db = await new Promise((ok) => (indexedDB.open('briefhafen', 1).onsuccess = (e) => ok(e.target.result)));
        db.onversionchange = () => db.close();
        const s = db.transaction('settings', 'readwrite').objectStore('settings');
        const end = performance.now() + 1500;
        const more = () => (s.get('x').onsuccess = () => performance.now() < end && more());
        more();
      });
      served = new URL(TESTED);
      const page = await o.page();
      await row(page, 'Planken für den Steg').waitFor();
      assert.equal(await page.locator('[data-notice=storage]').count(), 0);
      const after = await raw(page);
      assert.deepEqual(after.at, [2, [...TABLES].sort()]);
      assert.deepEqual(after.all, before.all, 'kein Zeichen ist anders als vorher');
      assert.deepEqual(await model(page, (app) => [app.accounts().map((a) => a.areas || null), app.model.all('drafts').map((d) => [d.subject, d.files.map((f) => f.name + ' ' + f.blob.size)])]), [[null], [['Aus der alten Fassung', ['plan.txt 14']]]]);
      // The old tab has lost its database, but it goes on as the new page and with its old keys. What waited goes out.
      o.hold = null;
      await old.reload();
      await o.synced(old);
      await old.waitForFunction(() => !window.briefhafen.app.model.all('ops').length && !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
      const mira = o.mail.mira;
      assert.equal(mira.all().find((m) => m.subject === 'Schlüssel gefunden').parentFolderId, mira.folder('archive').id);
      assert.deepEqual(await model(old, (app) => Object.values(app.AREAS).length && app.accounts().map((a) => app.isOn(a, 'calendar'))), [false]);
      assert.equal(o.asked.filter((x) => /calendar|contacts|todo|notes/i.test(x)).length, 0, 'ungefragt kommt kein Bereich dazu');

      // One that never lets go: the page says so and shows everything again as soon as it can.
      const p = await office({ keep: name === 'webkit' });
      served = OLD;
      const stuck = await p.page();
      await p.connect(stuck);
      await stuck.evaluate(async () => (window.held = await new Promise((ok) => (indexedDB.open('briefhafen', 1).onsuccess = (e) => ok(e.target.result)))));
      served = new URL(TESTED);
      const late = await p.page();
      await late.waitForSelector('[data-notice=storage]');
      assert.match(await late.locator('[data-notice=storage]').textContent(), /Ein anderer Tab hält den Speicher noch in einer alten Fassung offen\. Schließe ihn und lade diese Seite neu\./);
      await stuck.close();
      await late.click('[data-notice=storage] >> text=Neu laden');
      await row(late, 'Planken für den Steg').waitFor();
      await p.close();
    } finally {
      served = new URL(TESTED);
    }
    await o.close();
  });

  await step('Bereiche neben der Post', async () => {
    const shown = (page) => model(page, (app) => Object.fromEntries(['calendar', 'contacts', 'tasks', 'notes'].map((a) => [a, app.shown(a).length > 0])));
    const NONE = { calendar: false, contacts: false, tasks: false, notes: false };
    const ALL = { calendar: true, contacts: true, tasks: true, notes: true };
    const run = (page) => page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.accounts()[0].key).running);
    const t = await trial();
    await run(t);
    assert.deepEqual(await shown(t), ALL, 'das Probierpostfach zeigt alle vier');
    assert.deepEqual(await model(t, (app) => [...app.engine(app.accounts()[0].key).areas.errors]), []);
    await model(t, (app) => app.areaOff(app.accounts()[0].key, 'contacts'));
    assert.deepEqual(await shown(t), { ...ALL, contacts: false });
    await model(t, (app) => app.areaOn(app.accounts()[0].key, 'contacts'));
    assert.deepEqual(await shown(t), ALL);
    await t.context().close();

    const o = await office({ keep: name === 'webkit' });
    fillAreas(o.mail.mira, { now: o.at });
    const page = await o.page();
    await o.connect(page);
    await run(page);
    assert.deepEqual(await shown(page), NONE);
    const on = async (area) => {
      const back = page.waitForResponse(/\/token$/);
      await model(page, (app, a) => void app.areaOn(app.online()[0].key, a), area);
      await back;
      await o.synced(page);
      await page.waitForFunction((a) => window.briefhafen.app.shown(a).length, area);
    };
    await on('calendar');
    await on('tasks');
    assert.deepEqual(await shown(page), { ...NONE, calendar: true, tasks: true });
    // The IT says no to one of them. The others and the mail go on.
    o.refuse = 'AADSTS65001: The user or administrator has not consented to use the application.';
    await model(page, (app) => void app.areaOn(app.online()[0].key, 'contacts'));
    await page.waitForSelector('[data-notice=login]');
    assert.match(await page.locator('[data-notice=login]').textContent(), /Kontakte bleibt ausgeschaltet, die Post läuft weiter\. Deine Firma verlangt die Zustimmung der IT für dieses Programm\. \(AADSTS65001\)/);
    o.refuse = '';
    assert.equal(await page.locator('.apart').count(), 0);
    assert.match(await model(page, (app) => app.online()[0].areas.contacts.why), /Zustimmung der IT/);
    o.mail.mira.deliver({ subject: 'Kommt trotzdem an', from: recipient('ole@werft.example', 'Ole Brandt'), body: { contentType: 'html', content: '<p>Ja.</p>' }, receivedDateTime: new Date(o.at).toISOString() });
    await page.evaluate(() => window.briefhafen.app.sync());
    await row(page, 'Kommt trotzdem an').waitFor();
    // A second tab sees the same without asking anybody, and what one of them switches off is gone in both.
    const two = await o.page();
    await two.waitForFunction(() => window.briefhafen.app.shown('calendar').length && window.briefhafen.app.shown('tasks').length);
    await model(page, (app) => app.areaOff(app.online()[0].key, 'tasks'));
    await two.waitForFunction(() => !window.briefhafen.app.shown('tasks').length && !window.briefhafen.app.model.all('lists').length);
    // Later the IT takes the right back. The mail can always be had alone, and the way back is open.
    o.refuse = 'AADSTS900971: The administrator has blocked this.';
    await model(page, (app) => void app.reconnect(app.online()[0]));
    // The word about the contacts is still there from before, so this waits for the button.
    await page.waitForSelector('[data-notice=login] >> text=Nur die Post verbinden');
    o.refuse = '';
    const back = page.waitForResponse(/\/token$/);
    await page.click('[data-notice=login] >> text=Nur die Post verbinden');
    await back;
    await o.synced(page);
    await page.waitForFunction(() => !window.briefhafen.app.isOn(window.briefhafen.app.online()[0], 'calendar'));
    assert.match(await model(page, (app) => app.online()[0].areas.calendar.why), /AADSTS900971/);
    await on('calendar');
    assert.equal(await model(page, (app) => app.isOn(app.online()[0], 'calendar')), true);
    // Nothing stays behind of a mailbox that is taken out.
    const left = () => page.evaluate(async (tables) => (await Promise.all(tables.map((t) => window.briefhafen.app.model.store.all(t)))).flat().length, OWNED);
    assert.ok((await left()) > 20);
    await model(page, (app) => app.changes.create('calendar', app.online()[0].key, { calendar: app.model.all('calendars').find((c) => c.main).id, title: 'Wartet noch', start: Date.now() + 36e5, end: Date.now() + 72e5 }));
    await page.click('[aria-label=Einstellungen]');
    await page.click('dialog >> text=Entfernen');
    await page.locator('dialog >> text=Entfernen').last().click();
    await page.waitForFunction(() => !window.briefhafen.app.online().length);
    assert.equal(await left(), 0);
    await o.close();
  });

  await step('Im Kalender bleibt die Post, wie sie ist', async () => {
    const page = await trial();
    await read(page, 'Der Kran dreht sich');
    await page.keyboard.press('e');
    await says(page, 'Archiviert');
    await read(page, 'Angebot 118');
    await page.waitForFunction(() => !window.briefhafen.app.model.all('ops').length && !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    const state = () => model(page, (app) => JSON.stringify([app.model.all('messages').map((m) => [m.key, m.folder, m.read, m.flag]).sort(), app.model.all('ops'), app.model.all('drafts'), app.model.all('jobs'), app.graph.outbound.length, app.graph.mailed.length]));
    const before = await state();
    await page.keyboard.press('2');
    await entry(page, 'Knotenabend').waitFor();
    assert.equal(await page.locator('#reader').isVisible(), false);
    // Every key that does something to a mail, from every place the focus can be in.
    const own = await model(page, (app) => Object.values(app.commands).filter((c) => c.key && (c.area || 'mail') === 'mail' && c.key !== '/').map((c) => c.key));
    assert.ok(own.length > 6);
    for (const mode of ['day', 'week', 'month', 'list'])
      for (const at of ['.cal-body [tabindex="0"]', '.sheet', '.area', '.cal-choice input', '']) {
        await page.click(`[data-mode=${mode}]`);
        if (at === '.sheet') await entry(page, 'Schlüsselübergabe').click();
        await page.evaluate((at) => (at ? document.querySelector('#calendar:not([hidden]) ' + at + ',#areas ' + at + ',#folders ' + at).focus() : document.activeElement.blur()), at);
        for (const key of [...own, 'Backspace', 'Shift+E', mod + '+z', mod + '+a']) {
          await page.keyboard.press(key);
          if (await page.locator('dialog[open]').count()) {
            assert.ok(['n', 'Delete', 'r', 'Backspace'].includes(key), key);
            assert.match(await page.locator('dialog[open] h2').textContent(), /Termin|Einladung/);
            await page.keyboard.press('Escape');
            await page.locator('dialog').waitFor({ state: 'detached' });
          }
        }
        assert.equal(await page.locator('#calendar').isVisible() && !(await page.locator('dialog,.menu').count()), true, mode + at);
        await page.keyboard.press('Escape');
      }
    assert.equal(await state(), before);
    // Taking back stays with the area something was done in.
    await page.keyboard.press('1');
    await heading(page, 'Posteingang');
    await page.keyboard.press(mod + '+z');
    await says(page, 'Zurückgenommen: Archiviert');
    await page.context().close();
  });

  await step('Zwischen den Bereichen', async () => {
    const page = await trial({ height: 700 });
    assert.deepEqual((await page.locator('.area span').allTextContents()).slice(0, 2), ['Post', 'Kalender']);
    assert.equal(await page.locator('.area[aria-current=page] span').textContent(), 'Post');
    // A letter half written, a folder, a scrolled list
    await page.locator('#list .scroller').evaluate((e) => (e.scrollTop = 200));
    await letter(page, { to: 'ole@werft.example', subject: 'Halb', text: 'Noch nicht ferti' });
    await page.locator('.area', { hasText: 'Kalender' }).click();
    await entry(page, 'Knotenabend').waitFor();
    assert.deepEqual((await drafts(page)).filter((d) => d.subject === 'Halb').map((d) => /Noch nicht ferti/.test(d.html)), [true], 'gesichert, bevor er aus dem Blick ist');
    assert.equal(await page.title(), 'Kalender, Briefhafen'.replace(/^/, await page.title().then((t) => t.match(/^\(\d+\) /)?.[0] || '')));
    // The calendar as it was left: view, month, a hidden calendar, search, event
    await page.click('[data-mode=month]');
    await page.click('#calendar [aria-label=Vor]');
    await page.waitForFunction(() => document.querySelector('.cal-title h2').textContent === 'Januar 2027');
    await page.locator('.cal-choice', { hasText: 'Segelverein' }).click();
    await entry(page, 'Chorprobe').click();
    await page.waitForSelector('#calendar .card >> text=Alte Netzhalle');
    const left = await page.evaluate(() => (document.querySelector('.cal-body').scrollTop = 40, document.querySelector('.cal-body').scrollTop));
    await page.goBack();
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Noch nicht ferti/);
    assert.ok((await page.locator('#list .scroller').evaluate((e) => e.scrollTop)) > 150);
    await editor(page).click();
    await page.keyboard.press(mod + '+ArrowDown');
    await page.keyboard.type('g, 2 Zeilen.');
    assert.match(await editor(page).innerText(), /fertig, 2 Zeilen\./, 'die Ziffer schaltet beim Schreiben nicht um');
    await page.goForward();
    await page.waitForSelector('#calendar .card >> text=Alte Netzhalle');
    assert.equal(await page.locator('.cal-title h2').textContent(), 'Januar 2027');
    assert.equal(await page.locator('.cal-choice', { hasText: 'Segelverein' }).locator('input').isChecked(), false);
    assert.equal(await page.locator('.cal-body').evaluate((e) => e.scrollTop), left);
    await page.fill('#calendar input[type=search]', 'chor');
    await page.locator('.event-row').first().waitFor();
    await page.locator('.area', { hasText: 'Post' }).click();
    await editor(page).waitFor();
    await page.locator('.area', { hasText: 'Kalender' }).click();
    assert.equal(await page.inputValue('#calendar input[type=search]'), 'chor');
    assert.ok((await page.locator('.event-row').count()) > 1);
    await page.click('#calendar [data-mode=week]');
    assert.equal(await page.inputValue('#calendar input[type=search]'), '');
    // Another mailbox starts from the beginning.
    await page.click('text=Verlassen');
    await page.locator('#start').waitFor();
    assert.equal(await page.locator('#areas').isVisible(), false);
    await page.click('text=Probierpostfach öffnen');
    await page.locator('.row').first().waitFor();
    assert.equal(await page.locator('.area[aria-current=page] span').textContent(), 'Post');
    await page.keyboard.press('2');
    await page.waitForFunction(() => /Dezember 2026/.test(document.querySelector('.cal-title h2').textContent) && document.querySelector('[data-mode=week]').ariaPressed === 'true');
    assert.equal(await page.locator('#calendar .card').isVisible(), false);
    await page.context().close();
  });

  await step('Kalender einschalten', async () => {
    const o = await office({ keep: name === 'webkit' });
    fillAreas(o.mail.mira, { now: o.at });
    const page = await o.page();
    await o.connect(page);
    const calm = () => page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    await calm();
    assert.equal(await page.locator('#areas').isVisible(), false, 'ohne weiteren Bereich sieht es aus wie in 0.1');
    // A quiet word, once
    assert.match(await page.locator('.offer').textContent(), /Neu neben der Post: Kalender/);
    await accessible(page, 'Hinweis auf die Bereiche');
    await shot(page, 'hinweis');
    await page.click('.offer >> text=Ausblenden');
    await page.locator('.offer').waitFor({ state: 'hidden' });
    await page.reload();
    await o.synced(page);
    assert.equal(await page.locator('.offer').isVisible(), false);
    const flip = () => page.locator('.switch', { hasText: 'Kalender' }).locator('label').click();
    const on = () => page.locator('.switch', { hasText: 'Kalender' }).locator('input').isChecked();
    const signs = () => o.codes.size;
    await page.click('[aria-label=Einstellungen]');
    await flip();
    const ask = page.locator('dialog', { hasText: 'Kalender einschalten' }).last();
    assert.match(await ask.textContent(), /Kalender lesen und ändern darf \(Calendars\.ReadWrite\).*mira@hafen\.example.*läuft weiter/s);
    await accessible(page, 'Frage vor Microsoft');
    await shot(page, 'einschalten');
    const n = signs();
    await ask.locator('text=Abbrechen').click();
    await page.waitForTimeout(100);
    assert.equal(await on(), false);
    assert.equal(signs(), n, 'ohne Ja geht niemand zu Microsoft');
    // Refused, with the reason in both places
    o.refuse = 'AADSTS65001: The user or administrator has not consented to use the application.';
    await flip();
    await ask.locator('text=Weiter zu Microsoft').click();
    await page.waitForSelector('[data-notice=login]');
    await o.synced(page);
    await page.click('[aria-label=Einstellungen]');
    assert.equal(await on(), false);
    assert.match(await page.locator('.switch', { hasText: 'Kalender' }).textContent(), /Zustimmung der IT.*Noch einmal/);
    await accessible(page, 'Schalter mit Absage');
    await shot(page, 'absage');
    o.refuse = '';
    await page.locator('.switch', { hasText: 'Kalender' }).locator('text=Noch einmal').click();
    await ask.locator('text=Weiter zu Microsoft').click();
    await page.waitForFunction(() => /Kalender ist eingeschaltet\./.test(document.querySelector('#toast')?.textContent));
    await page.click('#toast >> text=Öffnen');
    await entry(page, 'Knotenabend').waitFor();
    assert.equal(await page.locator('.area').count() >= 2, true);
    // The IT takes the right back. The view says so and offers the way back, the mail goes on.
    o.mail.mira.rights.delete('Calendars.ReadWrite');
    await page.evaluate(() => window.briefhafen.app.sync());
    await page.waitForSelector('#calendar >> text=Der Kalender ist ausgeschaltet');
    await calm();
    const why = await model(page, (app) => app.online()[0].areas.calendar.why);
    assert.ok(why.length > 20 && (await page.locator('.cal-body').textContent()).includes(why));
    await accessible(page, 'Kalender ausgeschaltet');
    await shot(page, 'ausgeschaltet');
    assert.equal(await model(page, (app) => app.engine(app.online()[0].key).error), null);
    o.mail.mira.rights.add('Calendars.ReadWrite');
    await page.click('.cal-body >> text=Noch einmal');
    if (await ask.count()) await ask.locator('text=Weiter zu Microsoft').click();
    await page.waitForFunction(() => window.briefhafen?.app.model?.all('events').length && window.briefhafen.app.isOn(window.briefhafen.app.online()[0], 'calendar'));
    await o.synced(page);
    // Something that waits is not thrown away without a word.
    await calm();
    o.hold = (what) => (/^POST .*events/.test(what) ? Promise.reject(Error('ohne Netz')) : null);
    await model(page, (app) => app.changes.create('calendar', app.online()[0].key, { calendar: app.model.all('calendars').find((c) => c.main).id, title: 'Wartet noch', start: Date.now() + 36e5, end: Date.now() + 72e5 }));
    await page.waitForFunction(() => window.briefhafen.app.model.all('jobs')[0]?.tried && !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    await page.click('[aria-label=Einstellungen]');
    await flip();
    await page.waitForSelector('dialog >> text=Eine Änderung wartet noch und geht dabei verloren');
    await page.locator('dialog >> text=Abbrechen').last().click();
    await page.waitForTimeout(100);
    assert.equal(await on(), true);
    assert.equal(await model(page, (app) => app.model.all('jobs').length), 1);
    await flip();
    await page.locator('dialog >> text=Ausschalten').last().click();
    await page.waitForFunction(() => !window.briefhafen.app.model.all('events').length && !window.briefhafen.app.model.all('jobs').length);
    assert.equal(await on(), false);
    assert.deepEqual([o.mail.mira.mailed.length, [...o.mail.mira.events.values()].some((e) => e.subject === 'Wartet noch')], [0, false]);
    o.hold = null;
    await o.close();
  });

  // Switches the calendar on the short way, the long one has a step of its own.
  const calendarOn = async (o, page, address = 'mira@hafen.example') => {
    const back = page.waitForResponse(/\/token$/);
    await model(page, (app, a) => void app.areaOn(app.online().find((x) => x.address === a).key, 'calendar'), address);
    await back;
    await o.synced(page);
    await page.waitForFunction(() => window.briefhafen.app.shown('calendar').length && !window.briefhafen.app.online().some((a) => window.briefhafen.app.engine(a.key).running));
  };
  const cursor = (page) => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id || document.activeElement.tagName);
  const drawn = (page) => page.evaluate(() => [...document.querySelectorAll('.icon')].filter((i) => !i.firstElementChild).map((i) => i.parentElement.outerHTML.slice(0, 90)));

  await step('Kalender ansehen', async () => {
    const page = await trial();
    await page.keyboard.press('2');
    await entry(page, 'Knotenabend').waitFor();
    // Week: Monday first, the week number, today and now, all day above, three at once beside each other
    assert.equal(await page.locator('.cal-title').textContent(), '21. bis 27. Dezember 2026Kalenderwoche 52');
    assert.deepEqual(await page.locator('.day-name button').allTextContents(), ['Mo21', 'Di22', 'Mi23', 'Do24', 'Fr25', 'Sa26', 'So27']);
    assert.equal(await page.locator('.day.today .day-hours > .now').count(), 1);
    assert.match(await page.locator('.day.today .day-name').getAttribute('aria-label'), /^Dienstag, 22\. Dezember 2026, heute$/);
    const box = (text) => entry(page, text).boundingBox();
    const [one, two, three] = await Promise.all(['Anstrich der', 'Rückruf der', 'Schlüsselüber'].map(box));
    assert.ok(one.x + one.width <= two.x + 1 && two.x + two.width <= three.x + 1 && two.y > one.y, 'nebeneinander');
    const line = await page.locator('.day-hours > .now').boundingBox();
    assert.ok(line.y < one.y);
    const party = await box('Geburtstag Ole');
    assert.ok(party.y < line.y && party.height < 30, 'ganztägig steht oben');
    // Told in words, never by colour alone
    assert.equal(await entry(page, 'Abnahme Steg 4').getAttribute('aria-label'), 'Donnerstag, 24. Dezember, Abnahme Steg 4, 10:00 bis 11:00, Steg 4, noch nicht beantwortet, Kalender Kalender');
    assert.match(await entry(page, 'Planungsrunde').getAttribute('aria-label'), /abgesagt/);
    assert.equal(await entry(page, 'Planungsrunde').locator('b').evaluate((e) => getComputedStyle(e).textDecorationLine), 'line-through');
    assert.match(await entry(page, 'Zahnarzt').getAttribute('aria-label'), /privat/);
    assert.deepEqual(await drawn(page), []);
    // Going about with the arrows: free half hours and events, days, first and last day of the week
    assert.equal(await cursor(page), 'Dienstag, 22. Dezember, 10:30 Uhr, frei');
    await page.keyboard.press('ArrowDown');
    assert.equal(await cursor(page), 'Dienstag, 22. Dezember, 11:00 Uhr, frei');
    await page.keyboard.press('ArrowRight');
    assert.match(await cursor(page), /^Mittwoch, 23\. Dezember, Buchungsformular: Stand, 11:00 bis 11:30/);
    await page.keyboard.press('Home');
    assert.match(await cursor(page), /^Montag, 21\. Dezember, 11:00 Uhr, frei/);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.match(await cursor(page), /^Montag, 21\. Dezember, Wochenrunde Hafenbüro, 09:30 bis 10:15/);
    await page.keyboard.press('ArrowLeft');
    assert.match(await cursor(page), /^Sonntag, 20\. Dezember, 09:30 Uhr, frei/, 'über den Rand der Woche hinaus');
    await page.waitForFunction(() => /Kalenderwoche 51/.test(document.querySelector('.cal-title').textContent));
    assert.equal(await page.evaluate(() => document.querySelectorAll('.cal-body [tabindex="0"]').length), 1, 'mit der Tabulatortaste genau eine Stelle');
    await page.keyboard.press('h');
    assert.match(await cursor(page), /^Dienstag, 22\. Dezember/);
    await page.keyboard.press('PageDown');
    await page.waitForFunction(() => /Kalenderwoche 53/.test(document.querySelector('.cal-title').textContent));
    assert.equal(await page.locator('.day-hours > .now').count(), 0);
    await page.keyboard.press('PageUp');
    // Enter opens, Escape leads back to the same place
    await page.keyboard.press('h');
    for (let i = 0; i < 12 && !/Anstrich/.test(await cursor(page)); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#calendar .card >> text=Anstrich der Seeschwalbe');
    assert.equal(await cursor(page), 'Termin');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#calendar .card').isVisible(), false);
    assert.match(await cursor(page), /Anstrich der Seeschwalbe/);
    // Eine freie Stelle öffnet genau diese halbe Stunde. Schließen führt zurück.
    const free = await page.locator('.day[data-day="2026-12-23"] .day-hours').boundingBox();
    const hour = free.height / 24;
    await page.mouse.click(free.x + 20, free.y + hour * 14.6);
    await page.waitForSelector('dialog >> text=Neuer Termin');
    assert.equal(await page.getByLabel('Beginn', { exact: true }).inputValue(), '2026-12-23T14:30');
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await cursor(page), 'Mittwoch, 23. Dezember, 14:30 Uhr, frei');
    assert.deepEqual(await model(page, (app) => { const { slot } = app.target(); return [slot.day, slot.allDay, new Date(slot.start).toISOString(), slot.end - slot.start, !!slot.calendar]; }), ['2026-12-23', false, '2026-12-23T13:30:00.000Z', 18e5, true]);

    // Day
    await page.keyboard.press('t');
    await page.waitForFunction(() => document.querySelector('.cal-title h2').textContent === 'Mittwoch, 23. Dezember 2026');
    assert.equal(await page.locator('.day').count(), 1);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('.cal-title h2').textContent === 'Dienstag, 22. Dezember 2026');

    // Month: bands over several days and weeks, more than fits, the way into the day
    await page.evaluate(async () => {
      const { app } = window.briefhafen;
      for (let i = 0; i < 6; i++) app.graph.addEvent({ subject: 'Fähre ' + i, start: { dateTime: `2026-12-22T${16 + i}:00:00`, timeZone: 'Europe/Berlin' }, end: { dateTime: `2026-12-22T${16 + i}:30:00`, timeZone: 'Europe/Berlin' } });
      await app.sync();
    });
    await page.keyboard.press('m');
    await page.waitForFunction(() => document.querySelector('.cal-title h2').textContent === 'Dezember 2026');
    assert.deepEqual(await page.locator('.week-number').allTextContents(), ['49', '50', '51', '52', '53', '1']);
    assert.equal(await page.locator('.month-day').count(), 42);
    assert.match(await cursor(page), /^Dienstag, 22\. Dezember 2026, heute, 9 Termine: 14:00 Anstrich/);
    const wide = await page.locator('.month-day .event', { hasText: 'Ida im Urlaub' }).last().boundingBox();
    const cell = await page.locator('.month-day').first().boundingBox();
    assert.ok(wide.width > cell.width * 3.8 && wide.width < cell.width * 4.1, 'ein Band über vier Tage');
    await page.keyboard.press('Enter');
    assert.match(await cursor(page), /Anstrich der Seeschwalbe/);
    await page.keyboard.press('ArrowDown');
    assert.match(await cursor(page), /Rückruf der Hausverwaltung/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowDown');
    assert.match(await cursor(page), /^Dienstag, 29\. Dezember 2026/);
    await page.locator('.month-day[data-day="2026-12-22"] .more-events').click();
    await page.waitForFunction(() => document.querySelector('.cal-title h2').textContent === 'Dienstag, 22. Dezember 2026');
    assert.equal(await page.locator('.event', { hasText: 'Fähre' }).count(), 6);

    // List: today first, what is over and what is to come, days that go on
    await page.keyboard.press('l');
    await page.locator('.event-row').first().waitFor();
    await page.keyboard.press('h');
    assert.match(await page.locator('.day-rows h3').first().textContent(), /^Heute/);
    assert.match(await page.locator('.day-rows', { hasText: 'Montag, 28. Dezember' }).textContent(), /Ida im Urlaub Tag 2 von 5/);
    for (const [day, when] of [['Freitag, 1. Januar', 'ab 14:00'], ['Samstag, 2. Januar', 'Ganztägig'], ['Sonntag, 3. Januar', 'bis 12:00']]) assert.equal(await page.locator('.day-rows', { hasText: day }).locator('.event-row', { hasText: 'Werfttage' }).locator('.row-when').textContent().then((t) => t.trim()), when);
    assert.equal(await page.locator('.event-row', { hasText: 'Wochenrunde' }).count(), 3, 'am 28., 11. und 18., am 4. Januar fällt sie aus');
    await page.keyboard.press('ArrowDown');
    assert.match(await cursor(page), /Rückruf/);
    const before = await page.locator('.day-rows').count();
    await page.click('text=Weitere vier Wochen zeigen');
    await page.waitForFunction((n) => document.querySelectorAll('.day-rows').length > n, before);
    assert.match(await page.locator('.cal-title h2').textContent(), /bis 15\. Februar 2027/);

    // Calendars in and out
    await page.keyboard.press('w');
    await page.locator('.cal-choice', { hasText: 'Segelverein' }).click();
    await page.waitForFunction(() => !document.querySelector('#calendar .cal-body').textContent.includes('Knotenabend'));
    assert.ok(await entry(page, 'Chorprobe').count());
    await page.locator('.cal-choice', { hasText: 'Kalender' }).first().click();
    await page.waitForSelector('.cal-lacking >> text=Alle Kalender sind ausgeblendet.');
    assert.equal(await page.locator('.event').count(), 0);
    for (const c of await page.locator('.cal-choice').all()) await c.click();
    await entry(page, 'Knotenabend').waitFor();
    // Straight to a day
    await page.fill('.jump input', '2027-03-28');
    await page.locator('.jump input').dispatchEvent('change');
    await page.waitForFunction(() => /22\. bis 28\. März 2027/.test(document.querySelector('.cal-title').textContent));
    await page.waitForSelector('.gap >> text=Uhr springt vor');
    await page.context().close();
  });

  await step('Ein Termin im Einzelnen', async () => {
    const o = await office();
    fillAreas(o.mail.mira, { now: o.at });
    const at = (when, zone) => ({ dateTime: when, timeZone: zone });
    o.mail.mira.addEvent({ subject: 'Werft in Übersee', start: at('2026-12-23T09:00:00', 'Eastern Standard Time'), end: at('2026-12-23T10:00:00', 'Eastern Standard Time') });
    o.mail.mira.addEvent({ subject: 'Bunte Einladung', start: at('2026-12-23T16:30:00', 'Europe/Berlin'), end: at('2026-12-23T17:15:00', 'Europe/Berlin'), body: { contentType: 'html', content: '<html><body><script>parent.gehackt = 1</script><h2 style="color:#a00">Programm</h2><p>Erst <b>Kaffee</b>.</p><img src="https://bilder.fremd.example/zaehler.gif" onerror="parent.gehackt = 1"><p><a href="https://programm.fremd.example/heute">Alles dazu</a></p></body></html>' }, isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness', onlineMeeting: { joinUrl: 'javascript:parent.gehackt=1' } });
    const page = await o.page();
    await o.connect(page);
    await calendarOn(o, page);
    await page.keyboard.press('2');
    const card = page.locator('#calendar .card');
    const show = async (text) => {
      await entry(page, text).click();
      await card.locator('h2', { hasText: text }).waitFor();
    };
    await show('Werft in Übersee');
    assert.match(await card.textContent(), /Mittwoch, 23\. Dezember 2026, 15:00 bis 16:00 Uhr/);
    assert.match(await card.textContent(), /In der Zeitzone des Termins Mittwoch, 23\. Dezember, 09:00 bis 10:00 Uhr \(.+\)/);
    await show('Wochenrunde');
    await card.locator('text=Jede Woche am Montag').waitFor();
    assert.doesNotMatch(await card.textContent(), /In der Zeitzone/);
    assert.match(await card.locator('.guests').textContent(), /Mira Falklädt einIda Lorenzkommt.*Jonte Petersenkommt vielleicht/);
    assert.match(await card.textContent(), /Erinnerung 10 Minuten vorher/);
    await show('Abnahme Steg 4');
    await card.locator('text=Du hast noch nicht geantwortet.').waitFor();
    await card.locator('text=Bitte feste Schuhe.').waitFor();
    await show('Buchungsformular');
    assert.equal(await card.locator('.join').getAttribute('href'), 'https://besprechung.hafen.example/formular');
    assert.match(await card.locator('.join').getAttribute('rel'), /noopener/);
    // What others write is shown in the frame of the mail, with the same locks
    await show('Bunte Einladung');
    const inside = page.frameLocator('#calendar .mail-frame');
    await inside.locator('h2', { hasText: 'Programm' }).waitFor();
    assert.equal(await card.locator('.join').count(), 0, 'ein Verweis mit Programm darin ist keiner');
    assert.equal(await page.evaluate(() => [window.gehackt, document.querySelector('#calendar .mail-frame').sandbox.contains('allow-scripts')].join()), ',false');
    assert.deepEqual(page.outside, [], 'das Bild kommt erst auf Knopfdruck');
    await card.locator('text=Bilder laden').click();
    await page.waitForFunction(() => !document.querySelector('#calendar .pictures'));
    for (let i = 0; i < 40 && !page.outside.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(page.outside, ['https://bilder.fremd.example/zaehler.gif']);
    page.outside.length = 0;
    assert.deepEqual(await drawn(page), []);
    // Changed at Microsoft while it stands open
    const e = [...o.mail.mira.events.values()].find((x) => x.subject === 'Werft in Übersee');
    await show('Werft in Übersee');
    o.mail.mira.patchEvent(e, { location: { displayName: 'Dock 9', locationType: 'default', uniqueIdType: 'unknown' } });
    await page.evaluate(() => window.briefhafen.app.sync());
    await card.locator('text=Dock 9').waitFor();
    // Gone at Microsoft: the card closes, and the cursor stands where it was
    o.mail.mira.drop(e);
    await page.evaluate(() => window.briefhafen.app.sync());
    await card.waitFor({ state: 'hidden' });
    // Without net the text says that it is missing and can be asked for again.
    o.hold = () => Promise.reject(Error('ohne Netz'));
    await show('Chorprobe');
    o.hold = null;
    await o.close();
  });

  await step('Wartendes im Kalender', async () => {
    const o = await office();
    fillAreas(o.mail.mira, { now: o.at });
    const page = await o.page();
    await o.connect(page);
    await calendarOn(o, page);
    await page.keyboard.press('2');
    const { mailed, events } = o.mail.mira;
    const card = page.locator('#calendar .card');
    const calm = () => page.waitForFunction(() => !window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).running);
    const find = (title) => [...events.values()].filter((e) => e.subject === title);
    const make = (title) => model(page, (app, title) => app.changes.create('calendar', app.online()[0].key, { calendar: app.model.all('calendars').find((c) => c.main).id, title, start: new Date('2026-12-23T13:00').getTime(), end: new Date('2026-12-23T14:00').getTime(), people: [{ name: 'Ole Brandt', address: 'ole@werft.example', kind: 'required' }, { name: '', address: 'selma@hafen.example', kind: 'optional' }] }), title);
    const show = async (text) => {
      await entry(page, text).click();
      await card.locator('h2', { hasText: text }).waitFor();
    };
    const down = () => (o.hold = () => Promise.reject(Error('ohne Netz')));

    // Something new without net: it says that it waits, who will get mail, and can be thrown away after a question.
    await calm();
    down();
    await make('Ohne Netz');
    await page.waitForFunction(() => window.briefhafen.app.engine(window.briefhafen.app.online()[0].key).error);
    await calm();
    assert.match(await entry(page, 'Ohne Netz').getAttribute('aria-label'), /wartet noch/);
    await show('Ohne Netz');
    assert.match(await card.locator('.pending').textContent(), /Das ist neu und wartet noch\..*Microsoft schreibt dann an Ole Brandt \(ole@werft\.example\) und selma@hafen\.example\./s);
    await accessible(page, 'Wartender Termin');
    await shot(page, 'wartet');
    await card.locator('text=Verwerfen').click();
    await page.locator('dialog >> text=Abbrechen').click();
    await page.waitForTimeout(100);
    assert.equal(await model(page, (app) => app.model.all('jobs').length), 1);
    // With net it goes out once, and the open card stays with it.
    o.hold = null;
    await page.evaluate(() => window.briefhafen.app.sync(true));
    await card.locator('.pending').waitFor({ state: 'detached' });
    assert.match(await card.textContent(), /Ohne Netz/);
    assert.deepEqual(mailed, [{ kind: 'invite', subject: 'Ohne Netz', to: ['ole@werft.example', 'selma@hafen.example'] }]);

    // Refused: it stays here with the reason. Pressed twice, it still goes out once.
    await calm();
    o.mail.mira.fail({ match: /^POST .*\/events$/, status: 400, code: 'ErrorInvalidRequest' });
    await make('Abgelehntes');
    await page.waitForFunction(() => window.briefhafen.app.model.all('jobs')[0]?.state === 'stopped');
    await show('Abgelehntes');
    assert.match(await card.locator('.pending').textContent(), /liegt nur hier.*Noch einmal versuchen.*Verwerfen/s);
    assert.equal(mailed.length, 1);
    await accessible(page, 'Abgelehnter Termin');
    await shot(page, 'abgelehnt');
    await card.locator('text=Noch einmal versuchen').dblclick();
    await card.locator('.pending').waitFor({ state: 'detached' });
    await calm();
    assert.deepEqual([find('Abgelehntes').length, mailed.length], [1, 2]);

    // Changed here and elsewhere: both versions beside each other, field by field. Nothing goes out before the decision.
    const patch = (title, data) => model(page, (app, [title, data]) => app.changes.patch('calendar', app.shown('calendar').find((e) => e.title === title), data), [title, data]);
    const elsewhere = async (title, mine, theirs) => {
      await calm();
      down();
      await patch(title, mine);
      await calm();
      o.mail.mira.patchEvent(find(title)[0], theirs);
      mailed.length = 0;
      o.hold = null;
      await page.evaluate(() => window.briefhafen.app.sync(true));
      await page.waitForFunction(() => window.briefhafen.app.model.all('jobs')[0]?.state === 'ask');
    };
    const place = (displayName) => ({ location: { displayName, locationType: 'default', uniqueIdType: 'unknown' } });
    await elsewhere('Ohne Netz', { place: 'Steg 1' }, place('Steg 7'));
    await show('Ohne Netz');
    assert.deepEqual(await card.locator('.versions tr').allTextContents(), ['Deine FassungDie andere Fassung', 'OrtSteg 1Steg 7']);
    assert.match(await card.locator('.pending').textContent(), /Nimmst du deine Fassung, schreibt Microsoft an Ole Brandt/);
    await accessible(page, 'Zwei Fassungen');
    await shot(page, 'entscheiden');
    await card.locator('text=Andere Fassung behalten').click();
    await card.locator('.pending').waitFor({ state: 'detached' });
    await calm();
    assert.match(await card.textContent(), /Steg 7/);
    assert.deepEqual([mailed.length, find('Ohne Netz')[0].location.displayName], [0, 'Steg 7']);
    await elsewhere('Ohne Netz', { place: 'Steg 2' }, place('Steg 8'));
    await card.locator('text=Meine Fassung nehmen').dblclick();
    await card.locator('.pending').waitFor({ state: 'detached' });
    await calm();
    assert.deepEqual([mailed.length, find('Ohne Netz')[0].location.displayName], [1, 'Steg 2']);

    // Taken back in time, nobody hears of it.
    mailed.length = 0;
    await calm();
    down();
    await model(page, (app) => app.changes.remove('calendar', app.shown('calendar').find((e) => e.title === 'Abgelehntes')));
    await entry(page, 'Abgelehntes').waitFor({ state: 'detached' });
    await patch('Ohne Netz', { title: 'Anders' });
    await show('Anders');
    await card.locator('text=Zurücknehmen').click();
    await card.locator('h2', { hasText: 'Ohne Netz' }).waitFor();
    assert.equal(await card.locator('.pending').count(), 0);
    await model(page, async (app) => { for (const j of app.model.all('jobs')) await app.changes.back(j.key); });
    await entry(page, 'Abgelehntes').waitFor();
    o.hold = null;
    await page.evaluate(() => window.briefhafen.app.sync());
    await calm();
    assert.deepEqual([mailed.length, find('Ohne Netz').length, find('Abgelehntes').length], [0, 1, 1]);
    await o.close();
  });

  await step('Suchen im Kalender, ohne Netz und zwei Postfächer', async () => {
    const o = await office();
    fillAreas(o.mail.mira, { now: o.at });
    const day = (when) => ({ dateTime: when, timeZone: 'Europe/Berlin' });
    o.mail.bo.addEvent({ subject: 'Vorstand trifft sich', start: day('2026-12-23T19:00:00'), end: day('2026-12-23T20:00:00') });
    const page = await o.page();
    await o.connect(page);
    await calendarOn(o, page);
    await page.keyboard.press('2');
    // Everything that is loaded, over titles, places and people. Said that it is not more.
    await page.keyboard.press('/');
    await page.keyboard.type('aydin steg');
    await page.waitForFunction(() => document.querySelectorAll('.event-row').length === 2);
    assert.match(await page.locator('#calendar .list-end').textContent(), /Gesucht wird nur in dem, was geladen ist: .* 2026 bis .* 2027\./);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#calendar .card h2 >> text=Schlüsselübergabe');
    await page.keyboard.press('Escape');
    assert.match(await cursor(page), /Schlüsselübergabe/);
    await page.fill('#calendar input[type=search]', 'gibt es nicht');
    await page.waitForSelector('text=Kein Termin passt dazu.');
    await accessible(page, 'Leere Suche');
    await page.locator('#calendar input[type=search]').press('Escape');
    await entry(page, 'Knotenabend').waitFor();
    assert.equal(await page.locator('.cal-title h2').textContent(), '21. bis 27. Dezember 2026');

    // Far away and without net: that is not an empty week.
    o.hold = () => Promise.reject(Error('ohne Netz'));
    await page.fill('.jump input', '2028-06-15');
    await page.locator('.jump input').dispatchEvent('change');
    await page.waitForSelector('.cal-lacking >> text=Ohne Netz nicht geladen.');
    assert.equal(await page.locator('.day.unknown').count(), 7);
    assert.match(await page.locator('.day-name').first().getAttribute('aria-label'), /nicht geladen/);
    await accessible(page, 'Nicht geladen');
    await shot(page, 'ohne-netz');
    await page.click('[data-mode=month]');
    assert.match(await page.locator('.month-day .date').first().getAttribute('aria-label'), /nicht geladen/);
    await page.click('[data-mode=list]');
    assert.match(await page.locator('.cal-body').textContent(), /noch nicht geladen/);
    assert.doesNotMatch(await page.locator('.cal-body').textContent(), /Nichts eingetragen|ist nichts eingetragen/);
    o.hold = null;
    await page.evaluate(() => window.briefhafen.app.sync(true));
    await page.waitForFunction(() => !document.querySelector('.cal-lacking p'));
    assert.equal(await page.locator('.unknown').count(), 0);
    await page.keyboard.press('h');

    // A second mailbox beside the first, each with its own calendars
    await o.connect(page, 'bo');
    await page.keyboard.press('2');
    await page.click('[data-mode=week]');
    await page.waitForSelector('.calendars >> text=Kalender ist aus');
    assert.equal(await entry(page, 'Vorstand trifft sich').count(), 0);
    await calendarOn(o, page, 'bo@verein.example');
    await page.keyboard.press('2');
    await entry(page, 'Vorstand trifft sich').waitFor();
    assert.ok(await entry(page, 'Knotenabend').count());
    assert.deepEqual(await page.locator('.calendars h2 span').allTextContents(), ['Bo Lind', 'Mira Falk']);
    assert.equal(await page.evaluate(() => new Set([...document.querySelectorAll('.cal-choice')].map((e) => e.style.getPropertyValue('--tint'))).size), 3, 'jeder Kalender hat seine Farbe');
    await entry(page, 'Vorstand trifft sich').click();
    assert.match(await page.locator('#calendar .card .about').textContent(), /Kalender, Bo Lind/);
    await accessible(page, 'Zwei Postfächer');
    await shot(page, 'zwei-postfaecher');
    // One of them loses its keys. What was loaded stays, and the way back stands beside it.
    await model(page, (app) => app.areaOff(app.online().find((a) => a.address === 'bo@verein.example').key, 'calendar'));
    await entry(page, 'Vorstand trifft sich').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#calendar .card').isVisible(), false);
    assert.ok(await entry(page, 'Knotenabend').count());
    await o.close();
  });

  await step('Kalender am Telefon', async () => {
    const page = await trial({ width: 390, height: 844, hasTouch: true });
    const pane = () => page.evaluate(() => document.body.dataset.pane);
    const rail = await page.locator('#areas').boundingBox();
    assert.ok(rail.y + rail.height > 843 && rail.width === 390, 'die Leiste liegt unten');
    assert.ok((await page.locator('#list').boundingBox()).height > 600);
    await fits(page, 'Post mit Leiste');
    await page.locator('.area', { hasText: 'Kalender' }).click();
    // It begins with the list.
    await page.locator('.event-row').first().waitFor();
    assert.equal(await page.locator('[data-mode=list]').getAttribute('aria-pressed'), 'true');
    await fits(page, 'Liste');
    await accessible(page, 'Liste schmal');
    // An event fills the screen, and the way back is the button of the browser as well.
    await page.locator('.event-row', { hasText: 'Buchungsformular' }).click();
    await page.waitForSelector('#calendar .card >> text=An der Besprechung teilnehmen');
    assert.equal(await page.locator('.cal-main').isVisible(), false);
    await page.waitForSelector('#calendar .card-text >> text=Umlaute');
    await fits(page, 'Termin');
    await accessible(page, 'Termin schmal');
    await shot(page, 'schmal-termin');
    await page.goBack();
    await page.locator('.event-row').first().waitFor();
    assert.equal(await pane(), 'list');
    assert.match(await cursor(page), /Buchungsformular/);
    // The month shows dots and below them the chosen day.
    await page.click('[data-mode=month]');
    await page.locator('.month-day[data-day="2026-12-24"]').click();
    assert.match(await page.locator('.month-below').textContent(), /Donnerstag, 24\. Dezember 2026.*Abnahme Steg 4.*Chorprobe/);
    assert.ok((await page.locator('.month-day[data-day="2026-12-23"] .dots i').count()) === 2);
    await fits(page, 'Monat');
    await accessible(page, 'Monat schmal');
    await shot(page, 'schmal-monat');
    await page.locator('.month-below .event-row', { hasText: 'Abnahme' }).click();
    await page.waitForSelector('#calendar .card h2 >> text=Abnahme Steg 4');
    await page.click('[aria-label="Zurück zum Kalender"]');
    for (const [mode, name] of [['week', 'Woche'], ['day', 'Tag']]) {
      await page.click(`[data-mode=${mode}]`);
      await page.locator('.hours').waitFor();
      await fits(page, name);
      await accessible(page, name + ' schmal');
      await shot(page, 'schmal-' + name);
    }
    // The calendars come in from the side, choosing a day closes it.
    await page.click('#calendar .open-side');
    await fits(page, 'Seite mit den Kalendern');
    // Nothing of the grid behind it may lie on top, whatever its own layers are. What is inert is not found by its place, so it is set free to measure.
    assert.deepEqual(await page.evaluate(() => {
      const side = document.querySelector('#folders'), box = side.getBoundingClientRect(), hidden = [];
      const still = [...document.querySelectorAll('[inert]')];
      for (const e of still) e.inert = false;
      for (let x = box.left + 4; x < box.right; x += 24) for (let y = box.top + 4; y < box.bottom; y += 24) {
        const top = document.elementFromPoint(x, y);
        if (!side.contains(top)) hidden.push(`${x},${y}: ${top?.className || top?.id}`);
      }
      for (const e of still) e.inert = true;
      return hidden;
    }), [], 'Das Raster liegt über der Seite mit den Kalendern');
    await accessible(page, 'Seite mit den Kalendern');
    await shot(page, 'schmal-seite');
    await page.fill('.jump input', '2027-01-02');
    await page.locator('.jump input').dispatchEvent('change');
    await page.waitForFunction(() => document.body.dataset.pane === 'list' && /2\. Januar 2027/.test(document.querySelector('.cal-title').textContent));
    // Back to the mail, a mail opens, and back again
    await page.locator('.area', { hasText: 'Post' }).click();
    await row(page, 'Angebot 118').click({ position: { x: 200, y: 30 } });
    await page.waitForFunction(() => document.body.dataset.pane === 'reader');
    await page.locator('.area', { hasText: 'Kalender' }).click();
    assert.match(await page.locator('.cal-title').textContent(), /2\. Januar 2027/);
    await page.goBack();
    await page.waitForFunction(() => document.body.dataset.pane === 'reader' && document.body.dataset.area === 'mail');
    assert.match(await page.locator('.subject-line h2').textContent(), /Angebot 118/);
    await page.context().close();
  });

  await step('Kalender hell und dunkel, groß und voll', async () => {
    for (const colorScheme of ['light', 'dark']) {
      const page = await trial({ colorScheme });
      await page.keyboard.press('2');
      for (const [mode, title] of [['day', 'tag'], ['week', 'woche'], ['month', 'monat'], ['list', 'liste']]) {
        await page.click(`[data-mode=${mode}]`);
        await entry(page, 'Anstrich').waitFor();
        await accessible(page, title + ' ' + colorScheme);
        await shot(page, `${title}-${colorScheme}`);
        await entry(page, 'Anstrich').click();
        await page.waitForSelector('#calendar .card-text >> text=Farbe steht im Bootshaus');
        await accessible(page, title + ' mit Termin ' + colorScheme);
        await page.keyboard.press('Escape');
      }
      await page.keyboard.press('?');
      assert.match(await page.locator('dialog').textContent(), /Tasten im Bereich Kalender.*HHeute.*Bereich Post.*Bereich Kalender/s);
      await accessible(page, 'Tasten im Kalender ' + colorScheme);
      await page.keyboard.press('Escape');
      // Everything out of sight
      for (const c of await page.locator('.cal-choice').all()) await c.click();
      await page.click('[data-mode=list]');
      await page.waitForSelector('text=Alle Kalender sind ausgeblendet.');
      await accessible(page, 'leer ' + colorScheme);
      await page.context().close();
    }
    // Letters twice as large: nothing lies over something else, nothing sticks out.
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const page = await trial({ width, height });
      await page.addStyleTag({ content: ':root { font-size: 200% !important }' }).catch(() => {});
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      await page.locator('.area', { hasText: 'Kalender' }).click();
      for (const mode of ['day', 'week', 'month', 'list']) {
        await page.click(`[data-mode=${mode}]`);
        await page.waitForTimeout(80);
        const bad = await page.evaluate(() => {
          const boxes = [...document.querySelectorAll('.cal-head > :not(.open-side), .cal-turn > *, .modes > *')].filter((e) => e.checkVisibility()).map((e) => [e, e.getBoundingClientRect()]);
          const over = boxes.flatMap(([a, x], i) => boxes.slice(i + 1).filter(([b, y]) => !a.contains(b) && x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1).map(([b]) => a.className + a.textContent + ' liegt auf ' + b.className + b.textContent));
          // The days of the week roll sideways on purpose.
          const wide = [...document.querySelectorAll('#calendar button')].filter((e) => e.checkVisibility() && !e.closest('.is-week .hours')).map((e) => [e, e.getBoundingClientRect()]);
          return [...over, ...[...boxes, ...wide].filter(([, r]) => r.right > innerWidth + 1 || r.left < -1).map(([e]) => e.className + e.textContent + ' ragt hinaus'), ...(document.documentElement.scrollWidth > innerWidth ? ['Seite rollt quer'] : [])];
        });
        assert.deepEqual(bad, [], mode + ' mit großer Schrift bei ' + width);
        await shot(page, `gross-${mode}-${width}`);
      }
      await page.locator('.event-row', { hasText: 'Abnahme' }).first().click();
      await page.waitForSelector('#calendar .card h2 >> text=Abnahme');
      assert.ok(await page.locator('#calendar .card').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await page.context().close();
    }
  });

  await step('Tausend Termine im Monat', async () => {
    const page = await trial();
    await page.evaluate(async () => {
      const { app } = window.briefhafen;
      const two = (n) => String(n).padStart(2, '0');
      for (const [month, days] of [['2026-11', 30], ['2026-12', 31], ['2027-01', 31]])
        for (let i = 0; i < 1000; i++) {
          const day = `${month}-${two((i % days) + 1)}`;
          const hour = 6 + (i % 15);
          app.graph.addEvent({ subject: 'Vorgang ' + i, isReminderOn: false, start: { dateTime: `${day}T${two(hour)}:${i % 2 ? '30' : '00'}:00`, timeZone: 'Europe/Berlin' }, end: { dateTime: `${day}T${two(hour + 1)}:${i % 2 ? '45' : '00'}:00`, timeZone: 'Europe/Berlin' } });
        }
      // Otherwise only the near weeks are read again.
      for (const c of app.model.all('calendars')) await app.model.change('calendars', c.key, (x) => ({ ...x, dirty: true }));
      await app.sync();
    });
    await page.keyboard.press('2');
    await page.click('[data-mode=month]');
    await page.waitForFunction(() => window.briefhafen.app.shown('calendar').length > 3000 && !document.querySelector('.cal-lacking p'));
    // From pressing until everything is laid out. The best of three rounds, other work on the machine slows down some.
    const times = await page.evaluate(async () => {
      const out = {};
      for (const mode of ['month', 'week', 'day', 'list']) {
        document.querySelector(`[data-mode=${mode}]`).click();
        const rounds = [];
        for (let round = 0; round < 3; round++) {
          const pieces = [];
          for (const label of ['Zurück', 'Vor', 'Vor', 'Zurück']) {
            await new Promise((ok) => setTimeout(ok, 30));
            // Something changed since, so nothing is remembered from before.
            const { app } = window.briefhafen;
            const e = app.model.all('events')[round];
            await app.model.commit({ events: { put: [{ ...e, title: e.title + '.' }] } });
            const t = performance.now();
            document.querySelector(`#calendar [aria-label=${label}]`).click();
            void document.querySelector('.cal-body').scrollHeight;
            pieces.push(performance.now() - t);
          }
          rounds.push(Math.max(...pieces));
        }
        out[mode] = Math.round(Math.min(...rounds));
      }
      return out;
    });
    console.log(`${name}: Blättern mit 1.000 Terminen im Monat, längster Schritt der besten Runde: ${Object.entries(times).map(([k, v]) => k + ' ' + v + ' ms').join(', ')}`);
    // The list puts all of them into the page at once, four weeks of them.
    assert.ok(times.month < 150 && times.week < 150 && times.day < 150 && times.list < 400, JSON.stringify(times));
    await page.click('[data-mode=month]');
    await shot(page, 'tausend');
    await page.click('[data-mode=week]');
    await shot(page, 'tausend-woche');
    // Nobody gets lost: what does not fit is counted.
    const n = await page.evaluate(() => [...document.querySelectorAll('.day[data-day="2026-12-22"] .day-hours > :is(.event, .more-events)')].reduce((n, e) => n + (e.className === 'more-events' ? Number(e.textContent.slice(1)) : 1), 0));
    const all = await model(page, (app) => app.shown('calendar').filter((e) => !e.allDay && e.start >= new Date('2026-12-22T00:00').getTime() && e.start < new Date('2026-12-23T00:00').getTime() && e.type !== 'master').length);
    assert.equal(n, all);
    await page.context().close();
  });

  await step('20.000 Nachrichten', async () => {
    const page = await trial();
    const built = await page.evaluate(async () => {
      const { app } = window.briefhafen;
      const people = Array.from({ length: 60 }, (_, i) => ({ name: 'Person ' + i, address: 'p' + i + '@viele.example' }));
      const put = Array.from({ length: 20000 }, (_, i) => ({ key: 'viel|' + i, account: 'viel', id: String(i), folder: 'alles', conversation: 'c' + (i % 5 ? i : i - (i % 50)), mid: '', at: Date.now() - i * 37 * 6e4, subject: 'Betreff ' + i, from: people[i % 60], to: [people[1]], cc: [], read: i % 7 > 0, draft: false, flag: i % 40 ? '' : 'flagged', importance: 'normal', categories: [], files: i % 9 === 0, preview: 'Eine Zeile Vorschau für Nachricht ' + i + ', lang genug für die ganze Breite der Liste.' }));
      await app.model.commit({ accounts: { put: [{ key: 'viel', kind: 'file', name: 'Viel', address: '' }] }, folders: { put: [{ key: 'viel|alles', account: 'viel', id: 'alles', name: 'Alles', role: '', parent: '', unread: 0, total: 0, local: true }] }, messages: { put } });
      app.openFolder('viel|alles');
      await new Promise((ok) => setTimeout(ok, 600));
      // One changed message makes the whole list count again.
      const times = [];
      for (let i = 0; i < 7; i++) {
        await app.model.commit({ messages: { put: [{ ...put[i], read: !put[i].read }] } });
        const t = performance.now();
        app.list.render();
        times.push(performance.now() - t);
      }
      return times.sort((a, b) => a - b)[3];
    });
    const scrolled = await page.evaluate(async () => {
      const s = document.querySelector('.scroller');
      const at = (l, q) => +[...l].sort((a, b) => a - b)[Math.floor(l.length * q)].toFixed(1);
      let most = 0;
      // The best of three rounds: other work on the machine slows down some of them, slow code all.
      const rounds = [];
      for (let round = 0; round < 3; round++) {
        const pieces = [];
        for (let i = 0; i < 100; i++) {
          // One step per picture, as when somebody scrolls.
          await new Promise(requestAnimationFrame);
          s.scrollTop = i % 10 ? s.scrollTop + 190 : (i * 7919) % s.scrollHeight;
          const t = performance.now();
          s.dispatchEvent(new Event('scroll'));
          void s.offsetHeight;
          pieces.push(performance.now() - t);
          most = Math.max(most, document.querySelectorAll('.row').length);
        }
        rounds.push([at(pieces, 0.5), at(pieces, 0.95)]);
      }
      s.scrollTop = 0;
      const gaps = [];
      let last = await new Promise(requestAnimationFrame);
      for (let i = 0; i < 240; i++) {
        s.scrollTop += 60;
        const now = await new Promise(requestAnimationFrame);
        gaps.push(now - last);
        last = now;
      }
      return { zeichnen: rounds.sort((a, b) => a[1] - b[1])[0], rounds, bilder: [at(gaps, 0.5), at(gaps, 0.95), at(gaps, 0.99)], most };
    });
    console.log(`${name}: 20.000 Nachrichten. Neu ordnen ${built.toFixed(0)} ms. Beim Rollen je Bild neu zeichnen ${scrolled.zeichnen.join(' / ')} ms (Mitte / 95 %), Abstand der Bilder ${scrolled.bilder.join(' / ')} ms (Mitte / 95 % / 99 %), höchstens ${scrolled.most} Zeilen im Dokument. Alle Runden: ${scrolled.rounds.map((r) => r.join(' / ')).join(', ')}`);
    assert.ok(scrolled.most < 40);
    assert.ok(scrolled.zeichnen[1] < 16, 'Zeichnen passt in ein Bild');
    await page.locator('.rows').focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => /Betreff 199\d\d/.test(document.querySelector('.row.on')?.textContent));
    await page.context().close();
  });

  const quietSync = (page) => page.waitForFunction(() => {
    const { app } = window.briefhafen;
    return !document.querySelector('dialog') && !app.model.all('jobs').length && !app.engine(app.online()[0].key).running;
  });
  const clickText = (page, name) => page.getByRole('button', { name, exact: true }).last().click();
  const openNew = async (page, area) => {
    await page.click('#areas [data-area=' + area + ']');
    await page.locator('#folders .side-top button:visible,#' + area + ' .write-here:visible').first().click();
    await page.locator('dialog[open]').waitFor();
  };
  const lastDialog = (page) => page.locator('dialog[open]').last();
  const doneForm = async (page) => {
    await clickText(page, 'Speichern');
    await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 3000 });
    await quietSync(page);
  };
  await step('Ordner und Regeln', async () => {
    const page = await trial();
    const d = lastDialog(page);
    await page.click('[aria-label=Einstellungen]');
    await clickText(page, 'Ordner verwalten');
    await d.getByLabel('Ordnername').fill('Rechnungen 2027');
    await accessible(page, 'Ordner');
    await clickText(page, 'Speichern');
    const find = (name) => model(page, (a, n) => a.model.folders('probe').find((f) => f.name === n), name);
    await page.waitForFunction(() => window.briefhafen.app.model.folders('probe').some((f) => f.name === 'Rechnungen 2027'));
    const id = (await find('Rechnungen 2027')).id;
    await clickText(page, 'Ordner verwalten');
    await d.getByLabel('Aktion').selectOption('rename');
    await d.getByRole('combobox', { name: 'Ordner', exact: true }).selectOption(id);
    await d.getByLabel('Ordnername').fill('Belege');
    await clickText(page, 'Speichern');
    await page.waitForFunction(() => window.briefhafen.app.model.folders('probe').some((f) => f.name === 'Belege'));
    await clickText(page, 'Posteingangsregeln');
    await clickText(page, 'Neue Regel');
    await d.getByLabel('Name der Regel').fill('Quittungen sammeln');
    await d.getByLabel('Betreff enthält').fill('Quittung');
    await d.getByLabel('Verschieben nach').selectOption(id);
    await d.getByText('Als gelesen markieren').click();
    await accessible(page, 'Regel anlegen');
    await clickText(page, 'Regel aktivieren');
    await d.getByText('Quittungen sammeln', { exact: false }).waitFor();
    await shot(page, 'regeln');
    const deliver = () => model(page, (a) => {
      const m = a.graph.deliver({ subject: 'Neue Quittung' });
      return [m.parentFolderId, m.isRead];
    });
    assert.deepEqual(await deliver(), [id, true]);
    await clickText(page, 'Ausschalten');
    await clickText(page, 'Ausschalten');
    await d.getByText('Einschalten', { exact: true }).waitFor();
    assert.deepEqual(await deliver(), [await model(page, (a) => a.model.role('probe', 'inbox').id), false]);
    await clickText(page, 'Löschen');
    await clickText(page, 'Löschen');
    await d.getByText('Noch keine Regeln.').waitFor();
    await clickText(page, 'Schließen');
    await clickText(page, 'Ordner verwalten');
    await d.getByLabel('Aktion').selectOption('delete');
    await d.getByRole('combobox', { name: 'Ordner', exact: true }).selectOption(id);
    await clickText(page, 'Speichern');
    await clickText(page, 'Löschen');
    await d.getByText(/ist belegt/).waitFor();
    assert.ok(await find('Belege'));
    await page.context().close();
  });
  await step('Automatische Antworten', async () => {
    const page = await trial({ width: 390, height: 830, hasTouch: true });
    const d = lastDialog(page);
    await page.click('.open-side');
    await page.click('[aria-label=Einstellungen]');
    await clickText(page, 'Automatische Antworten');
    await d.getByRole('combobox', { name: 'Abwesenheit', exact: true }).selectOption('scheduled');
    await d.getByLabel('Beginn').fill('2026-12-23T09:00');
    await d.getByLabel('Ende', { exact: true }).fill('2026-12-23T08:00');
    await clickText(page, 'Speichern');
    await d.getByText(/nach Beginn/).waitFor();
    await d.getByLabel('Ende', { exact: true }).fill('2026-12-24T11:00');
    await d.getByLabel('Antwort innerhalb').fill('Abwesend <bis> morgen.');
    await d.getByLabel('Externe Empfänger').selectOption('contactsOnly');
    await d.getByLabel('Antwort nach außen').fill('Bitte später schreiben.');
    await fits(page, 'Automatische Antworten');
    await accessible(page, 'Automatische Antworten');
    await clickText(page, 'Speichern');
    await clickText(page, 'Abbrechen');
    await clickText(page, 'Speichern');
    await clickText(page, 'Aktivieren');
    await says(page, 'Automatische Antworten gespeichert.');
    await clickText(page, 'Automatische Antworten');
    assert.equal(await d.getByLabel('Beginn').inputValue(), '2026-12-23T09:00');
    assert.equal(await d.getByLabel('Antwort innerhalb').inputValue(), 'Abwesend <bis> morgen.');
    assert.equal(await d.getByLabel('Externe Empfänger').inputValue(), 'contactsOnly');
    await d.getByRole('combobox', { name: 'Abwesenheit', exact: true }).selectOption('disabled');
    await clickText(page, 'Speichern');
    await d.getByText('Ordner verwalten').waitFor();
    await page.context().close();
  });
  await step('Privates Konto mit Hinweis auf unbestätigte Zustellung', async () => {
    const o = await office();
    o.personal = true;
    const page = await o.page();
    page.setDefaultTimeout(5000);
    await o.connect(page);
    await page.click('[aria-label=Einstellungen]');
    assert.equal(await lastDialog(page).getByText('Freigegebenes Postfach öffnen').count(), 0);
    await clickText(page, 'Fertig');
    await letter(page, { to: 'ole@werft.example', subject: 'Testnachricht', text: 'Bitte bestätigen.' });
    await press(page);
    await lastDialog(page).getByText(/Zustellung mit privaten/).waitFor();
    await clickText(page, 'Abbrechen');
    assert.equal(o.sent().length, 0);
    await press(page);
    await clickText(page, 'Senden');
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await o.tick(10001);
    await model(page, (a) => a.sync(true));
    await says(page, 'Die Zustellung ist damit noch nicht bestätigt.');
    assert.equal(o.sent().length, 1);
    await o.close();
  });
  await step('Im Postfach sichern, erneut bearbeiten und erst danach senden', async () => {
    const o = await office({ keep: name === 'webkit' });
    const page = await o.page();
    page.setDefaultTimeout(5000);
    await o.connect(page);
    await letter(page, { subject: 'Angefangen', text: 'Vom Büro.' });
    await page.setInputFiles('#c-files', { name: 'liste.txt', mimeType: 'text/plain', buffer: Buffer.from('Inhalt') });
    await clickText(page, 'Im Postfach sichern');
    await clickText(page, 'Abbrechen');
    assert.ok(!o.mail.mira.all().some((m) => m.subject === 'Angefangen'));
    await page.setViewportSize({ width: 320, height: 640 });
    await fits(page, 'Entwurf auf dem Telefon');
    await clickText(page, 'Im Postfach sichern');
    await fits(page, 'Entwurf im Postfach bestätigen');
    await accessible(page, 'Entwurf im Postfach bestätigen');
    await clickText(page, 'Im Postfach sichern');
    await says(page, 'Im Postfach gesichert.');
    await page.setViewportSize({ width: 1440, height: 900 });
    const there = o.mail.mira.all().find((m) => m.subject === 'Angefangen');
    assert.ok(there.isDraft);
    assert.equal(there.attachments[0].name, 'liste.txt');
    assert.deepEqual(await drafts(page), []);
    await row(page, 'Angefangen').dblclick();
    await editor(page).waitFor();
    assert.match(await editor(page).innerText(), /Vom Büro/);
    await page.fill('#c-to', 'ole@werft.example');
    await page.fill('#c-subject', 'Zu Hause');
    await clickText(page, 'Im Postfach sichern');
    await shot(page, 'entwurf-postfach');
    await clickText(page, 'Im Postfach sichern');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await row(page, 'Zu Hause').waitFor();
    assert.equal(there.subject, 'Zu Hause');
    assert.equal(there.toRecipients[0].emailAddress.address, 'ole@werft.example');
    assert.equal(there.attachments.length, 1);
    assert.equal(o.sent().length, 0);
    await row(page, 'Zu Hause').dblclick();
    await editor(page).waitFor();
    await post(o, page);
    assert.equal(o.sent().length, 1);
    assert.equal(o.sent()[0].attachments[0].name, 'liste.txt');
    await o.close();
  });
  await step('Freigegebenes Postfach öffnen, gesondert senden und wieder entfernen', async () => {
    const o = await office();
    o.team = createGraph({ now: () => o.at, tokens: (token) => o.live.get(token) === 'mira',
      user: { id: 'team', displayName: 'Hafenbüro', mail: 'team@hafen.example', userPrincipalName: 'team@hafen.example' } });
    o.team.deliver({ subject: 'Schlüssel für das Büro', from: recipient('ole@werft.example', 'Ole'),
      body: { contentType: 'html', content: '<p>Nur für das Team</p>' } });
    const page = await o.page();
    page.setDefaultTimeout(7500);
    await o.connect(page);
    await page.click('[aria-label=Einstellungen]');
    await clickText(page, 'Freigegebenes Postfach öffnen');
    const d = lastDialog(page);
    await d.getByLabel('Adresse des freigegebenen Postfachs').fill('mira@hafen.example');
    await clickText(page, 'Weiter zu Microsoft');
    await d.getByText('Diese Adresse ist bereits geöffnet.').waitFor();
    await d.getByLabel('Adresse des freigegebenen Postfachs').fill('Team@hafen.example');
    await d.getByLabel('Anzeigename').fill('Hafenbüro');
    await accessible(page, 'Freigegebenes Postfach');
    const back = page.waitForResponse(/\/token$/);
    await clickText(page, 'Weiter zu Microsoft');
    await back;
    await o.synced(page);
    await page.locator('section[aria-label="Hafenbüro"] .folder', { hasText: 'Posteingang' }).click();
    await read(page, 'Schlüssel für das Büro');
    assert.equal(await row(page, 'Planken für den Steg').count(), 0);
    assert.equal(await model(page, (a) => a.online().filter((x) => a.linked(x)).length), 2);
    assert.equal(await model(page, (a) => a.offered(a.online().find((x) => x.sharedBy)).length), 0);
    await letter(page, { to: 'ole@werft.example', subject: 'Post vom Büro', text: 'Ist angekommen.' });
    assert.match(await page.locator('#c-from').evaluate((e) => e.selectedOptions[0].textContent), /team@hafen[.]example/);
    await page.setInputFiles('#c-files', { name: 'liste.txt', mimeType: 'text/plain', buffer: Buffer.from('Inhalt') });
    await clickText(page, 'Im Postfach sichern');
    await d.getByText(/Andere Personen mit Zugriff/).waitFor();
    await clickText(page, 'Im Postfach sichern');
    await row(page, 'Post vom Büro').dblclick();
    await editor(page).waitFor();
    assert.ok(o.team.all().some((m) => m.subject === 'Post vom Büro' && m.isDraft));
    assert.ok(!o.mail.mira.all().some((m) => m.subject === 'Post vom Büro'));
    await press(page);
    await d.getByText(/Als Absender ist/).waitFor();
    await clickText(page, 'Abbrechen');
    assert.equal(o.team.outbound.length, 0);
    await press(page);
    await d.getByRole('button', { name: 'Senden', exact: true }).click();
    await says(page, 'Wird in 10 Sekunden gesendet.');
    await o.tick(10001);
    await model(page, (a) => a.sync(true));
    assert.equal(o.team.outbound.length, 1);
    assert.equal(o.team.outbound[0].from.emailAddress.address, 'team@hafen.example');
    assert.equal(o.team.outbound[0].attachments[0].name, 'liste.txt');
    assert.equal(o.sent().length, 0);
    await page.click('[aria-label=Einstellungen]');
    await clickText(page, 'Mira Falk entfernen');
    await d.getByText(/Separat geöffnet bleiben team@hafen[.]example/).waitFor();
    await clickText(page, 'Abbrechen');
    await clickText(page, 'Hafenbüro entfernen');
    await clickText(page, 'Entfernen');
    await page.waitForFunction(() => window.briefhafen.app.online().length === 1);
    assert.equal(await model(page, (a) => a.online()[0].address), 'mira@hafen.example');
    assert.equal(await model(page, (a) => a.linked(a.online()[0])), true);
    assert.ok(o.team.all().some((m) => m.subject === 'Schlüssel für das Büro'));
    await o.close();
  });
  await step('Wiedervorlage per Mailmenü, Uhrzeit, Ändern, Schlummern und Öffnen', async () => {
    const page = await trial();
    await read(page, 'Angebot 118');
    await page.locator('.mail.open .more').first().click();
    await page.click('.menu >> text=Wiedervorlage');
    const d = lastDialog(page);
    await d.getByLabel('Erinnern am').fill('2026-12-22T10:39');
    await clickText(page, 'Speichern');
    await d.locator('.dialog-error').getByText(/Zukunft/).waitFor();
    await clickText(page, 'Morgen um 9');
    assert.equal(await d.getByLabel('Erinnern am').inputValue(), '2026-12-23T09:00');
    await accessible(page, 'Wiedervorlage');
    await clickText(page, 'Speichern');
    await row(page, 'Angebot 118').locator('[title="Wiedervorlage"]').waitFor();
    await page.click('[aria-label=Einstellungen]');
    await clickText(page, 'Wiedervorlagen');
    await d.getByText('Angebot 118', { exact: false }).waitFor();
    await clickText(page, 'Ändern');
    await d.getByLabel('Erinnern am').fill('2026-12-22T10:45');
    await clickText(page, 'Speichern');
    await d.locator('.due-item').getByText(/10:45/).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.clock.setFixedTime(new Date('2026-12-22T10:46:00'));
    await model(page, (a) => a.paint());
    await page.waitForSelector('.reminder >> text=Angebot 118');
    await clickText(page, 'Fällige Erinnerungen ansehen');
    await clickText(page, 'Schlummern');
    await page.waitForSelector('.reminder', { state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.clock.setFixedTime(new Date('2026-12-22T10:56:01'));
    await model(page, (a) => a.paint());
    await clickText(page, 'Fällige Erinnerungen ansehen');
    await clickText(page, 'Öffnen');
    await page.waitForSelector('.subject-line h2 >> text=Angebot 118');
    await clickText(page, 'Fällige Erinnerungen ansehen');
    await clickText(page, 'Wegnehmen');
    await page.waitForSelector('.reminder', { state: 'hidden' });
    assert.equal(await model(page, (a) => a.remind.planned().length), 0);
    await page.context().close();
  });
  await step('Kategorien im Posteingang', async () => {
    const page = await trial();
    await read(page, 'Angebot 118');
    await page.locator('.mail.open .more').first().click();
    await page.click('.menu >> text=Kategorien');
    await lastDialog(page).getByLabel('Hinzufügen').fill('Verein, Bestellung');
    await clickText(page, 'Speichern');
    await page.waitForSelector('.mail.open .mail-tags >> text=Verein');
    await page.waitForFunction(() => window.briefhafen.app.graph.all().some((m) => m.categories.includes('Bestellung')));
    await page.context().close();
  });
  await step('Freie Zeit mit Gast und Raum ohne Einladung prüfen', async () => {
    const page = await trial();
    await openNew(page, 'calendar');
    const d = lastDialog(page);
    await d.getByLabel('Titel').fill('Vertraulich');
    await d.getByLabel('Beginn', { exact: true }).fill('2027-01-26T10:00');
    const until = d.locator('input[type=datetime-local]').nth(1);
    await until.fill('2027-01-26T10:50');
    await d.getByLabel('Teilnehmende').fill('bo@verein.example');
    await d.getByText('Optionale Gäste und Räume').click();
    await d.getByLabel('Raum oder Gerät').fill('kai@verein.example');
    const panel = d.locator('.free-busy');
    assert.equal(await panel.textContent(), '');
    await clickText(page, 'Frei/Gebucht prüfen');
    await page.waitForFunction(() => document.querySelector('.free-busy')?.textContent && !document.querySelector('.free-busy').textContent.includes('abgefragt'), null, { timeout: 3000 });
    assert.match(await panel.textContent(), /kai@verein[.]example/);
    assert.doesNotMatch(await d.locator('.send-note').textContent(), /false|null/);
    assert.equal(await panel.getByText('Beschäftigt', { exact: true }).count(), 2);
    await accessible(page, 'Freie Zeit');
    await shot(page, 'freie-zeit');
    await clickText(page, '10:30 Uhr');
    assert.equal(await d.getByLabel('Beginn', { exact: true }).inputValue(), '2027-01-26T10:30');
    assert.equal(await until.inputValue(), '2027-01-26T11:20');
    assert.equal(await panel.textContent(), '');
    await clickText(page, 'Frei/Gebucht prüfen');
    await panel.getByText('kai@verein.example').waitFor();
    assert.match(await panel.textContent(), /Alle sind frei/);
    await page.setViewportSize({ width: 320, height: 640 });
    await fits(page, 'Freie Zeit auf dem Telefon');
    await d.getByLabel('Teilnehmende').fill('falsch');
    assert.equal(await panel.textContent(), '');
    await clickText(page, 'Frei/Gebucht prüfen');
    await panel.getByText(/Adressen/).waitFor();
    assert.equal(await model(page, (a) => a.graph.mailed.length), 0);
    assert.equal(await model(page, (a) => a.model.all('jobs').length), 0);
    await page.context().close();
  });
  const chooseExchange = async (page, button, name, text) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), clickText(page, button)]);
    await chooser.setFiles({ name, mimeType: name.endsWith('.ics') ? 'text/calendar' : 'text/vcard', buffer: Buffer.from(text) });
  };
  const downloaded = async (page, filename) => {
    const [file] = await Promise.all([page.waitForEvent('download'), clickText(page, 'Herunterladen')]);
    assert.equal(file.suggestedFilename(), filename);
    return readFileSync(await file.path(), 'utf8');
  };
  await step('Dateiaustausch – Termine ohne Einladung', async () => {
    const page = await trial();
    const d = lastDialog(page);
    const source = ['BEGIN:VCALENDAR','VERSION:2.0','METHOD:REQUEST','BEGIN:VEVENT','SUMMARY:Treffen auf der Fähre','LOCATION:Ostsee','DTSTART:20261223T121500Z','DTEND:20261223T130000Z','ATTENDEE:mailto:ole@example.org','CLASS:PRIVATE','DESCRIPTION:Erste\\nZweite','END:VEVENT','BEGIN:VEVENT','DTSTART:20261223T120000Z','RRULE:FREQ=DAILY','END:VEVENT','END:VCALENDAR'].join('\r\n');
    await page.click('#areas [data-area=calendar]');
    await chooseExchange(page, 'ICS-Datei öffnen', 'besuch.ics', source);
    await d.getByText('Termin auswählen').waitFor();
    assert.match(await d.textContent(), /1 ausgelassen/);
    await clickText(page, 'Vorschau');
    await d.getByText('Termin aus ICS').waitFor();
    assert.equal(await d.getByLabel('Titel').inputValue(), 'Treffen auf der Fähre');
    assert.equal(await d.getByLabel('Beginn', { exact: true }).inputValue(), '2026-12-23T13:15');
    assert.equal(await d.getByLabel('Teilnehmende').inputValue(), '');
    assert.ok(await d.getByLabel('Privater Termin').isChecked());
    assert.equal(await d.getByLabel('Beschreibung').inputValue(), 'Erste\nZweite');
    await accessible(page, 'Termin aus ICS');
    await shot(page, 'termin-import');
    await clickText(page, 'Abbrechen');
    assert.equal(await model(page, a => a.shown('calendar').some(t => t.title === 'Treffen auf der Fähre')), false);
    await chooseExchange(page, 'ICS-Datei öffnen', 'besuch.ics', source);
    await clickText(page, 'Vorschau');
    await doneForm(page);
    await page.waitForSelector('#calendar .card h2 >> text=Treffen auf der Fähre');
    await clickText(page, 'Termin als ICS');
    const ics = await downloaded(page, 'termin.ics');
    assert.match(ics, /DTSTART:20261223T121500Z/);
    assert.doesNotMatch(ics, /ATTENDEE|example|DESCRIPTION|RRULE/);
    assert.equal(await model(page, a => a.graph.mailed.length), 0);
    assert.deepEqual(page.outside, []);
    await page.context().close();
  });
  await step('Dateiaustausch – Visitenkarte als Anhang und Datei', async () => {
    const page = await trial({ width: 390, height: 844 });
    const d = lastDialog(page);
    const source = ['BEGIN:VCARD','VERSION:3.0','FN:Hanna Meer','N:Meer;Hanna;;;','EMAIL:hanna@amt.example','TEL;TYPE=cell:+491234','TEL;TYPE=HOME:0555111','NOTE:Intern','PHOTO;VALUE=URI:https://bilder.example/privat','END:VCARD'].join('\r\n');
    await deliver(page, htmlMail('Besuch an Bord', '<p>Neue Kontaktperson</p>', { attachments: [{ name: 'Kontakt.vcf', contentType: 'text/vcard', contentBytes: Buffer.from(source).toString('base64') }] }));
    await read(page, 'Besuch an Bord');
    await fits(page, 'Visitenkarte in Mail');
    await clickText(page, 'vCard ansehen');
    await d.getByText('Kontakt aus vCard').waitFor();
    assert.equal(await d.getByLabel('E-Mail-Adressen').inputValue(), 'hanna@amt.example');
    await page.setViewportSize({ width: 320, height: 640 });
    await fits(page, 'Kontakt übernehmen');
    await accessible(page, 'Kontakt übernehmen');
    await doneForm(page);
    await page.waitForSelector('#contacts .card h2 >> text=Hanna Meer');
    await clickText(page, 'vCard sichern');
    const minimal = await downloaded(page, 'kontakt.vcf');
    assert.match(minimal, /Hanna Meer/);
    assert.doesNotMatch(minimal, /Intern|0555111|PHOTO|bilder/);
    await clickText(page, 'vCard sichern');
    await d.getByRole('checkbox').check();
    await fits(page, 'vCard sichern');
    await shot(page, 'kontakt-export');
    const all = await downloaded(page, 'kontakt.vcf');
    assert.match(all, /Intern/);
    assert.match(all, /0555111/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await chooseExchange(page, 'vCard öffnen', 'nochmal.vcf', all);
    await clickText(page, 'Speichern');
    await d.getByText('Adresse bereits vorhanden').waitFor();
    await clickText(page, 'Abbrechen');
    await clickText(page, 'Abbrechen');
    assert.equal(await model(page, a => a.shown('contacts').filter(c => c.name === 'Hanna Meer').length), 1);
    assert.deepEqual(page.outside, []);
    await page.context().close();
  });
  await step('Dateiaustausch – Aufgabe mit stabiler Kennung', async () => {
    const page = await trial();
    const d = lastDialog(page);
    await openNew(page, 'tasks');
    await d.getByLabel('Aufgabe', { exact: true }).fill('Vertrag prüfen');
    await d.getByLabel('Beschreibung').fill('Interne Angaben');
    await d.getByLabel('Fällig am').fill('2026-12-28');
    await doneForm(page);
    await clickText(page, 'Aufgabe als Datei');
    await accessible(page, 'Aufgabe übergeben');
    const basic = JSON.parse(await downloaded(page, 'aufgabe.json'));
    assert.equal(basic.format, 'arbeitsschritte/1');
    assert.equal(basic.tasks[0].title, 'Vertrag prüfen');
    assert.equal(basic.tasks[0].notes, undefined);
    await clickText(page, 'Erledigt');
    await quietSync(page);
    await clickText(page, 'Aufgabe als Datei');
    await d.getByRole('checkbox').check();
    const finished = JSON.parse(await downloaded(page, 'aufgabe.json')).tasks[0];
    assert.equal(finished.id, basic.tasks[0].id);
    assert.equal(finished.done, true);
    assert.equal(finished.notes, 'Interne Angaben');
    assert.equal(finished.due, '2026-12-28');
    await page.context().close();
  });
  await step('Termin anlegen, Gäste, ändern und absagen', async () => {
    const page = await trial();
    await openNew(page, 'calendar');
    const d = lastDialog(page);
    await d.getByLabel('Titel').fill('Neuer Steg');
    await d.getByLabel('Ort', { exact: true }).fill('Werft');
    await d.getByLabel('Teilnehmende').fill('bo@verein.example');
    await d.getByLabel('Beschreibung').fill('Bitte Plan mitbringen.');
    assert.match(await d.locator('.send-note').textContent(), /bo@verein\.example/);
    await accessible(page, 'Termin anlegen');
    await shot(page, 'einladung');
    await page.keyboard.press('Escape');
    await clickText(page, 'Abbrechen');
    assert.equal(await d.getByLabel('Titel').inputValue(), 'Neuer Steg');
    await clickText(page, 'Speichern');
    assert.equal(await model(page, (a) => a.graph.mailed.length), 0);
    await clickText(page, 'Speichern und senden');
    await quietSync(page);
    await page.waitForSelector('#calendar .card h2 >> text=Neuer Steg');
    assert.equal(await model(page, (a) => a.graph.mailed.length), 1);
    await page.click('[data-command=editEvent]');
    await d.getByLabel('Titel').fill('Neuer Kai');
    await clickText(page, 'Speichern');
    await clickText(page, 'Speichern und senden');
    await quietSync(page);
    await page.waitForSelector('#calendar .card h2 >> text=Neuer Kai');
    assert.equal(await model(page, (a) => a.graph.mailed.length), 2);
    await page.click('[data-command=deleteEvent]');
    assert.match(await d.textContent(), /bo@verein\.example/);
    await clickText(page, 'Absagen und senden');
    await quietSync(page);
    assert.equal(await model(page, (a) => a.graph.mailed.length), 3);
    await entry(page, 'Neuer Kai').waitFor({ state: 'detached' });
    await page.context().close();
  });
  await step('Terminserie und Antwort aus der Post', async () => {
    const page = await trial();
    await openNew(page, 'calendar');
    const d = lastDialog(page);
    await d.getByLabel('Titel').fill('Wöchentlich am Kai');
    await d.getByLabel('Wiederholung').selectOption('weekly');
    await d.getByLabel('Ende der Serie').selectOption('numbered');
    await d.getByLabel('Anzahl der Termine').fill('3');
    await doneForm(page);
    assert.equal(await model(page, (a) => a.shown('calendar').filter((e) => e.master && e.title === 'Wöchentlich am Kai').length), 3);
    await entry(page, 'Wöchentlich am Kai').click();
    await page.click('[data-command=editEvent]');
    await clickText(page, 'Nur dieser Termin');
    await d.getByLabel('Titel').fill('Nur am Dienstag');
    await doneForm(page);
    assert.equal(await model(page, (a) => a.shown('calendar').filter((e) => e.master && e.title === 'Wöchentlich am Kai').length), 2);
    await page.click('[data-area=mail].area');
    await page.fill('#list input[type=search]', 'Abnahme Steg');
    await read(page, 'Abnahme Steg 4');
    await page.locator('.invitation').getByRole('button', { name: 'Einladung beantworten' }).click();
    await d.getByLabel('Deine Antwort').selectOption('tentative');
    assert.match(await d.textContent(), /selma@hafen\.example/);
    await clickText(page, 'Antwort bestätigen');
    await quietSync(page);
    assert.equal(await model(page, (a) => a.graph.mailed.length), 1);
    assert.equal(await model(page, (a) => a.shown('calendar').find((e) => e.title === 'Abnahme Steg 4').answer), 'tentative');
    await page.context().close();
  });
  await step('Adressbuch und Schreiben', async () => {
    const page = await trial();
    await openNew(page, 'contacts');
    const d = lastDialog(page);
    await d.getByLabel('Vorname').first().fill('Ada');
    await d.getByLabel('Nachname', { exact: true }).fill('Test');
    await d.getByLabel('E-Mail-Adressen').fill('ada@hafen.example');
    await d.getByLabel('Firma').fill('Sonderwerft');
    await accessible(page, 'Kontakt anlegen');
    await doneForm(page);
    await page.waitForSelector('#contacts .card >> text=Ada Test');
    await page.fill('#contacts input[type=search]', 'Sonderwerft');
    assert.equal(await page.locator('#contacts .record-row').count(), 1);
    await page.click('[data-command=editcontacts]');
    await d.getByLabel('Mobil').fill('0123');
    await doneForm(page);
    assert.match(await page.locator('#contacts .card').textContent(), /0123/);
    await accessible(page, 'Adressbuch');
    await shot(page, 'kontakte');
    await clickText(page, 'ada@hafen.example');
    await page.waitForSelector('#compose .chip >> text=Ada Test');
    await page.click('#compose .chip button');
    await page.fill('#c-to', 'Sonderwerft');
    await page.waitForSelector('.hits [role=option] >> text=Ada Test');
    await page.context().close();
  });
  await step('Aufgaben und Klingeln', async () => {
    const page = await trial();
    await openNew(page, 'tasks');
    const d = lastDialog(page);
    await d.getByLabel('Aufgabe', { exact: true }).fill('Abholung');
    await d.getByLabel('Fällig am').fill('2026-12-24');
    await d.getByLabel('Erinnern am').fill('2026-12-22T10:39');
    await accessible(page, 'Aufgabe anlegen');
    await doneForm(page);
    await page.waitForSelector('#tasks .card >> text=Abholung');
    await page.waitForSelector('.reminder >> text=Abholung');
    await clickText(page, 'Fällige Erinnerungen ansehen');
    await clickText(page, 'Schlummern');
    await page.waitForSelector('.reminder', { state: 'hidden' });
    await clickText(page, 'Schließen');
    await quietSync(page);
    assert.equal(await model(page, (a) => a.shown('tasks').find((t) => t.title === 'Abholung').remind), NOW.getTime() + 6e5);
    await clickText(page, 'Erledigt');
    await quietSync(page);
    assert.ok(await model(page, (a) => a.shown('tasks').find((t) => t.title === 'Abholung').done));
    await page.locator('#tasks .record-row', { hasText: 'Genehmigung' }).click();
    await page.waitForSelector('#tasks .task-details >> text=Gebühr bar mitnehmen');
    await accessible(page, 'Aufgaben');
    await shot(page, 'aufgaben');
    await page.context().close();
  });
  await step('Kurznotiz und OneNote', async () => {
    const page = await trial();
    await openNew(page, 'notes');
    const d = lastDialog(page);
    await d.getByLabel('Titel').fill('Liste am Tor');
    await d.getByLabel('Notiz', { exact: true }).fill('Licht aus');
    await doneForm(page);
    await page.waitForSelector('#notes .card >> text=Licht aus');
    await page.click('[data-command=editnotes]');
    await d.getByRole('textbox', { name: 'Notiz', exact: true }).fill('Licht an');
    await doneForm(page);
    await page.waitForSelector('#notes .card >> text=Licht an');
    await page.click('[data-command=deletenotes]');
    await lastDialog(page).getByRole('button', { name: 'Löschen', exact: true }).click();
    await says(page, 'Notiz zum Löschen vorgemerkt');
    await quietSync(page);
    assert.equal(await model(page, (a) => a.shown('notes').some((n) => n.title === 'Liste am Tor')), false);
    await page.locator('#notes .record-row', { hasText: 'Packliste' }).click();
    await page.frameLocator('#notes iframe').getByText('Fahrkarte').waitFor();
    await accessible(page, 'Notizen');
    assert.equal(await model(page, (a) => a.model.all('onenote').length), 0);
    await clickText(page, 'OneNote');
    await clickText(page, 'Seeschwalbe');
    await clickText(page, 'Winterarbeit');
    await page.frameLocator('.notebook iframe').getByText('Ruderlager bestellen', { exact: false }).waitFor();
    await accessible(page, 'OneNote');
    await shot(page, 'onenote');
    assert.deepEqual(page.outside, []);
    await page.context().close();
  });
  await step('Bereiche am Telefon', async () => {
    const page = await trial({ width: 360, height: 740, colorScheme: 'dark', hasTouch: true });
    for (const area of ['calendar', 'contacts', 'tasks', 'notes']) {
      await openNew(page, area);
      await fits(page, area + ' Formular');
      await accessible(page, area + ' dunkel');
      await page.keyboard.press('Escape');
      if (area === 'calendar') continue;
      await page.locator('#' + area + ' .record-row').first().tap();
      await page.locator('#' + area + ' .card').waitFor();
      await fits(page, area + ' Karte');
      await accessible(page, area + ' Karte dunkel');
      await clickText(page, 'Zurück zur Liste');
      await page.locator('#' + area + ' .record-list').waitFor();
    }
    await page.context().close();
  });
  await step('Geplant senden und zurückholen', async () => {
    const page = await trial();
    await letter(page, { to: 'zeit@werft.example', subject: 'Morgen', text: 'Später' });
    await clickText(page, 'Später senden');
    await lastDialog(page).getByLabel('Datum und Uhrzeit').fill('2026-12-23T09:00');
    await clickText(page, 'Versand planen');
    await says(page, 'Versand geplant');
    await model(page, (a) => a.sync());
    assert.equal(await model(page, (a) => a.graph.outbound.length), 0);
    await clickText(page, 'Zurückholen');
    await editor(page).waitFor();
    assert.equal((await drafts(page)).length, 1);
    await page.context().close();
  });

  await step('Ausgelieferte Datei', async () => {
    const text = readFileSync(new URL('index.html', root), 'utf8');
    assert.ok(!text.includes('window.briefhafen') && !/https?:\/\/(cdn|fonts)/.test(text));
    const page = await open({ url: SHIPPED });
    assert.equal(await page.evaluate(() => typeof window.briefhafen), 'undefined');
    await page.click('text=Probierpostfach öffnen');
    await row(page, 'Angebot 118').waitFor();
    await read(page, 'Angebot 118');
    assert.deepEqual(page.outside, []);
    await page.context().close();
  });

  await protectionChecks({ step, open, office, model, letter, stored, row, editor, eml, accessible, fits, shot, HOME, TESTED, name });
  const version = browser.version();
  await browser.close();
  assert.deepEqual(errors, []);
  console.log(`${name} ${version}: ${done.join(', ')}`);
}

for (const name of (process.env.BROWSERS || 'chromium,firefox,webkit').split(',')) await check(name);
server.close();
