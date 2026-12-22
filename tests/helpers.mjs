import { memoryStore } from '../src/core/store.js';
import { createModel } from '../src/core/model.js';
import { createActions } from '../src/core/actions.js';
import { createClient } from '../src/mail/graph.js';
import { createSync } from '../src/mail/sync.js';
import { createOutbox } from '../src/mail/outbox.js';
import { createGraph, probeFetch, recipient } from '../src/mail/probe.js';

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
