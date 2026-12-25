// The trial mailbox. People, places and firms are invented, all addresses end in .example.
import { picture, paper } from 'briefhafen:assets';
import { createGraph, recipient } from './mail/probe.js';
import { RIGHTS } from './mail/login.js';
import { fillAreas } from './demo-areas.js';

const PEOPLE = {
  mira: ['mira@hafen.example', 'Mira Falk'],
  ole: ['ole.brandt@werkstatt.example', 'Ole Brandt'],
  ida: ['ida@hafen.example', 'Ida Lorenz'],
  selma: ['selma@hafen.example', 'Selma Aydin'],
  jonte: ['jonte.petersen@hafen.example', 'Jonte Petersen'],
  rike: ['rike@lesekreis.example', 'Rike Thomsen'],
  bodo: ['bodo@lesekreis.example', 'Bodo Kranz'],
  verein: ['vorstand@segelverein.example', 'Segelverein am Kai'],
  buecherei: ['ausleihe@buecherei.example', 'Bücherei am Markt'],
  haus: ['verwaltung@haus.example', 'Hausverwaltung'],
  strom: ['rechnung@strom.example', 'Stromversorger'],
  paket: ['status@paketdienst.example', 'Paketdienst'],
  blatt: ['redaktion@rundbrief.example', 'Kaiblatt'],
  rad: ['laden@fahrrad.example', 'Fahrradladen um die Ecke'],
  bahn: ['buchung@fahrkarten.example', 'Fahrkarten'],
  lotto: ['gewinn@glueckspost.example', 'Gewinnabteilung'],
  inkasso: ['mahnung@zahlstelle.example', 'Zahlstelle Nord-West'],
};
const who = (k) => recipient(...PEOPLE[k]);
const p = (...lines) => lines.map((s) => '<p>' + s + '</p>').join('');
const file = (name, contentType, contentBytes, more = {}) => ({ name, contentType, contentBytes, ...more });

const LETTER = `<style>.fuss a{color:#0d5866}@media(max-width:480px){.halb{display:block;width:100%!important}}</style>
<div style="background:#e8eff0;padding:18px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;max-width:600px;font-family:Georgia,serif;color:#1d2f35">
<tr><td style="padding:22px 30px 12px;font:600 13px Arial,sans-serif;letter-spacing:.08em;color:#0d5866">KAIBLATT, WINTERAUSGABE</td></tr>
<tr><td><img src="cid:kai@rundbrief.example" width="600" alt="Zwei Segelboote am Morgen" style="display:block"></td></tr>
<tr><td style="padding:24px 30px 6px;font-size:25px;line-height:1.25">Der Kran am alten Speicher dreht sich wieder</td></tr>
<tr><td style="padding:0 30px 20px;font-size:16px;line-height:1.55">Elf Jahre stand er still. Seit Samstag hebt der Handkran wieder Fässer, bedient von Leuten, die das vorher nur aus Erzählungen kannten. Wir waren beim ersten Hub dabei und haben gefragt, warum das Seil jetzt aus Hanf ist.</td></tr>
<tr><td style="padding:0 30px 26px"><a href="https://www.rundbrief.example/kran" style="display:inline-block;background:#0d5866;color:#ffffff;padding:11px 20px;font:600 14px Arial,sans-serif;text-decoration:none">Ganze Geschichte lesen</a></td></tr>
<tr><td style="padding:0 18px 20px"><table role="presentation" width="100%" cellpadding="12" cellspacing="0"><tr valign="top">
<td class="halb" width="50%"><img src="https://bilder.rundbrief.example/markt.jpg" width="258" height="140" alt="Stände auf dem Wintermarkt" style="background:#d6e3e5"><p style="margin:10px 0 0;font-size:15px;line-height:1.45"><b>Wintermarkt</b><br>Bis Sonntag, ab 14 Uhr, mit Waffeln vom Segelverein.</p></td>
<td class="halb" width="50%"><img src="https://bilder.rundbrief.example/eis.jpg" width="258" height="140" alt="Dünnes Eis im Hafenbecken" style="background:#d6e3e5"><p style="margin:10px 0 0;font-size:15px;line-height:1.45"><b>Eis im Becken</b><br>Betreten bleibt verboten, auch wenn es hält.</p></td></tr></table></td></tr>
<tr><td style="padding:16px 30px;background:#eef4f5 url(https://bilder.rundbrief.example/wellen.png);font:13px/1.5 Arial,sans-serif;color:#40575e" class="fuss">Du bekommst das Kaiblatt, weil du es bestellt hast. <a href="https://www.rundbrief.example/abmelden">Abbestellen</a></td></tr>
</table></td></tr></table><img src="https://zaehler.rundbrief.example/o.gif?leser=2291" width="1" height="1" alt=""></div>`;

export function trialGraph() {
  const graph = createGraph({ rights: Object.values(RIGHTS) });
  const now = Date.now();
  const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
  const ago = (minutes) => iso(now - minutes * 6e4);
  const day = (days, clock) => {
    const d = new Date(now);
    d.setDate(d.getDate() - days);
    d.setHours(...clock.split(':'), 0, 0);
    return iso(d);
  };
  const project = graph.addFolder('Projekte');
  const pier = graph.addFolder('Bootshaus', project);
  const club = graph.addFolder('Segelverein');
  const bills = graph.addFolder('Rechnungen');

  // at, folder, from, subject, text, more
  const put = (at, place, from, subject, html, { to = ['mira'], cc = [], talk, read = true, flag, files, text, ...more } = {}) =>
    graph.deliver(
      {
        receivedDateTime: at,
        from: Array.isArray(from) ? recipient(...from) : who(from),
        toRecipients: to.map(who),
        ccRecipients: cc.map(who),
        subject,
        body: { contentType: text ? 'text' : 'html', content: html },
        isRead: read,
        ...(talk ? { conversationId: 'talk-' + talk } : {}),
        ...(flag ? { flag: { flagStatus: 'flagged' } } : {}),
        ...(files ? { attachments: files } : {}),
        ...more,
      },
      place,
    );
  const sent = (at, to, subject, html, more = {}) => put(at, 'sentitems', 'mira', subject, html, { ...more, to });

  // The dinghy
  put(day(9, '10:12'), 'inbox', 'ole', 'Seeschwalbe: erster Eindruck', p('Hallo Mira,', 'ich hatte die Jolle gestern auf dem Bock. Der Rumpf ist gesund, nur unter der Scheuerleiste sitzt Feuchtigkeit. Das Ruderlager hat Spiel, das merkst du sicher beim Steuern.', 'Soll ich ein Angebot schreiben?', 'Gruß<br>Ole'), { talk: 'jolle' });
  sent(day(9, '18:40'), ['ole'], 'AW: Seeschwalbe: erster Eindruck', p('Hallo Ole,', 'ja, bitte. Das Lager merke ich seit dem Sommer. Wenn der Rumpf ohnehin geschliffen wird, dann gern gleich mit neuer Farbe.', 'Viele Grüße<br>Mira'), { talk: 'jolle' });
  put(day(5, '08:55'), 'inbox', 'ole', 'AW: Seeschwalbe: erster Eindruck', p('Moin Mira,', 'Farbe stellst du, dann spare ich mir die Aufschläge. Zwei Anstriche reichen. Ich rechne das bis Ende der Woche durch.', 'Ole'), { talk: 'jolle' });
  sent(day(5, '12:20'), ['ole'], 'AW: Seeschwalbe: erster Eindruck', p('Passt. Es wird wieder das Weiß vom letzten Mal, davon steht noch ein Eimer im Bootshaus.', 'Mira'), { talk: 'jolle' });
  put(ago(24), 'inbox', 'ole', 'AW: Seeschwalbe: Angebot 118', p('Hallo Mira,', 'das Angebot hängt an. Ich könnte in der zweiten Januarwoche anfangen und brauche ungefähr acht Arbeitstage. Bis dahin steht sie trocken in der Halle.', 'Wenn dir die Summe passt, reicht mir ein kurzes Ja. Das Ruderlager bestelle ich dann noch vor den Feiertagen.', 'Gruß<br>Ole'), { talk: 'jolle', read: false, files: [file('Angebot 118.pdf', 'application/pdf', paper)] });

  // Summer party
  put(day(12, '09:05'), 'inbox', 'ida', 'Sommerfest: wer macht was?', p('Hallo zusammen,', 'bevor alle in den Urlaub verschwinden: Wir haben den 20. Juni und den Platz am Kai. Es fehlen noch Musik, Grill und jemand, der die Genehmigung holt.', 'Wer nimmt was?', 'Ida'), { to: ['mira', 'selma', 'jonte'], talk: 'fest' });
  put(day(12, '09:48'), 'inbox', 'jonte', 'AW: Sommerfest: wer macht was?', p('Ich kümmere mich um den Grill. Letztes Mal war die Kohle zu knapp, diesmal hole ich doppelt so viel.', 'Jonte'), { to: ['ida', 'mira', 'selma'], talk: 'fest' });
  sent(day(12, '11:30'), ['ida', 'selma', 'jonte'], 'AW: Sommerfest: wer macht was?', p('Die Genehmigung hole ich. Beim Amt kennen sie mich inzwischen.', 'Mira'), { talk: 'fest' });
  put(day(3, '16:22'), 'inbox', 'selma', 'AW: Sommerfest: wer macht was?', p('Musik steht: ein Akkordeon und eine Posaune, beide laut genug für den ganzen Kai. Sie wollen nur Essen und trockene Plätze.', 'Anbei ein Bild vom Platz, damit alle wissen, wo die Bühne hinkommt.', '<img src="cid:platz@hafen.example" width="520" alt="Der Platz am Kai mit Blick aufs Wasser">', 'Selma'), { to: ['ida', 'mira', 'jonte'], talk: 'fest', files: [file('Platz am Kai.png', 'image/png', picture, { isInline: true, contentId: 'platz@hafen.example' })] });
  put(ago(96), 'inbox', 'ida', 'AW: Sommerfest: wer macht was?', p('Großartig, danke euch allen. Dann fehlt nur noch die Einladung. Mira, schreibst du den Text? Zwei Sätze genügen, den Rest macht das Wetter.', 'Ida'), { to: ['mira'], cc: ['selma', 'jonte'], talk: 'fest', read: false });

  // Booking form
  put(day(1, '08:31'), 'inbox', 'selma', 'Buchungsformular nimmt keine Umlaute', p('Guten Morgen,', 'seit gestern Abend melden sich Leute, deren Namen im Formular abgeschnitten werden. Aus „Günther“ wird „G“. Betroffen sind bisher sieben Buchungen, die Liste habe ich im Ordner abgelegt.', 'Schaut sich das heute noch jemand an?', 'Selma'), { to: ['mira', 'jonte'], talk: 'formular', importance: 'high', flag: true });
  put(day(1, '09:10'), 'inbox', 'jonte', 'AW: Buchungsformular nimmt keine Umlaute', p('Bin dran. Die neue Fassung speichert in einem anderen Zeichensatz als die alte. Ich drehe das zurück und trage die sieben Namen von Hand nach.', 'Jonte'), { to: ['selma', 'mira'], talk: 'formular' });
  sent(day(1, '09:25'), ['jonte', 'selma'], 'AW: Buchungsformular nimmt keine Umlaute', p('Danke, Jonte. Sag Bescheid, wenn es wieder läuft, dann schreibe ich den sieben Leuten.', 'Mira'), { talk: 'formular' });
  put(day(1, '14:02'), 'inbox', 'jonte', 'AW: Buchungsformular nimmt keine Umlaute', p('Läuft wieder. Getestet mit „Jürgen Weißmüller-Çelik“, der kommt jetzt heil durch.', 'Jonte'), { to: ['mira', 'selma'], talk: 'formular', read: false });

  // Reading circle
  put(day(6, '19:15'), 'inbox', 'rike', 'Lesekreis im Januar', p('Ihr Lieben,', 'wir treffen uns am zweiten Dienstag im Januar bei Bodo. Gelesen wird der Roman mit dem Leuchtturm, bitte bis Seite 180.', 'Wer bringt Tee mit?', 'Rike'), { to: ['mira', 'bodo'], talk: 'lesen' });
  put(day(6, '20:03'), 'inbox', 'bodo', 'AW: Lesekreis im Januar', p('Tee ist da, Stühle auch. Der Hund ist an dem Abend bei den Nachbarn.', 'Bodo'), { to: ['rike', 'mira'], talk: 'lesen' });
  sent(day(5, '21:10'), ['rike', 'bodo'], 'AW: Lesekreis im Januar', p('Ich bringe Kuchen mit und bin bis dahin hoffentlich über Seite 60 hinaus.', 'Mira'), { talk: 'lesen' });

  // What arrived lately
  put(ago(7), 'inbox', 'paket', 'Dein Paket kommt morgen zwischen 9 und 12 Uhr', 'Guten Tag,\n\ndeine Sendung 4711 0815 ist unterwegs und soll morgen zwischen 9 und 12 Uhr ankommen.\n\nNicht zu Hause? Hier lässt sich ein Ablageort wählen:\nhttps://www.paketdienst.example/ablage/47110815\n\nDiese Nachricht wurde automatisch verschickt.', { read: false, text: true });
  put(ago(181), 'inbox', 'blatt', 'Kaiblatt: Der Kran dreht sich wieder', LETTER, { read: false, files: [file('kai.png', 'image/png', picture, { isInline: true, contentId: 'kai@rundbrief.example' })] });
  put(day(1, '17:47'), 'inbox', ['meldung@sicher-pruefen.example', 'Musterbank Kundendienst <service@musterbank.example>'], 'Dein Konto wird heute gesperrt', p('Sehr geehrte Kundin, sehr geehrter Kunde,', 'bei einer Prüfung ist uns eine ungewöhnliche Anmeldung aufgefallen. Bestätige deine Zugangsdaten <b>innerhalb von zwei Stunden</b>, sonst müssen wir dein Konto sperren:', '<a href="https://musterbank.sicher-pruefen.example/k/2291">www.musterbank.example/anmelden</a>', 'Dein Kundendienst'), {
    read: false,
    replyTo: [recipient('antwort@postfach-dienst.example')],
    internetMessageHeaders: [{ name: 'Authentication-Results', value: 'mx.hafen.example; spf=fail smtp.mailfrom=sicher-pruefen.example; dkim=none; dmarc=fail header.from=sicher-pruefen.example' }],
  });
  put(day(2, '11:20'), 'inbox', 'buecherei', 'Zwei Bücher sind fällig', 'Guten Tag Mira Falk,\n\nbis Freitag bitte zurückbringen oder verlängern:\n\n  Knoten und Spleiße\n  Kleine Geschichte der Leuchtfeuer\n\nVerlängern geht unter https://konto.buecherei.example oder am Tresen.\n\nBücherei am Markt', { text: true, flag: true });
  put(day(2, '07:58'), 'inbox', 'haus', 'Ablesung der Heizung am 14. Januar', p('Guten Tag,', 'am 14. Januar zwischen 8 und 12 Uhr werden die Heizkörper abgelesen. Bitte sorge dafür, dass alle Räume zugänglich sind. Wer nicht da sein kann, gibt den Schlüssel bei uns ab oder schickt die Werte mit einem Foto.', 'Mit freundlichen Grüßen<br>Hausverwaltung'));
  put(day(4, '15:36'), 'inbox', 'rad', 'Dein Rad ist fertig', p('Hallo Mira,', 'neue Kette, neues Ritzel, und das Licht geht auch wieder. Du kannst es ab morgen holen. Bezahlt wird im Laden, 86 Euro.', 'Bis dann!'));
  put(day(7, '13:05'), 'inbox', 'bahn', 'Buchung bestätigt: Inselfahrt im Mai', p('Guten Tag,', 'deine Fahrt ist gebucht.', '<b>Hin:</b> 14. Mai, ab 8:12 Uhr, Gleis 4<br><b>Zurück:</b> 18. Mai, ab 16:40 Uhr', 'Die Fahrkarte schicken wir eine Woche vorher.'), { talk: 'insel' });
  put(day(8, '18:22'), 'inbox', 'ida', 'Inselfahrt im Mai: ich hätte noch einen Platz', p('Die Ferienwohnung hat ein Zimmer mehr als gedacht. Magst du mitkommen? 14. bis 18. Mai, die Fähre geht zweimal am Tag.', 'Ida'), { talk: 'insel-ida' });
  sent(day(8, '19:02'), ['ida'], 'AW: Inselfahrt im Mai: ich hätte noch einen Platz', p('Sehr gern! Ich buche gleich den Zug.', 'Mira'), { talk: 'insel-ida' });
  put(day(10, '09:40'), 'inbox', 'verein', 'Winterlager: bitte Namen an die Boote', p('Liebe Mitglieder,', 'in Halle 2 stehen vier Boote ohne Namen. Bitte bringt bis Ende des Monats ein Schild an, sonst wissen wir im Frühjahr nicht, wen wir anrufen sollen.', 'Der Vorstand'));

  // Filed away
  put(day(16, '10:10'), pier, 'jonte', 'Bootshaus: Maße für das neue Tor', p('Die Öffnung ist 3,42 m breit und 2,60 m hoch. Links sind nur 11 cm bis zur Regenrinne, ein Schiebetor geht also nur nach rechts auf.', 'Jonte'), { talk: 'tor' });
  sent(day(15, '08:30'), ['jonte'], 'AW: Bootshaus: Maße für das neue Tor', p('Dann nach rechts. Fragst du zwei Betriebe an?', 'Mira'), { talk: 'tor' });
  put(day(13, '12:44'), pier, 'jonte', 'AW: Bootshaus: Maße für das neue Tor', p('Beide angefragt. Einer will vorher selbst messen und kommt am Donnerstag.', 'Jonte'), { talk: 'tor', read: false });
  put(day(28, '14:00'), project, 'selma', 'Beschilderung am Kai, Stand November', p('Von zwölf Schildern hängen neun. Die drei fehlenden sind gedruckt und warten auf Pfosten.', 'Selma'));
  put(day(41, '09:12'), project, 'selma', 'Beschilderung am Kai: Texte zur Durchsicht', p('Bitte einmal quer lesen, vor allem die englische Fassung. Ich hätte die Texte gern bis Montag zurück.', 'Selma'));
  put(day(20, '20:15'), club, 'verein', 'Protokoll der Herbstversammlung', p('Liebe Mitglieder,', 'das Protokoll liegt im Vereinsheim aus. Beschlossen wurden ein neuer Slipwagen und ein höherer Beitrag für Gäste.', 'Der Vorstand'));
  put(day(54, '18:05'), club, 'verein', 'Absegeln am Sonntag', p('Treffpunkt ist um 10 Uhr am Steg. Wer keinen Platz an Bord hat, findet einen am Kuchenbuffet.'));
  put(day(22, '06:30'), bills, 'strom', 'Deine Abrechnung für November', p('Guten Tag,', 'du hast 171 Kilowattstunden verbraucht, 9 weniger als im Vormonat. Der Abschlag bleibt bei 62 Euro.'));
  put(day(52, '06:30'), bills, 'strom', 'Deine Abrechnung für Oktober', p('Guten Tag,', 'du hast 180 Kilowattstunden verbraucht. Der Abschlag bleibt bei 62 Euro.'));
  put(day(33, '11:11'), bills, 'rad', 'Rechnung für zwei Schläuche', p('Zwei Schläuche, 14 Euro, bar bezahlt. Danke!'));
  put(day(37, '16:18'), 'archive', 'buecherei', 'Vorbestellung liegt bereit', 'Guten Tag Mira Falk,\n\n„Knoten und Spleiße“ liegt bis Samstag am Tresen für dich.\n\nBücherei am Markt', { text: true });
  put(day(45, '10:02'), 'archive', 'haus', 'Neue Schließzeiten für den Hof', p('Das Hoftor wird ab sofort um 22 Uhr geschlossen. Der Schlüssel zur Haustür passt auch dort.'));
  put(day(61, '13:50'), 'archive', 'bodo', 'Buchtipp nach dem letzten Abend', p('Falls du nach dem Leuchtturm noch Meer brauchst: der Band mit den Seekarten, der so schwer ist, dass man ihn nur am Tisch lesen kann.', 'Bodo'));
  put(day(70, '08:20'), 'archive', 'ida', 'Danke für den Einsatz am Steg', p('Ohne euch läge die Hälfte der Planken noch im Wasser.', 'Ida'), { to: ['mira', 'jonte'] });

  // Older than the window, reachable on request
  put(day(18, '08:00'), 'inbox', 'selma', 'Schlüssel fürs Bootshaus', p('Der Ersatzschlüssel hängt jetzt im Büro am zweiten Haken von links.', 'Selma'));
  put(day(26, '17:25'), 'inbox', 'rike', 'Lesekreis: der Leuchtturm hat gewonnen', p('Fünf Stimmen für den Leuchtturm, zwei für den Krimi. Bodo trägt es mit Fassung.', 'Rike'), { to: ['mira', 'bodo'] });
  put(day(47, '12:12'), 'inbox', 'jonte', 'Pumpe im Keller läuft wieder', p('Es war der Schwimmer. Ich habe ihn gereinigt und einen zweiten bestellt.', 'Jonte'));
  put(day(66, '09:33'), 'inbox', 'verein', 'Neue Liegeplätze ab dem Frühjahr', p('Wer den Platz wechseln möchte, meldet sich bis Weihnachten beim Vorstand.'));
  put(day(97, '15:15'), 'inbox', 'ida', 'Ablage aufgeräumt', p('Die alten Pläne liegen jetzt im grauen Schrank, nach Jahren sortiert.', 'Ida'));
  put(day(118, '10:45'), 'inbox', 'ole', 'Kleine Reparatur am Mast', p('Die Klampe sitzt wieder fest. Kostet nichts, war eine Schraube.', 'Ole'));

  put(day(3, '03:14'), 'junkemail', 'lotto', 'Herzlichen Glückwunsch, 250.000 Euro warten', p('Du wurdest unter allen Adressen ausgewählt. Schicke uns zur Auszahlung eine Kopie deines Ausweises.', '<a href="https://auszahlung.glueckspost.example">Jetzt abrufen</a>'), { read: false });
  put(day(6, '04:40'), 'junkemail', 'inkasso', 'Letzte Mahnung, Rechnung im Anhang', p('Die Forderung 88-2291 ist offen. Einzelheiten stehen in der beigefügten Datei. Öffne sie auf einem Rechner mit Windows.'), { read: false, files: [file('Rechnung_88-2291.pdf.exe', 'application/octet-stream', btoa('Nur ein Beispiel, kein Programm.'))] });
  put(day(11, '12:00'), 'deleteditems', 'rad', 'Winterrabatt auf Beleuchtung', p('Bis Ende der Woche gibt es zehn Prozent auf alle Lampen.'));
  put(day(14, '08:45'), 'deleteditems', 'paket', 'Deine Sendung wurde zugestellt', 'Die Sendung liegt in deinem Briefkasten.', { text: true });
  put(day(1, '22:08'), 'drafts', 'mira', 'Einladung zum Sommerfest', p('Liebe Nachbarn,', 'am 20. Juni wird am Kai gefeiert, mit Akkordeon, Posaune und genug Kohle für alle.'), { to: ['ida'], isDraft: true });
  put(day(19, '21:30'), 'drafts', 'mira', 'Frage zum Liegeplatz', p('Guten Tag,', 'ist der Platz neben der Treppe noch'), { to: ['verein'], isDraft: true });
  return fillAreas(graph, { now, picture });
}
export const TRIAL = { key: 'probe', kind: 'graph', address: 'mira@hafen.example', name: 'Mira Falk', areas: Object.fromEntries(Object.keys(RIGHTS).map((a) => [a, { on: true }])) };
