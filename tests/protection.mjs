// Play the real opt-in and recovery forms. All identities and mail are fictional.
import assert from 'node:assert/strict';

export async function protectionChecks({ step, open, office, model, letter, stored, row, editor, eml, accessible, fits, shot, HOME, TESTED, name }) {
  const pw = 'Nordkai 14 im Januar', second = 'Morgens um 7 im Hafen';
  const word = 'Westschleuse9472';
  const file = (id = word) => ({ name: id + '.eml', mimeType: 'message/rfc822', buffer: Buffer.from(eml(id, id)) });
  const button = (p, label) => p.getByRole('button', { name: label, exact: true }).last().click();
  const form = (p) => p.locator('dialog[open]:has(.privacy)').last();
  const password = (p) => form(p).locator('input[type=password]');
  const fields = async (p) => assert.deepEqual(await p.evaluate(() =>
    [...document.querySelectorAll('input, textarea, select, form')].filter(e => e.getAttribute('autocomplete') !== 'off').map(e => e.outerHTML.slice(0, 60))), []);
  const unlock = async (p, pass = pw, good = true) => {
    await password(p).fill(pass);
    await button(p, 'Entsperren');
    if (good) await p.waitForSelector('#start:not([hidden]), #work:not([hidden])');
    else await form(p).locator('.dialog-error', { hasText: 'stimmt nicht' }).waitFor();
  };
  const make = async (p, pass = pw, old = '') => {
    const inputs = password(p);
    if (old) await inputs.first().fill(old);
    await inputs.nth(-2).fill(pass);
    await inputs.last().fill(pass);
    await form(p).locator('input[type=checkbox]').check();
    await button(p, 'Ersatzschlüssel erstellen');
    return form(p).locator('code').textContent();
  };
  const confirm = async (p, change = false) => {
    await form(p).locator('input[type=checkbox]').check();
    await button(p, change ? 'Kennwort wechseln' : 'Schutz einschalten');
  };
  const snap = p => p.evaluate(async () => {
    const read = r => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
    const db = await read(indexedDB.open('briefhafen'));
    const rows = {};
    for (const t of db.objectStoreNames) rows[t] = await read(db.transaction(t).objectStore(t).getAll());
    db.close();
    const list = Object.entries(rows).filter(([t]) => t !== 'schutz').flatMap(([,items]) => items);
    return { version: db.version, size: list.length, head: rows.schutz?.length ?? 0,
      sealed: list.every(x => x.box instanceof Uint8Array && Object.keys(x).sort().join() === 'box,key'),
      data: JSON.stringify([rows, sessionStorage, localStorage], (k, v) => v instanceof Uint8Array || v instanceof ArrayBuffer ? new TextDecoder().decode(v) : v),
      local: Object.keys(localStorage), session: Object.keys(sessionStorage) };
  });
  const hidden = async (p) => {
    const x = await snap(p);
    assert.ok(x.size > 0 && x.sealed && x.head === 1);
    assert.doesNotMatch(x.data, /Westschleuse9472|@hafen\.example|Nordkai 14|Planken für den Steg|briefhafen.tokens|Morgens um 7|Eilig|Letztes Wort/);
    assert.equal(await p.title(), 'Briefhafen');
    return x;
  };

  await step('Kennwortschutz – Maildatei, Abbruch, Ersatzschlüssel, Kennwortwechsel und Aufheben', async () => {
    const p = await open({ url: TESTED });
    await p.setInputFiles('#files', file());
    await row(p, word).waitFor();
    await button(p, 'Nein');
    await p.waitForSelector('#protect-offer', { state: 'detached' });
    await p.reload();
    await row(p, word).waitFor();
    assert.equal(await p.locator('#protect-offer').count(), 0);
    const start = await snap(p);
    assert.equal(start.version, 2);
    assert.equal(start.sealed, false);
    assert.match(start.data, /Westschleuse9472/);
    await button(p, 'Einstellungen');
    await button(p, 'Kennwortschutz einrichten');
    await fields(p);
    await make(p);
    await button(p, 'Abbrechen');
    assert.deepEqual(await snap(p), start);
    await button(p, 'Kennwortschutz einrichten');
    const emergency = await make(p);
    assert.equal(emergency.length, 71);
    await button(p, 'Schutz einschalten');
    await form(p).locator('.dialog-error', { hasText: 'Bewahre zuerst' }).waitFor();
    assert.deepEqual(await snap(p), start);
    await confirm(p);
    await password(p).waitFor();
    await fields(p);
    await accessible(p, 'Kennwortschutz');
    await shot(p, 'gesperrt');
    assert.equal((await hidden(p)).size, start.size);
    await unlock(p, 'verwechselt', false);
    assert.equal(await p.locator('.row').count(), 0);
    await unlock(p, emergency);
    await row(p, word).waitFor();
    const original = async () => model(p, async app => new TextDecoder().decode((await app.body(app.model.all('messages')[0])).raw));
    assert.equal(await original(), file().buffer.toString());
    await button(p, 'Einstellungen');
    await button(p, 'Kennwort ändern');
    const newer = await make(p, second, pw);
    await confirm(p, true);
    await password(p).waitFor();
    await unlock(p, pw, false);
    await unlock(p, emergency, false);
    await unlock(p, second);
    await row(p, word).waitFor();
    await hidden(p);
    await button(p, 'Einstellungen');
    await button(p, 'Kennwortschutz aufheben');
    await password(p).fill(newer);
    await form(p).locator('input[type=checkbox]').check();
    await form(p).locator('footer button.danger').click();
    await p.waitForSelector('dialog', { state: 'detached' });
    await row(p, word).waitFor();
    assert.equal(await original(), file().buffer.toString());
    const end = await snap(p);
    assert.equal(end.version, 5);
    assert.equal(end.sealed, false);
    assert.equal(end.size, start.size);
    assert.equal(end.local.length, 0);
    assert.equal(await p.locator('#protect-offer').count(), 0);
    await p.context().close();
  });

  await step('Kennwortschutz – Anmeldung, Signatur, Anhang und die letzte Zeile eines Entwurfs', async () => {
    const o = await office({ keep: name === 'webkit' });
    const p = await o.page();
    await o.connect(p);
    await letter(p, { to: 'ole@werft.example', subject: word, text: 'Ein Anfang.' });
    await p.setInputFiles('#c-files', { name: word + '.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(word) });
    await p.locator('#compose .file').waitFor();
    await stored(p);
    // Older builds stored a native Blob. WebKit never supported that reliably in a private profile.
    if (name !== 'webkit') await model(p, async app => {
      const { model } = app;
      const [d] = model.all('drafts');
      await model.change('drafts', d.key, x => ({ ...x, files: x.files.map(f => ({ ...f, blob: new Blob([f.blob], { type: f.blob.type }) })) }));
    });
    await button(p, 'Einstellungen');
    await p.locator('dialog textarea').first().fill(word);
    await button(p, 'Kennwortschutz einrichten');
    const emergency = await make(p);
    await confirm(p);
    await password(p).waitFor();
    assert.ok((await hidden(p)).session.length >= 2);
    await unlock(p, emergency);
    await o.synced(p);
    await editor(p).waitFor();
    assert.equal(await model(p, app => app.model.setting('signature.' + app.online()[0].key)), word);
    const attachment = () => model(p, app => app.model.all('drafts')[0].files[0].blob.text());
    assert.equal(await attachment(), word);
    await editor(p).click();
    await p.keyboard.press('End');
    await p.keyboard.type(' Letztes Wort.');
    await p.evaluate(() => dispatchEvent(new Event('pagehide')));
    assert.ok((await hidden(p)).local.some(k => k.startsWith('briefhafen.gesichert.')));
    await p.reload();
    await unlock(p, emergency);
    await editor(p).waitFor();
    assert.match(await editor(p).innerText(), /Letztes Wort/);
    assert.equal(await attachment(), word);
    await p.click('#compose .shut');
    await p.locator('#compose .editor').waitFor({ state: 'detached' });
    await button(p, 'Einstellungen');
    await button(p, 'Jetzt sperren');
    await password(p).waitFor();
    await hidden(p);
    assert.equal(await p.locator('.row').count(), 0);
    await unlock(p, emergency);
    await o.synced(p);
    // Expired session. A trip to the mock identity provider also passes the local lock.
    o.dead = true;
    o.live.clear();
    await model(p, app => app.sync());
    await p.waitForSelector('.apart');
    o.dead = false;
    const back = o.connect(p);
    await password(p).waitFor();
    assert.equal(await p.evaluate(() => location.hash), '');
    await hidden(p);
    await unlock(p, emergency);
    await back;
    await hidden(p);
    assert.equal(o.sent().length, 0);
    await o.close();
  });

  await step('Kennwortschutz – Fehler mitten im Wechsel und blockierter Speicher', async () => {
    const p = await open({ url: HOME });
    await p.setInputFiles('#files', file());
    await row(p, word).waitFor();
    const before = await snap(p);
    await button(p, 'Einrichten');
    await make(p);
    await p.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'messages') throw Error('Simulierter Schreibfehler');
        return add.apply(this, args);
      };
    });
    await confirm(p);
    await p.waitForSelector('.suspended');
    assert.match(await p.locator('.suspended').innerText(), /abgebrochen/);
    assert.deepEqual(await snap(p), before, 'auch die schon geschriebenen Konten und Ordner wurden zurückgesetzt');
    await p.reload();
    await row(p, word).waitFor();
    await button(p, 'Einrichten');
    await make(p);
    await p.evaluate(() => new Promise(ok => {
      const r = indexedDB.open('briefhafen');
      r.onsuccess = () => { window.holder = r.result; ok(); };
    }));
    await confirm(p);
    await p.waitForSelector('.suspended');
    assert.match(await p.locator('.suspended').innerText(), /anderer Tab/);
    await p.evaluate(() => window.holder.close());
    assert.deepEqual(await snap(p), before, 'eine abgewiesene Umstellung läuft später nicht mehr an');
    await p.context().close();
  });


  const empty = async (p) => {
    await button(p, 'Kennwortschutz einrichten');
    const emergency = await make(p);
    await confirm(p);
    await unlock(p, emergency);
    await p.setInputFiles('#files', file());
    await row(p, word).waitFor();
    return emergency;
  };
  await step('Kennwortschutz – zwei Fenster und langsames Neuladen', async () => {
    const p = await open({ url: HOME });
    await p.setInputFiles('#files', file());
    await row(p, word).waitFor();
    const previous = await open({ url: HOME, context: p.context() });
    await row(previous, word).waitFor();
    await button(p, 'Einrichten');
    const emergency = await make(p);
    await confirm(p);
    await password(p).waitFor();
    await previous.waitForSelector('.suspended');
    assert.doesNotMatch(await previous.locator('body').innerText(), new RegExp(word));
    assert.equal(await model(previous, (app, value) => app.model.set('signature.test', value).then(() => false, () => true), word), true);
    await unlock(p, emergency);
    await previous.reload();
    await unlock(previous, emergency);
    await previous.setInputFiles('#files', file('Zweite'));
    await row(p, 'Zweite').waitFor();
    await hidden(p);
    await button(p, 'Einstellungen');
    let report;
    const observed = new Promise((ok, no) => {
      report = ok;
      setTimeout(() => no(Error('Sperre wurde nicht sichtbar')), 12000).unref();
    });
    await p.exposeFunction('lockedView', data => report(data));
    // Playwright waits for a pending navigation before resolving locators. Observe the old page itself.
    await p.evaluate(() => setTimeout(() => window.lockedView({
      text: document.body.innerText, visible: !!document.querySelector('.suspended')?.checkVisibility(),
      closed: window.briefhafen.app.model.store.closed,
    }), 3500));
    await p.route(HOME, route => new Promise(resolve => { p.release = () => resolve(route.fallback()); }), { times: 1 });
    await p.getByRole('button', { name: 'Jetzt sperren' }).click({ noWaitAfter: true });
    try {
      const state = await observed;
      assert.doesNotMatch(state.text, new RegExp(word));
      assert.ok(state.visible && state.closed);
    } finally { p.release?.(); }
    await previous.waitForSelector('dialog .privacy');
    await password(p).waitFor();
    await unlock(p, emergency);
    await button(p, 'Einstellungen');
    await button(p, 'Kennwort ändern');
    const spare = await make(p, second, emergency);
    await confirm(p, true);
    await previous.waitForSelector('.suspended');
    await previous.reload();
    await unlock(previous, emergency, false);
    await unlock(previous, spare);
    await row(previous, word).waitFor();
    await p.context().close();
  });

  await step('Kennwortschutz – bei Speicherfehlern keine ungeschützte Ausweichkopie', async () => {
    const p = await open({ url: HOME, width: 320, height: 696 });
    const emergency = await empty(p);
    await hidden(p);
    const denied = await p.context().newPage();
    await denied.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get: () => { throw new DOMException('gesperrt', 'SecurityError'); } }));
    await denied.goto(HOME);
    await denied.waitForSelector('.suspended');
    assert.match(await denied.locator('.suspended').innerText(), /geschützte Speicher/);
    assert.equal(await denied.locator('#ways').count(), 0);
    await denied.close();
    const breakOne = async (table) => p.evaluate(async (table) => {
      const read = r => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
      const db = await read(indexedDB.open('briefhafen'));
      const s = db.transaction(table, 'readwrite').objectStore(table);
      if (table === 'schutz') await read(s.clear());
      else {
        const [item] = await read(s.getAll());
        await read(s.put({ key: item.key }));
      }
      db.close();
    }, table);
    await breakOne('messages');
    await p.reload();
    await password(p).waitFor();
    await fits(p, 'Sperrbildschirm 320');
    await unlock(p, emergency);
    await p.waitForSelector('[data-notice=damage]');
    assert.equal(await model(p, app => app.model.all('accounts').length), 1);
    assert.equal(await model(p, app => app.model.set('foo', 'bar').then(() => false, () => true)), true);
    await breakOne('schutz');
    await p.reload();
    await p.waitForSelector('.suspended');
    assert.match(await p.locator('.suspended').innerText(), /Angaben zum Kennwortschutz/);
    assert.equal(await p.locator('#ways').count(), 0);
    await p.context().close();
  });

  await step('Kennwortschutz – bewusstes Zurücksetzen betrifft nur diese App', async () => {
    const p = await open({ url: HOME });
    await empty(p);
    await p.evaluate(() => localStorage.setItem('fremd', 'unberührt'));
    await p.reload();
    await button(p, 'Beides verloren?');
    await button(p, 'Abbrechen');
    await hidden(p);
    await button(p, 'Beides verloren?');
    await form(p).locator('input[type=checkbox]').check();
    await button(p, 'Alle lokalen Daten löschen');
    await p.waitForSelector('#start:not([hidden])');
    const after = await snap(p);
    assert.equal(after.size, 0);
    assert.deepEqual(after.local, ['fremd']);
    await empty(p);
    await button(p, 'Einstellungen');
    await button(p, 'Alles Örtliche löschen');
    await button(p, 'Alles löschen');
    await p.waitForSelector('#start:not([hidden])');
    assert.equal((await snap(p)).size, 0);
    assert.deepEqual((await snap(p)).local, ['fremd']);
    await p.context().close();
  });


  await step('Kennwortschutz – alle Tabellen, Versionsvergleich und gezieltes Entfernen', async () => {
    const p = await open({ url: HOME });
    await empty(p);
    const tables = ['accounts','folders','messages','bodies','drafts','ops','settings','calendars','events','contacts','lists','tasks','notes','onenote','jobs'];
    const expected = await model(p, async (app, { tables, word }) => {
      const { store } = app.model;
      const data = Object.fromEntries(tables.map(t => [t, { put: [{ key: t === 'accounts' ? word : word + '|' + t, account: word, title: word, revision: 1 }] }]));
      await store.write(data);
      for (const [t, { put }] of Object.entries(data)) {
        const [item] = put;
        const local = await store.get(t, item.key);
        if (local?.title !== word) throw Error(t);
        const edit = record => record.revision === 1 ? { ...record, revision: 2 } : undefined;
        if (!(await store.change(t, item.key, edit)) || await store.change(t, item.key, edit)) throw Error('Versionsvergleich ' + t);
      }
      return (await store.all('bodies')).length;
    }, { tables, word });
    assert.equal(expected, 2);
    await hidden(p);
    assert.deepEqual(await model(p, async (app, { tables, word }) => {
      const { store } = app.model;
      const gone = Object.fromEntries(tables.map(t => [t, t === 'bodies' ? { under: word + '|' } : { del: [t === 'accounts' ? word : word + '|' + t] }]));
      await store.write(gone);
      await store.write({ notes: { put: [{ key: word + '|zurück', account: word }] } });
      const remaining = await store.all('bodies');
      const leftovers = await Promise.all(tables.map(async t => (await store.all(t)).some(x => x.account === word)));
      return [remaining.length, new TextDecoder().decode(remaining[0].raw), leftovers.some(Boolean)];
    }, { tables, word }), [1, file().buffer.toString(), false]);
    await hidden(p);
    await p.context().close();
  });

}
