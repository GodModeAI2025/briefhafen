import { memoryStore } from '../src/core/store.js';
import { createModel } from '../src/core/model.js';
import { createActions } from '../src/core/actions.js';
import { createClient } from '../src/mail/graph.js';
import { createSync } from '../src/mail/sync.js';
import { createOutbox } from '../src/mail/outbox.js';
import { createGraph, probeFetch, recipient } from '../src/mail/probe.js';
import { createAreas, rulesOf } from '../src/mail/areas.js';
import { RIGHTS } from '../src/mail/login.js';
import { createChanges, one, shown } from '../src/core/jobs.js';
import { createReminders } from '../src/core/remind.js';

export const NOW = Date.parse('2026-12-22T12:00:00Z');
export const day = (n) => new Date(NOW - n * 864e5).toISOString().replace('.000Z', 'Z');
export { recipient };

export async function setup({ graph = createGraph({ now: () => NOW }), store = memoryStore() } = {}) {
  const model = createModel(store);
  await model.load();
  const account = { key: 'konto', kind: 'graph', address: 'mira@hafen.example', name: 'Mira Falk' };
  if (!model.get('accounts', 'konto')) await model.commit({ accounts: { put: [account] } });
  const notes = [];
  const waits = [];
  const token = { value: 'gut', renewed: 0 };
  const client = createClient({
    fetch: probeFetch(graph),
    token: async (force) => (force && token.renewed++, token.value),
    sleep: async (ms) => void waits.push(ms),
    now: () => NOW,
  });
  const options = { model, account, client, now: () => NOW, notify: (n) => notes.push(n) };
  const sync = createSync(options);
  const outbox = createOutbox({ ...options, sleep: async () => {} });
  const actions = createActions(model, { now: () => NOW });
  const run = (o) => sync.run({ outbox: outbox.run, ...o });
  const role = (name) => model.role('konto', name)?.id;
  const inFolder = (name) => model.all('messages').filter((m) => m.folder === role(name));
  const by = (subject) => model.all('messages').find((m) => m.subject === subject);
  return { graph, store, model, account, client, sync, outbox, actions, run, role, inFolder, by, notes, waits, token };
}
export const draft = (data) => ({
  key: crypto.randomUUID(),
  account: 'konto',
  kind: 'new',
  to: [{ name: '', address: 'ole@werft.example' }],
  cc: [],
  bcc: [],
  subject: 'Hallo',
  html: '<p>Text</p>',
  files: [],
  state: 'waiting',
  sendAt: 0,
  ...data,
});

// A mailbox with the areas beside the mail. clock.now moves by hand, tab() opens another tab on the same store.
export async function office({ on = ['calendar', 'contacts', 'tasks', 'notes'], assume, store = memoryStore(), clock = { now: NOW }, graph } = {}) {
  graph ||= createGraph({ now: () => clock.now, rights: Object.values(RIGHTS), assume });
  const tab = async (allowed = Object.keys(RIGHTS)) => {
    const model = createModel(store);
    await model.load();
    if (!model.get('accounts', 'konto')) await model.commit({ accounts: { put: [{ key: 'konto', kind: 'graph', address: 'mira@hafen.example', name: 'Mira Falk', areas: Object.fromEntries(on.map((a) => [a, { on: true }])) }] } });
    const account = model.get('accounts', 'konto');
    const said = [];
    const client = () => createClient({ fetch: probeFetch(graph), token: async () => 'gut', sleep: async () => {}, now: () => clock.now });
    const options = { model, account, client: client(), now: () => clock.now, notify: (n) => said.push(n) };
    const areas = createAreas({ ...options, noteClient: client(), allowed: () => allowed });
    const changes = createChanges(model, { rules: rulesOf(model), now: () => clock.now });
    return { graph, store, clock, model, said, areas, changes, client: options.client, sync: createSync(options), reminders: createReminders(model, { changes, now: () => clock.now }), run: (o) => areas.run(o), all: (area) => shown(model, area), one: (area, key) => one(model, area, key), tab };
  };
  return tab();
}
// The calls since the last time somebody asked, without the address in front.
export const calls = (graph) => graph.log.splice(0).map((l) => l.method + ' ' + decodeURIComponent(l.url.replace('https://graph.microsoft.com/v1.0', '')));
