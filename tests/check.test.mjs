import test from 'node:test';
import assert from 'node:assert/strict';
import { linkLies, senderWarnings, fileRisk, safeLink, mainDomain } from '../src/mail/check.js';
import { readFile, splitMbox } from '../src/mail/files.js';

const bytes = (s) => new TextEncoder().encode(s);
const eml = (subject, extra = '', body = 'Text') => `From: Ole <ole@werft.example>\r\nTo: mira@hafen.example\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@werft.example>\r\nDate: Mon, 21 Dec 2026 10:00:00 +0100\r\n${extra}\r\n${body}\r\n`;

test('Linktext und Linkziel', () => {
  assert.ok(linkLies('www.bank.example', 'https://bank.example.boese.test/'));
  assert.ok(linkLies('https://bank.example/konto', 'https://boese.test'));
  assert.ok(!linkLies('www.bank.example', 'https://login.bank.example/x'));
  assert.ok(!linkLies('Hier klicken', 'https://boese.test'));
  assert.ok(!linkLies('bank.example', 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fbank.example%2F'));
  assert.ok(linkLies('bank.example', 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fboese.test%2F'));
  assert.equal(mainDomain('a.b.firma.co.uk'), 'firma.co.uk');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc', 'https:\\\\x', ' java\nscript:x', 'relativ']) assert.equal(safeLink(bad), null, bad);
});
test('Absender', () => {
  const m = (name, address) => ({ from: { name, address } });
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example')).length, 0);
  assert.equal(senderWarnings(m('chef@firma.example', 'x@boese.test')).length, 1);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { replyTo: [{ address: 'x@boese.test' }] }).length, 1);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { headers: [['authentication-results', 'spf=fail; dkim=none; dmarc=fail']] }).length, 1);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { headers: [['authentication-results', 'dmarc=pass'], ['authentication-results', 'dmarc=fail']] }).length, 0);
});
test('Gefährliche Dateinamen', () => {
  for (const n of ['rechnung.pdf.exe', 'x.LNK', 'a.js. ', 'b.hta']) assert.equal(fileRisk(n), 'danger', n);
  for (const n of ['a.docm', 'b.html', 'c.zip', 'd.svg']) assert.equal(fileRisk(n), 'careful', n);
  for (const n of ['a.pdf', 'bild.png', 'liste.csv']) assert.equal(fileRisk(n), '', n);
});
test('EML und mbox', async () => {
  const one = await readFile(bytes(eml('Eins', 'In-Reply-To: <start@werft.example>\r\n')), 'lokal', 'inbox');
  assert.equal(one.good[0].message.subject, 'Eins');
  assert.equal(one.good[0].message.conversation, '<start@werft.example>');
  const box = `From ole@werft.example Mon Dec 21 10:00:00 2026\r\n${eml('Eins', '', 'From hier an geht es 2026 weiter\r\n>From gestern')}\r\nFrom ole@werft.example Mon Dec 21 11:00:00 2026\r\n${eml('Zwei')}`;
  assert.equal(splitMbox(bytes(box)).length, 2);
  const two = await readFile(bytes(box), 'lokal', 'inbox');
  assert.deepEqual(two.good.map((g) => g.message.subject), ['Eins', 'Zwei']);
  assert.match(two.good[0].body.text, /From hier an geht es 2026 weiter\n+From gestern/);
  assert.deepEqual(await readFile(bytes('nur Text'), 'lokal', 'inbox'), { good: [], bad: 1 });
});
