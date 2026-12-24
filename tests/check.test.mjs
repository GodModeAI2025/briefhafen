import test from 'node:test';
import assert from 'node:assert/strict';
import * as check from '../src/mail/check.js';
import { readFile, splitMbox } from '../src/mail/files.js';
import { parseAddresses } from '../src/mail/outbox.js';

const { linkLies, senderWarnings, fileRisk, safeLink, mainDomain } = check;
const bytes = (s) => new TextEncoder().encode(s);
const eml = (subject, extra = '', body = 'Text') => `From: Ole <ole@werft.example>\r\nTo: mira@hafen.example\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@werft.example>\r\nDate: Mon, 21 Dec 2026 10:00:00 +0100\r\n${extra}\r\n${body}\r\n`;

test('Linktext und Linkziel', () => {
  assert.ok(linkLies('www.bank.example', 'https://bank.example.boese.test/'));
  assert.ok(linkLies('https://bank.example/konto', 'https://boese.test'));
  assert.ok(!linkLies('www.bank.example', 'https://login.bank.example/x'));
  assert.ok(!linkLies('Hier klicken', 'https://boese.test'));
  assert.ok(!linkLies('bank.example', 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fbank.example%2F'));
  assert.ok(linkLies('bank.example', 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fboese.test%2F'));
  for (const text of ['www.bank\u200b.example', 'www.bank.example.', 'Zu www.bank.example', 'www.bank.example (sicher)', 'bank.example/konto öffnen', 'https://bank.example@boese.test/', 'www.b\u0430nk.example'])
    assert.ok(linkLies(text, 'https://boese.test/'), text);
  for (const text of ['Zu www.bank.example', 'Die Datei Rechnung.pdf ansehen', 'z.B. hier', 'Schreib an ole@werft.example', 'Mehr bei bank.example lesen'])
    assert.ok(!linkLies(text, 'https://bank.example/'), text);
  assert.equal(mainDomain('a.b.firma.co.uk'), 'firma.co.uk');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc', 'https:\\\\x', ' java\nscript:x', 'relativ']) assert.equal(safeLink(bad), null, bad);
});
test('Absender', () => {
  const m = (name, address) => ({ from: { name, address } });
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example')).length, 0);
  assert.equal(senderWarnings(m('chef@firma.example', 'x@boese.test')).length, 1);
  assert.equal(senderWarnings(m('Bank', 'service@b\u0430nk.example')).length, 1, 'kyrillisches a');
  assert.equal(senderWarnings(m('Bäcker', 'info@bäcker.example')).length, 0);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { replyTo: [{ address: 'x@boese.test' }] }).length, 1);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { headers: [['authentication-results', 'spf=fail; dkim=none; dmarc=fail']] }).length, 1);
  assert.equal(senderWarnings(m('Ole', 'ole@werft.example'), { headers: [['authentication-results', 'dmarc=pass'], ['authentication-results', 'dmarc=fail']] }).length, 0);
});
// What nobody sees, and signs that only look like the ones in an address.
const UNSEEN = ['\u200d', '\u200c', '\u034f', '\ufe0f', '\u{e0061}', '\u2028', '\ufffc', '\u0008', '\u180b', '\u3164', '\u200d'.repeat(600)];
test('Unsichtbares und Verkleidetes täuscht weder im Namen noch im Link', () => {
  const m = (name, address = 'x@boese.test') => ({ from: { name, address } });
  const names = [...UNSEEN.flatMap((c) => ['chef' + c + '@firma.example', 'chef@' + c + 'firma.example', c + 'chef@firma.example']), 'chef\uff20firma.example', 'chef\ufe6bfirma.example', 'chef@firma\uff0eexample', 'chef@firma\u2024example', 'ｃｈｅｆ＠ｆｉｒｍａ．ｅｘａｍｐｌｅ', 'x@boese.test, chef@firma.example'];
  for (const name of names) {
    assert.match(senderWarnings(m(name)).join(), /^Als Name steht dort chef@firma\.example,/, JSON.stringify(name).slice(0, 80));
    assert.ok(check.claimed(name).includes('chef@firma.example'), JSON.stringify(name).slice(0, 80));
  }
  const links = [...UNSEEN.flatMap((c) => ['www.bank' + c + '.example', 'https' + c + '://bank.example/konto', c + 'bank.example']), 'ｗｗｗ．ｂａｎｋ．ｅｘａｍｐｌｅ', 'www\u2024bank\u2024example', 'https：／／bank.example/konto', 'банк.рф', '163.com'];
  for (const text of links) assert.ok(linkLies(text, 'https://boese.test/'), JSON.stringify(text).slice(0, 80));
  for (const c of UNSEEN) assert.equal(fileRisk('rechnung.exe' + c), 'danger', JSON.stringify(c).slice(0, 80));
});
test('Gewöhnliche Namen und Linktexte in allen Schriften warnen nicht', () => {
  const m = (name, address = 'ole@werft.example') => ({ from: { name, address } });
  const names = ['Ole Brandt 🚢', '👩‍👩‍👧 Familie Falk', 'Ole ❤️ Werft', 'می‌خواهم', 'محمد بن سلمان', '田中 太郎', '田中＠営業部', 'नमस्ते क्‍ष', '김철수', 'Müller@Home GmbH', 'ﬁnanzamt', 'Ole Brandt (ole@werft.example)', "'ole@werft.example'", 'OLE@Werft.example', 'ole＠werft.example'];
  for (const name of names) assert.deepEqual(senderWarnings(m(name)), [], name);
  for (const name of names.slice(0, 11)) assert.deepEqual(check.claimed(name), [], name);
  // The same domain in both of its spellings
  assert.ok(!senderWarnings(m('info@bäcker.example', 'info@xn--bcker-gra.example')).some((t) => /Als Name/.test(t)));
  assert.deepEqual(senderWarnings(m('Bäcker', 'info@bäcker.example'), { replyTo: [{ address: 'info@xn--bcker-gra.example' }] }), []);
  const texts = ['１．会社概要', '1.공지사항', '1．公司简介', 'Ａ．概要', '1.Angebot', '⒈Angebot', '詳しくは．会社概要', '请点击这里。谢谢', 'Mehr…lesen', 'می‌خواهم بیشتر بخوانم', '👉 Hier klicken 👈', 'Rechnung.ｐｄｆ', 'ole＠werft.example', 'bank.example™', 'www.bank.example™', 'www.bank.example'];
  for (const text of texts) assert.ok(!linkLies(text, 'https://bank.example/'), text);
});
test('Schmale Abstände, viele Leerzeichen und fremde Punkte tarnen keine Adresse', () => {
  const m = (name) => ({ from: { name, address: 'x@boese.test' } });
  for (const name of ['service＠bank\u200a.example', 'service\u200a＠bank.example', 'service＠\u2009bank.\u202fexample', '\u200d' + ' '.repeat(600) + 'service＠bank.example', 'service＠bank\ua4f8example', 'service＠bank\u0701example'])
    assert.match(senderWarnings(m(name)).join(), /^Als Name steht dort service@bank\.example,/, JSON.stringify(name).slice(0, 80));
  // In Lisu the same sign is a letter.
  assert.equal(check.bare('ꓡꓲꓸꓢꓴ'), 'ꓡꓲꓸꓢꓴ');
});
test('Was mit http oder www beginnt, muss als Adresse lesbar sein und zum Ziel passen', () => {
  const bad = ['https://bank\u200a.example/konto', 'https://bank.\u2009example/konto', 'Zum Konto\u2009www.bank.example', 'https://bank\ua4f8example/konto', 'https://bank\ua60eexample/konto', 'https://bank\uff61example/konto', 'https://bank\u3002example', 'https://б\u0430нк．рф/konto', 'https:\u2044\u2044bank.example', 'https:/ /bank.example', 'https:\\\\bank.example', 'http://192.0.2.1/konto', 'https://bank', 'Jetzt https://192.168.0.1 öffnen'];
  for (const text of bad) assert.ok(linkLies(text, 'https://boese.test/x'), JSON.stringify(text));
  assert.ok(linkLies('http://192.0.2.1/konto', 'http://10.0.2.1/konto'));
  const good = [
    ['http://192.0.2.1/konto', 'http://192.0.2.1/konto'], ['http://intranet/seite', 'http://intranet/seite'], ['http://intranet/seite', 'https://intranet.firma.example/seite'], ['https://localhost:8080/', 'https://localhost:8080/'],
    ['https://банк．рф/konto', 'https://банк.рф/konto'], ['https://bank\u3002example', 'https://bank.example/'], ['请访问https://bank.example。谢谢', 'https://bank.example/'], ['(https://bank.example)', 'https://bank.example/'], ['https://bank.example, dann weiter', 'https://bank.example/'], ['https://bank.example:443/x', 'https://bank.example/x'],
    ['https://', 'https://boese.test'], ['https://…', 'https://boese.test'], ['www.', 'https://boese.test'], ['https: sicher surfen', 'https://boese.test'], ['http und https', 'https://boese.test'], ['https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fbank.example', 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Feur01.safelinks.protection.outlook.com%2F'],
  ];
  for (const [text, href] of good) assert.ok(!linkLies(text, href), text);
});
test('Dateinamen, Daten und Titel sind keine Webadressen', () => {
  for (const text of ['README.md', 'package.json', 'Fotos.zip', 'Node.js', 'main.py', 'setup.sh', 'index.html', 'style.css', 'index.php', 'daten.xml', 'Urlaub.heic', 'Bericht.odt', '12.Mai', '24.Dez', '1.Okt', '3.März', 'Dr.Meier', 'Prof.Schulze', 'St.Pauli', 'Nr.Drei'])
    assert.ok(!linkLies(text, 'https://links.versand.example/x'), text);
  for (const text of ['163.com', '12.mail.example', 'bank.example', 'bank.sh/konto', 'dr.meier.example', 'https://package.json', 'www.fotos.zip']) assert.ok(linkLies(text, 'https://boese.test/'), text);
});
test('Umlautdomain in beiden Schreibweisen: gewarnt wird nur vor fremden Buchstaben', () => {
  const says = (address) => senderWarnings({ from: { name: 'Info', address } }).length;
  for (const a of ['info@müller.example', 'info@xn--mller-kva.example', 'info@xn--bcker-gra.example', 'info@post.xn--grn-hoa.example', 'info@xn--strae-oqa.example', 'INFO@XN--MLLER-KVA.example']) assert.equal(says(a), 0, a);
  const spelled = (host) => new URL('https://' + host).hostname;
  for (const host of ['b\u0430nk.example', 'bänk\u0430.example', 'банк.рф', '例え.example', 'bąnk.example']) {
    assert.match(spelled(host), /xn--/);
    assert.equal(says('info@' + spelled(host)), 1, host);
  }
  for (const a of ['info@xn--.example', 'info@xn--99999999.example', 'info@xn--a-ä.example', 'info@xn--' + 'a'.repeat(200000)]) assert.equal(says(a), 1, a.slice(0, 40));
});
test('Als Datei geöffnet: harmlos sind nur wenige Endungen, alles andere fragt nach', () => {
  for (const n of ['a.pdf', 'b.JPG', 'c.jpeg', 'd.txt', 'e.csv', 'f.ics', 'g.mp4']) assert.ok(check.SAFE.test(n), n);
  for (const n of ['.txt', '.pdf', '..txt', ' .pdf', '\u200b.txt', 'a.html', 'b.shtm', 'c.xhtm', 'd.svg', 'e.docx', 'f.eml', 'g.msg', 'h.log', 'i', 'k.pdf.', 'l.unbekannt', 'pdf', 'm.html\u200d', 'n.pdf\u200d', '']) assert.ok(!check.SAFE.test(n), n);
  for (const n of ['b.shtm', 'c.xhtm', 'd.ehtml']) assert.equal(fileRisk(n), 'careful', n);
});
test('Gefährliche Dateinamen', () => {
  for (const n of ['rechnung.pdf.exe', 'x.LNK', 'a.js. ', 'b.hta', 'a.msc', 'a.scpt', 'a.rdp', 'a.mobileconfig', 'a.webloc', 'a.py', 'a.iqy', 'a.search-ms', 'a.exe' + ' '.repeat(400)]) assert.equal(fileRisk(n), 'danger', n);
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
test('Gleiche Message-ID, anderer Inhalt: beide bleiben', async () => {
  const read = async (s) => (await readFile(bytes(s), 'lokal', 'inbox')).good[0].message.key;
  const one = eml('Eins');
  assert.notEqual(await read(one), await read(one.replace('Text', 'Anderes')));
  assert.equal(await read(one), await read('X-Mozilla-Status: 0001\r\n' + one), 'was ein Mailprogramm in den Kopf schreibt, macht keine zweite daraus');
});
test('Dateien aus einer Maildatei: eingebettet ist nur, was der Text zeigt', async () => {
  const part = (type, more, data = 'QQ==') => `--g\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n${more}\r\n\r\n${data}\r\n`;
  const { good: [{ message }] } = await readFile(bytes(eml('Anbei', 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=g\r\n', part('text/html', '', btoa('<img src="cid:a">')) + part('application/pdf', 'Content-Disposition: inline; filename=Vertrag.pdf') + '--g--')), 'lokal', 'inbox');
  assert.equal(message.files, true);
});
test('Böswillig lange Eingaben halten nichts auf', async () => {
  const n = 200000;
  const html = (s) => bytes(eml('x', 'MIME-Version: 1.0\r\nContent-Type: text/html\r\n', s));
  const work = [
    () => senderWarnings({ from: { name: 'a'.repeat(n), address: 'a@b.example' } }),
    () => linkLies('a'.repeat(n), 'https://b.example'),
    () => linkLies('a.'.repeat(n / 2), 'https://b.example'),
    () => linkLies('．字'.repeat(n / 2), 'https://b.example'),
    () => linkLies('\ufdfa'.repeat(n), 'https://b.example'),
    () => linkLies('\u2009'.repeat(n), 'https://b.example'),
    () => linkLies('https:' + '/ '.repeat(n), 'https://b.example'),
    () => linkLies('https://b.'.repeat(n / 10), 'https://b.example'),
    () => linkLies('www.' + '.'.repeat(n) + '-', 'https://b.example'),
    () => senderWarnings({ from: { name: '\u2009 '.repeat(n), address: 'a@b.example' } }),
    () => senderWarnings({ from: { name: 'a@'.repeat(n / 2), address: 'a@b.example' } }),
    () => senderWarnings({ from: { name: 'a@' + 'b.'.repeat(n / 2), address: 'a@b.example' } }),
    () => fileRisk('.'.repeat(n) + 'x'),
    () => parseAddresses('<'.repeat(n)),
    () => parseAddresses(' '.repeat(n) + 'x'),
    () => readFile(html('<'.repeat(n)), 'lokal', 'inbox'),
    () => readFile(html('<style'.repeat(n / 6)), 'lokal', 'inbox'),
  ];
  for (const f of work) {
    const from = performance.now();
    await f();
    const ms = performance.now() - from;
    assert.ok(ms < 1500, f + ' brauchte ' + Math.round(ms) + ' ms');
  }
});

test('Eine Adresse, in der eine andere steckt, ist keine Täuschung, solange der Link zur ersten führt', () => {
  for (const url of ['https://web.archive.org/web/2020/https://bank.example/', 'https://proxy.uni.example/login?url=https://www.verlag.example/a', 'www.uebersetzer.example/#https://bank.example'])
    assert.ok(!linkLies(url, url.replace(/^www/, 'https://www')), url);
  assert.ok(linkLies('https://bank.example/konto?von=https://boese.test/', 'https://boese.test/'));
  assert.ok(linkLies('https://boese.test/ https://bank.example/', 'https://boese.test/'));
});
