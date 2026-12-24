# Bauplan für Briefhafen 0.1

Der Unterbau in `src/core` und `src/mail` steht und ist getestet. Dieser Plan beschreibt die Oberfläche und den Bau zur einen Datei. Wo er falsch oder unklug ist, gilt die kleinste sinnvolle Abweichung, und sie wird hier eingetragen.

## Wofür

Ein Mailprogramm in einer HTML-Datei, für Leute mit einem Postfach bei Microsoft 365 oder Outlook.com. Wer erst einmal schauen will, öffnet ein Probierpostfach oder eigene Maildateien. Kein Server von uns, keine Installation, keine Mitleser.

## Was 0.1 kann

1. **Ankommen.** Ohne Konto erscheint eine Startseite mit drei Wegen: Probierpostfach, Microsoft-Konto verbinden, Maildateien öffnen (EML, mbox, auch durch Hineinziehen). Ein Satz sagt, was diese Seite nicht kann (IMAP, POP3, SMTP) und warum.
2. **Lesen.** Ordner links, Liste in der Mitte, Nachricht rechts. Gespräche zusammengefasst, Gruppen nach Tag, Zahl der Ungelesenen nach den Regeln in `model.count`. Entwürfe, Postausgang und Junk zeigen alle Nachrichten, Gesendet und Gelöscht keine Zahl.
3. **Sicher lesen.** `prepare` und `frameOf` aus `src/ui/frame.js`, Webbilder ab Werk gesperrt mit Knopf „Bilder laden“ für diese Nachricht, Warnungen aus `senderWarnings` und `lies`, Anhänge mit `fileRisk`. Gefährliche Dateitypen lassen sich nur nach Rückfrage sichern, geöffnet wird nichts. Quelltext ansehen und als EML sichern, drucken.
4. **Ordnen.** Gelesen, ungelesen, kennzeichnen, archivieren, löschen, Junk, in Ordner verschieben (Auswahl und Ziehen), Mehrfachauswahl, Rückgängig über die Meldung und Strg/Cmd+Z. Endgültig löschen und Ordner leeren (nur Gelöscht und Junk) mit Rückfrage.
5. **Suchen.** Sofort im Geladenen über `matcher`, mit Hinweis auf die Suchwörter `von:`, `an:`, `betreff:`, `hat:anhang`, `ist:ungelesen`, `vor:`, `nach:`. Darunter „Auf dem Server suchen“ über `sync.search`.
6. **Schreiben.** Neu, Antworten, Allen antworten, Weiterleiten. Empfängerfelder mit Vorschlägen aus `suggestions`, Cc und Bcc auf Wunsch, Fett, Kursiv, Unterstrichen, Listen, Zitat, Link, Bild einfügen, Anhänge durch Auswahl und Ziehen, Wichtigkeit, Signatur je Konto. Eingefügtes läuft durch `forEditor`. Sichert von selbst in `drafts`, höchstens zwei Sekunden nach der letzten Eingabe und beim Verlassen. Ein vorhandener Entwurf aus dem Postfach lässt sich weiterschreiben.
7. **Senden.** Über den Postausgang (`src/mail/outbox.js`), der nie doppelt sendet. Einstellbare Frist zum Zurückholen (0, 5, 10, 30 Sekunden, ab Werk 10). `problems()` vor dem Senden, dazu Rückfragen bei leerem Betreff und bei „Anhang“ im Text ohne Anhang. Zustände `waiting`, `running`, `unsure`, `stopped` sind im Postausgang sichtbar und verständlich erklärt.
8. **Konten.** Mehrere Microsoft-Konten nebeneinander. Verbinden, neu verbinden, entfernen (löscht nur die örtliche Kopie, das steht dabei). „Alle Posteingänge“ ab zwei Konten.
9. **Einstellungen.** Zeitraum des Abgleichs (30, 90, 365 Tage), Frist zum Zurückholen, Signatur, hell, dunkel oder wie das System, Dichte der Liste, alles Örtliche löschen.

Nicht in 0.1: Kalender, Kontakte, Aufgaben, Regeln, Ordner anlegen oder umbenennen, Zurückstellen, Verschlüsselung mit S/MIME oder PGP, Kennwortschutz der örtlichen Kopie. Das README nennt diese Lücken.

## Anmeldung bei Microsoft

`src/mail/login.js` ist fertig. Auf `file:` geht sie nicht (`canSignIn`). Dann sagt der Dialog das und nennt zwei Wege: `npm start` (liefert die Datei unter `http://localhost:8317/`) oder die Datei auf eine eigene https-Adresse legen. Der Dialog fragt nach Client-ID und Mandant (ab Werk `common`), zeigt die nötige Umleitungsadresse zum Kopieren und führt in kurzen Schritten durch die Registrierung im Entra Admin Center: neue App-Registrierung, Kontotyp, Plattform „Single-page application“, Umleitungsadresse, Client-ID kopieren, Rechte `User.Read`, `Mail.ReadWrite`, `Mail.Send`. Ausführlich in `docs/Anmeldung.md`, belegt aus `../Nachweise/mailcraft-recherche/konten.md` und `microsoft-doku`. Keine mitgelieferte Client-ID, sie gehört zum jeweiligen Menschen oder zur Firma.

Die Anmeldung lebt im Tab (`sessionStorage`). Nach dem Schließen ist sie weg, die örtliche Kopie bleibt lesbar. Der Zustand „nicht verbunden“ ist ein ruhiger Hinweis mit Knopf, keine Fehlermeldung.

## Drei getrennte Bestände

- **Echtes Postfach:** `browserStore('briefhafen')` und `BroadcastChannel` gleichen Namens.
- **Probierpostfach:** `memoryStore()` mit `createGraph` und `probeFetch` aus `src/mail/probe.js`, gefüllt mit erfundenen Nachrichten. Es läuft durch denselben Abgleich und denselben Versand wie ein echtes Konto, nur ohne Netz. Oben steht ständig, dass es ein Probierpostfach ist und nichts verschickt wird. Es fasst die echte Datenbank nie an.
- **Maildateien:** eigenes Konto der Art `file` in der echten Datenbank, gelesen mit `splitMbox` und `readMessage` aus `src/mail/files.js`. Antworten aus Dateikonten gehen nur, wenn ein verbundenes Konto da ist, sonst erklärt das ein Satz.

Beispieldaten sind frei erfunden, mit Adressen unter `.example`. Mindestens 40 Nachrichten über drei Monate, mehrere Gespräche, zwei Anhänge (ein echtes kleines PDF oder PNG, zur Bauzeit erzeugt), eine Nachricht mit gesperrten Webbildern, eine mit gefälschtem Absender und lügendem Link, eine mit gefährlichem Anhang, ein Rundbrief mit Tabellenlayout.

## Dateien

| Datei | Inhalt |
| --- | --- |
| `scripts/build.mjs` | esbuild, bündelt alles in `index.html`, setzt die CSP mit Skript-Hash, `--check` vergleicht ohne zu schreiben, `--test` baut nach `/tmp`, nie in den Projektordner |
| `scripts/start.mjs` | kleiner Server nur auf `127.0.0.1`, Port 8317, liefert genau `index.html` unter `/` |
| `scripts/demo-files.mjs` | zeichnet das Bild und das PDF für das Probierpostfach, zur Bauzeit und bei jedem Lauf gleich |
| `src/shell.html`, `src/style.css` | Grundgerüst und Gestaltung |
| `src/zeichen.svg`, `src/hafen.svg` | das Zeichen und das Bild der Startseite, die Farben des Hafens stehen in `style.css` |
| `src/app.js` | Start, Zustand, Tastatur, Zeitgeber für den Abgleich |
| `src/ui/list.js` | Liste, nur sichtbare Zeilen im Dokument, flüssig bei 20.000 Nachrichten |
| `src/ui/folders.js`, `src/ui/reader.js`, `src/ui/compose.js`, `src/ui/accounts.js`, `src/ui/settings.js` | je eine Ansicht |
| `src/demo.js` | Inhalt des Probierpostfachs |
| `tests/ui.mjs` | Browsertest in Chromium, Firefox und WebKit. `office()` darin spielt Microsoft für ein echtes Konto: Anmeldeseite, Schlüssel und zwei Postfächer |
| `docs/Anmeldung.md` | der Eintrag bei Microsoft, Schritt für Schritt |
| `THIRD_PARTY_NOTICES.md` | Lizenztexte der eingebauten Pakete. Der Bau nimmt sie von hier in die Seite und bricht ab, wenn sie nicht mehr zu `node_modules` passen |

`src/ui/dom.js` importiert `shapes` aus `briefhafen:assets`. Das liefert ein kleines esbuild-Plugin aus `lucide-static`, nur die benutzten Symbole.

CSP der Seite: `default-src 'none'; script-src 'sha256-…'; style-src 'unsafe-inline'; img-src data: blob: https:; connect-src https://graph.microsoft.com https://login.microsoftonline.com https://outlook.office.com https://outlook.office365.com; frame-src 'self' blob:; form-action 'none'; base-uri 'none'; object-src 'none'`. Der Mailrahmen erbt sie, deshalb steht dort `https:` bei Bildern. Dass ab Werk trotzdem nichts geladen wird, sichert die engere Richtlinie im Rahmen, und der Browsertest weist es nach.

## Gestaltung

Ein Werkzeug, in dem man Stunden verbringt: ruhig, dicht, schnell. Eigene Handschrift statt Baukasten, aber kein Schmuck, der beim Lesen stört.

- Schrift des Systems, Zahlen in Spalten gleich breit. Zeilenhöhe der Liste in drei Dichten.
- Farbwelt Hafen bei klarem Wetter: tiefes Petrol als Leitfarbe, ein einziger warmer Signalton (Bojenorange) nur für Ungelesenes und Dringendes. Hell und dunkel gleichwertig, beide mit Kontrast nach WCAG AA.
- Eigenes Zeichen für Briefhafen als SVG, das auch bei 16 Pixeln lesbar ist. Die Startseite darf ein großes, sorgfältig gezeichnetes Bild tragen (SVG, Hafenbecken mit Briefen als Booten oder etwas Besseres), der Arbeitsbereich nicht.
- Absender mit Anfangsbuchstaben auf ruhigen, aus der Adresse abgeleiteten Farben.
- Trennlinien zwischen den Spalten lassen sich ziehen, auch mit den Pfeiltasten. Breiten werden gemerkt.
- Unter 1000 Pixeln zwei Spalten, unter 700 eine Spalte nach der anderen mit Zurück, das auch die Zurück-Taste des Browsers bedient. Tippziele dort mindestens 44 Pixel.
- Bewegung sparsam und kurz, bei `prefers-reduced-motion` keine.

## Tastatur

Pfeile und Pos1/Ende in der Liste, Eingabe öffnet, Leertaste blättert in der Nachricht. `n` neu, `r` antworten, `a` allen, `f` weiterleiten, `e` archivieren, `Entf` löschen, `u` ungelesen, `s` kennzeichnen, `/` suchen, `?` Übersicht. Einzelbuchstaben wirken nie in Eingabefeldern oder mit gedrückter Strg-, Cmd- oder Alt-Taste und lassen sich in den Einstellungen abschalten. Strg/Cmd+Eingabe sendet.

## Regeln, die leicht brechen

- Eine Änderung steht in der Datenbank, bevor die Anzeige sie als gesichert meldet.
- Entwürfe nie verlieren: Tab schließen, Fenster wechseln, Konto abgelaufen, zweiter Tab offen. Öffnet ein zweiter Tab denselben Entwurf, sagt er das und überschreibt nichts still.
- Abgleich und Postausgang laufen je Konto nur in einem Tab gleichzeitig (`navigator.locks`). Sonst geht eine Mail doppelt hinaus.
- `online`, `visibilitychange` und ein Zeitgeber (60 Sekunden sichtbar, 5 Minuten verborgen) stoßen den Abgleich an, nie zwei gleichzeitig.
- Fehlt IndexedDB oder schlägt sie fehl, steht das oben, und nichts wird als gesichert gemeldet.
- `window.onerror` und `unhandledrejection` werden sichtbar gemeldet, ohne Mailinhalt.
- Alles aus Mails und aus Graph ist fremde Eingabe. Nur `textContent` oder der Weg über `frame.js`.
- Anhänge beim Schreiben liegen als Blob in `drafts`, nicht als Data-URL.
- Eine Datei, die sich nicht fertig lesen lässt, hält nichts auf. Schließen wartet zwei Sekunden auf sie, sichert dann ohne sie und nennt ihren Namen. Senden wartet, sagt worauf, und geht weiter, sobald man sie herausnimmt.
- Solange eine Maustaste gedrückt ist, zeichnet `paint()` nicht neu, höchstens eine Sekunde lang. Sonst verschwindet das gedrückte Element, und der Klick geht verloren.

## Prüfung

`npm test` läuft weiter grün. `tests/ui.mjs` baut die Seite, öffnet sie per `file:` im Probierpostfach und spielt durch: lesen, Bilder gesperrt und geladen, Warnung sichtbar, ordnen mit Rückgängig, suchen, antworten, senden und zurückholen, Entwurf überlebt das Neuladen (dafür der echte Bestand mit `probeFetch` als Testweg, nur in der Testfassung), Tastatur, schmale Ansicht 390 Pixel, hell und dunkel mit axe-core ohne Verstöße. Alles rund um echte Konten läuft über einen kleinen Server auf `localhost`, mit echter Datenbank, echter Anmeldung und echtem `fetch`. Nur die Antworten von Microsoft sind nachgestellt, und jede andere Anfrage nach draußen lässt den Test scheitern. Testhilfen gehören nur in die Testfassung, die ausgelieferte Datei enthält sie nicht. Schalter `BROWSERS`, `STEPS`, `SHOTS` wie in `../knuellwurf/tests/ui.mjs`.

## Abweichungen beim Bauen

Aus dem ersten Teil (Ankommen, Lesen, Ordnen, Suchen):

- **Maildateien** gehen nicht durch `readFile`. Das gibt die ursprünglichen Bytes nicht zurück, und ohne sie gäbe es später weder Quelltext noch einen unveränderten Export. `app.js` zerlegt die Datei selbst und legt jede Mail zusätzlich als `raw` in `bodies` ab. Der Bestand wird dadurch etwa doppelt so groß.
- **Suche.** Gesucht wird in allem Geladenen des Kontos, Gelöscht und Junk nur dann, wenn man gerade darin steht. Der Server bekommt nur die freien Wörter, Bedingungen wie `von:` prüft Briefhafen danach selbst (`forServer` in `view.js`). Ein Suchwort ohne Wert filtert noch nicht, sonst wäre die Liste beim Tippen kurz leer.
- **Entf in Gelöscht und Junk** löscht nach Rückfrage endgültig. Die Rücktaste wirkt wie Entf, weil auf kleinen Mac-Tastaturen keine andere da ist. Strg/Cmd+P druckt die offene Nachricht statt der ganzen Seite.
- **Breite Rundbriefe** werden als Ganzes verkleinert, bis sie in die Spalte passen, höchstens auf die Hälfte. Vorher war auf dem Telefon der rechte Rand abgeschnitten.
- **Fehler in `frame.js` behoben:** DOMPurify hatte `width`, `align`, `bgcolor` und ähnliche Angaben mit entfernt, Tabellenlayouts fielen auseinander.
- **axe-core** läuft beim offenen Kontextmenü ohne die Regel `region`. Das Menü hängt wie ein Dialog am Ende der Seite und nimmt den Fokus an sich, ein eigener Seitenbereich darum würde nichts erklären. Alle anderen Ansichten werden mit allen Regeln geprüft.

Aus dem zweiten Teil (Schreiben, Senden, Konten, Einstellungen):

- **Unterbau, vier Fehler behoben,** jeder mit einem Test, der vorher rot war. Der Postausgang schickte eine Nachricht noch hinaus, die ein anderer Tab gerade zurückgeholt hatte. Ein herausgenommener Anhang eines fortgesetzten Entwurfs ging trotzdem mit. Der Text eines anderswo geänderten Entwurfs blieb alt. Ein geänderter Zeitraum wirkte nicht auf schon abgeglichene Ordner. Der erste Punkt brauchte `change(tabelle, schlüssel, f)` in `store.js` und `model.js`: nachsehen und schreiben in einem Schritt, damit kein anderer Tab dazwischenkommt.
- **Unterbau, zwei Kleinigkeiten:** `store.js` meldete beim Speichern immer nur „abgebrochen“ statt des Grundes, dadurch fehlte der Hinweis auf den vollen Speicher oder das private Fenster. `clear()` ist neu, für „Alles Örtliche löschen“.
- **Notkopie in `localStorage`.** Was beim Schließen eines Tabs in die Datenbank geschrieben wird, geht in WebKit immer und in Chromium meistens verloren, gemessen. Deshalb legt `stash()` in `compose.js` den Text zusätzlich dort ab. Der nächste Start holt ihn in die Entwürfe und löscht die Kopie. Anhänge brauchen das nicht, sie werden beim Hinzufügen gesichert.
- **Entwürfe bleiben hier, bis sie gesendet werden.** Eine halbfertige Fassung ständig ins Postfach zu schieben, brächte bei zwei Geräten genau die Doppelungen, die der Plan verbietet. In den Listen stehen sie bei den Entwürfen des Kontos.
- **Zwei Tabs, ein Entwurf.** Der zweite Tab fragt, ob er übernehmen soll. Der erste sichert dann und schließt. Antwortet er nicht, nimmt sich der zweite den Entwurf nach drei Sekunden, und was der erste später noch schreibt, landet als eigener Entwurf daneben.
- **Antworten auf Maildateien** gehen als neue Nachricht mit eigenem Zitat hinaus, denn Microsoft kennt die ursprüngliche nicht. Beim Empfänger hängt sie deshalb womöglich nicht im selben Gespräch.
- **Wartende Nachrichten** öffnen sich zum Lesen. Hätte schon das Ansehen sie zurückgeholt, ginge manche Mail nie hinaus. Zurückholen ist ein eigener Knopf. Was unterwegs oder unklar ist, lässt sich weder zurückholen noch löschen.
- **Schreiben in der Lesespalte** statt in einem schwebenden Fenster. Liste und Ordner bleiben daneben benutzbar.
- **Auf dem Telefon** stehen die Knöpfe für den Text über der Tastatur, gemessen über `visualViewport`. Geprüft ist das nur mit nachgestellter Tastatur, nicht auf einem Gerät.
- **„Alle Posteingänge“** ist ein Ordner ohne eigene Daten (`ALL` in `app.js`). Beim Schreiben aus ihm heraus gilt das erste verbundene Konto, unter „Von“ lässt es sich ändern.
- **Kleine Änderungen am ersten Teil.** Die Tastenübersicht ist vom Fuß der Ordnerspalte in die Einstellungen gezogen, dort unten stehen jetzt Abgleichen, Öffnen und Einstellungen. Über der Liste gibt es auf schmalen Bildschirmen einen Knopf zum Schreiben. Hinweise auf der Startseite lagen unter dem Bild und ließen sich nicht anklicken, das ist behoben. Die hinteren Karten bei mehreren markierten Zeilen waren halb durchsichtig und damit zu blass zum Lesen, jetzt sind sie deckend.
- **Rückgängig im Text** prüft der Browsertest in WebKit nicht. Dort nimmt Cmd+Z ohne sichtbares Fenster auch auf einer leeren Seite alles auf einmal zurück.
- **Anhänge in WebKit** prüft der Browsertest in einem privaten Fenster und mit einem dauerhaften Profil, aber nur mit kleinen Dateien. Den Inhalt großer Hochladestücke gibt Playwright dort nicht heraus.

Aus den drei Prüfungen (45 Befunde, je mit einem Test, der vorher rot war, wo es sich nachstellen ließ):

- **Postausgang.** Bleibt die Antwort auf „Senden“ aus, steht die Nachricht bis zu fünf Minuten auf `unsure`, und Briefhafen sieht bei jedem Abgleich nach. Erst danach hält es sie an und überlässt die Entscheidung dem Menschen. Vorher galt schon nach drei Sekunden als nicht gesendet, was bei Microsoft noch in der Schlange lag. Die Zeit des Versuchs steht in `attemptedAt`. Vor jedem weiteren Versuch fragt `look()`, ob die Fassung im Postfach noch ein Entwurf ist.
- **Entwürfe aus dem Postfach.** `seen` hält den `changeKey` der letzten bekannten Fassung fest, beim Fortsetzen und nach jeder eigenen Änderung neu. Vor jedem Versuch wird verglichen, auch nach einem Fehlversuch und nach jeder Wartezeit, die Microsoft verlangt. Das gilt ebenso für Kopien, die Briefhafen selbst angelegt hat, denn auch die kann jemand am Telefon weiterschreiben. Ist die Fassung eine andere, wird die von hier samt Anhängen ein eigener Entwurf und hält an.
- **Ging die Antwort auf eine eigene Änderung verloren,** ist unklar, von wem die neue Fassung stammt. Bei einem Anhang lässt sich das klären: Steht noch derselbe Text da (`words`) und nur, was dort hingehört, war es der eigene. Beim Text nur an einer selbst angelegten Kopie, siehe unten, sonst hält Briefhafen an und lässt beide liegen. Der Text kommt deshalb erst, wenn alle neuen Anhänge oben sind. Herausgenommene Anhänge verschwinden dort ganz zum Schluss, damit eine Fassung vom Telefon bis dahin nichts verloren hat. Weggeräumt wird eine alte Kopie nur, wenn sie noch ein Entwurf ist und den bekannten `changeKey` trägt.
- **Anhänge beim Weiterleiten.** Kopien haben bei Microsoft neue Schlüssel. Gleichnamige sind deshalb nicht zu unterscheiden, sobald einer davon herausgenommen ist. Dann holt `plan()` die gewünschten aus der ursprünglichen Nachricht, deren Schlüssel im Entwurf unter `origin` stehen.
- **Der eigene Text steht ganz vorn**, vor dem Zitat und auch vor dessen `<html>`. Die Stelle im fremden Zitat zu suchen, ging bei `<body>` in einem Kommentar oder Stil schief.
- **Alle Ordner werden geladen**, im Hintergrund und einer nach dem anderen, danach nur die, deren Zahlen sich geändert haben. Vorher kannte die Suche nur, was man schon geöffnet hatte. Beim Öffnen einer Nachricht fragt Briefhafen die Liste der Anhänge immer ab, weil `hasAttachments` Dateien verschweigt, die als eingebettet gelten. Nach jeder Seite fragt der Abgleich, ob jemand wartet: eine fällige Mail, ein angeklickter Ordner, eine Änderung. Dann bricht er ab und macht gleich danach dort weiter, wo er war.
- **Richtungszeichen** und andere unsichtbare Zeichen nimmt `clean()` in `check.js` aus Namen, Adressen, Betreff und Dateinamen, ehe sie gespeichert werden. Verglichen wird in der strengeren Form `bare()`: ohne alles Unsichtbare und mit NFKC, damit ein ＠ in voller Breite als @ gilt. Angezeigt wird diese Form nur im Text einer Warnung. Nummerierte Überschriften wie „1.会社概要“ zählen nicht als Adresse, ebenso wenig „12.Mai“ und „Dr.Meier“. Muster, die sich an absichtlich langen Zeichenketten festliefen, sind durch solche mit gleichmäßigem Aufwand ersetzt.
- **Anhänge sichern, wenn die Seite als Datei offen ist.** Manche Browser geben allen Dateien der Platte denselben Speicher und führen als Seite aus, was sie nicht kennen, Safari sogar eine DOCX. Ohne Nachfrage gehen deshalb nur die Typen aus `SAFE` in `check.js` hinaus, und nur wenn vor der Endung ein Name steht. Eine Datei, die bloß „.txt“ heißt, hat für das System keine Endung. Gemessen ist die Liste mit HTML unter falschem Namen in allen drei Browsern. Auch „Als EML sichern“ fragt dort. Verhindern lässt sich das auf `file:` nicht, deshalb steht es in den Einstellungen und im README.
- **Reihenfolge in `write()`.** Weist WebKit einen Datensatz ab, nachdem ein anderer Auftrag desselben Schritts schon durch war, bleibt der ganze Schritt für immer offen, und alles Weitere wartet darauf. Gemessen in Playwrights WebKit mit Blobs im privaten Fenster. `store.js` schreibt deshalb erst und löscht danach. Seit Dateien als Bytes in der Datenbank liegen, ist der Anlass weg, die Reihenfolge bleibt.
- **Kopf im Ausdruck.** Er steckt in einem Schattenbaum mit eigenen Regeln, damit Stile aus der Mail ihn nicht verändern. Eine Mail, die sich über die ganze Seite legt, kann ihn weiter verdecken.
- **Markieren ohne Tastatur.** Im Menü für die Reihenfolge steht „Nachrichten markieren“. Danach markiert jeder Klick, bis man es mit dem Kreuz beendet, auf jeder Breite. Ohne Maus sind die Kästchen immer zu sehen.
- **Schmale Lesespalte.** Unter 440 Pixeln verschwinden Junk, Ungelesen und Allen antworten aus der Leiste, unter 340 auch Verschieben. Im Menü daneben stehen sie weiter. Beim Verkleinern des Fensters geben die anderen Spalten nach, bis der Nachricht 440 Pixel bleiben.
- **Testhilfen des nachgestellten Postfachs** (`log`, `fail`, `expireDelta`) sind nur noch in der Testfassung.

Aus zwei weiteren Prüfungen (17 Befunde):

- **Nachsehen vor jedem Schritt.** `current()` in `outbox.js` liest erst die Liste der Anhänge und dann die Fassung. Ist die Fassung danach die bekannte, gilt auch die Liste. Das geschieht zu Beginn jedes Versuchs, nach dem Hochladen und noch einmal zwischen dem eigenen Text und `/send`. Eine Nachricht kostet dadurch zwei Anfragen mehr. Zwischen dem letzten Blick und dem nächsten Aufruf bleibt eine Lücke von der Länge einer Anfrage. Ob Microsoft sie mit `If-Match` schließen ließe, ist nicht gemessen.
- **Wiederholt wird nur nach einem Blick.** Kam auf eine Änderung keine Antwort, muss an der eigenen Kopie der alte Text stehen oder schon der neue. Verglichen wird dafür mit `gist()`: ohne Auszeichnung, Leerraum und Namen, weil Microsoft daran selbst etwas ändert.
- **Gesendet heißt: diese Fassung.** Ist der Entwurf im Postfach keiner mehr, zählt die Nachricht nur dann als gesendet, wenn dort der Text von hier steht. Sonst hält sie mit einem Hinweis an.
- **Fortgesetzte Entwürfe** nehmen Empfänger, Betreff und Wichtigkeit aus derselben Antwort wie den Text (`head` in `bodies`). Die Liste kann älter sein. `had` merkt sich, welche Anhänge beim Öffnen dran waren.
- **Alte Kopien wegräumen** geht nur einzeln je Paket und ohne blinde Wiederholung. Musste das Paket warten, sieht der nächste Abgleich neu nach.
- **Ganzer Ordner neu gelesen.** Ehe etwas als verschwunden gilt, folgt der Abgleich dem neuen Delta-Link noch einmal. Was während des Lesens hineingeschoben wurde, steht erst dort. Die Zahlen des Ordners gelten vom Beginn des Lesens an.
- **Zwei Tabs.** Wer einen Ordner anklickt, ruft das über einen `BroadcastChannel` aus. Der Tab, der gerade abgleicht, macht nach der laufenden Seite Platz. Gefragt wird erst nach einer Seite, sonst kämen die übrigen Ordner bei ständigen Änderungen nie an die Reihe.
- **Entferntes Postfach.** `store.js` prüft in derselben Transaktion, ob es das Konto noch gibt, und nimmt das Geschriebene sonst gleich wieder heraus. Das gilt auch für andere Tabs und für „Rückgängig“.
- **Weiterschreiben nach „Senden“.** Solange noch gelesen oder gesichert wird, merkt sich `compose.js`, was beim Drücken dastand. Hat sich das geändert, geht nichts hinaus, bis man noch einmal drückt.
- **Links.** `linkLies()` prüft den Text mit und ohne schmale Abstände, liest fremde Punkte wie `۰` zwischen lateinischen Buchstaben als Punkt und verlangt nach `https://` oder `www.` eine lesbare Adresse. Was in einem Link versteckt ist, sieht erst die fertige Seite: `readable()` in `frame.js` fragt Größe, Farbe und Sichtbarkeit ab, höchstens 300 Millisekunden je Nachricht. Text aus Stilregeln (`::before`, `::after`) wird in Links unterdrückt. Überdeckter Text und Schrift in der Farbe eines Bildes dahinter fallen nicht auf.
- **`xn--` im Absender** wird entziffert. Deutsche Umlaute warnen nicht mehr, fremde Buchstaben und Unlesbares schon.
- **Mehrere Dateien auf einmal.** Eine unlesbare nimmt die anderen nicht mehr mit. Sie wird genannt, und eine wartende Nachricht geht nicht ohne sie hinaus.
- **Nebenbei gefunden:** Eine offene Nachricht im Postausgang wurde leer, sobald sich ihr Zustand änderte. `reader.js` zeichnete sie neu und klappte sie dabei zu.
- **Dateien liegen als Bytes im Bestand, nicht als Blob.** In WebKit war ein gesicherter Anhang manchmal nicht mehr lesbar (`NotFoundError`), nachdem der Entwurf gelesen und neu geschrieben worden war, in 13 von 48 Läufen. `fileOf()` in `store.js` merkt sich zu jedem Blob seine Bytes, geschrieben werden nur die, beim Lesen entsteht daraus wieder ein Blob. Wer eine Datei an einen Entwurf hängt, muss sie mit `fileOf()` anlegen. Damit gehen Anhänge auch im privaten Fenster von WebKit, wo Blobs gar nicht angenommen werden. Der Preis: Jedes Lesen der Entwürfe holt ihre Dateien ganz in den Arbeitsspeicher, und jedes Sichern schreibt sie neu. Mit vielen großen Dateien ist das nicht gemessen.

Aus der Schlussprüfung (sieben Befunde, einer davon der verschwundene Anhang):

- **Die Fassung gilt erst als bekannt, wenn `attach()` ihre Anhänge gesehen hat.** Vorher stand sie schon im Bestand, und nach einem Netzausfall zur falschen Zeit ging eine am Telefon angehängte Datei verloren.
- **Eigene Antworten und fremde Anhänge.** Eine Antwort bringt aus der ursprünglichen Nachricht nur die Bilder im Text mit, eine Weiterleitung alles. Nur was darüber hinausgeht oder beim Weiterleiten fehlt, gilt als fremd. Vorher hielt eine Antwort auf eine Mail mit Anhang schon an, wenn am Telefon jemand ihre Kopie kennzeichnete.
- **Auf eine Änderung antwortet Microsoft „gibt es nicht“.** Dann verschwindet die Nachricht samt Text auch hier. Der Abgleich hatte ihr Entfernen übergangen, weil die Änderung noch wartete.
- **Postfach entfernen** ruft wie ein Ordnerklick seinen Vorrang aus. Ein ladender anderer Tab macht nach der laufenden Seite Platz.
- **Adressen in Adressen,** etwa von Webarchiven oder Bibliotheken, zählen zum Pfad der ersten und lösen keine Warnung mehr aus.
- **Bekannte Fehlwarnung:** Besteht ein Linktext nur aus „inkl. MwSt.“, „Bd. II“ oder Ähnlichem und steht darin ein schmales statt eines gewöhnlichen Leerzeichens, warnt Briefhafen. Ohne diesen Durchgang kämen Täuschungen mit schmalen Abständen durch.

Nur am nachgestellten Postfach gesehen und vor dem ersten echten Konto zu messen: ob `changeKey` sich auch beim Lesen oder Kennzeichnen ändert (dann entstünde ein zweiter Entwurf ohne Not, verloren ginge nichts), ob er sich nach einer eigenen Änderung noch einmal von selbst ändert, ob der Text einer Nachricht beim Anhängen einer Datei Zeichen für Zeichen gleich bleibt (sonst hielte jede Mail mit Anhang an), ob die Schlüssel der Anhänge gleich bleiben, auch auf dem Weg in den Papierkorb und zurück, ob ihre Namen nach dem Hochladen unverändert sind (sonst hielte auch das jede Mail mit Anhang an), ob der Text in der Antwort auf eine Änderung derselbe ist wie beim nächsten Lesen, wie weit der Text der gesendeten Nachricht von dem des Entwurfs abweicht (`gist()` übergeht nur Auszeichnung, Leerraum und die Namen zu den Adressen, bei jeder anderen Abweichung hielte eine Mail an, deren Antwort auf „Senden“ verloren ging, obwohl sie hinaus ist), was Microsoft aus Text vor `<html>` macht, wie lange `/send` nacharbeitet und ob die gesendete Nachricht danach gleich unter ihrer alten Kennung zu finden ist. Geht die Antwort auf das Anlegen eines Entwurfs verloren, bleibt im Postfach ein leerer Entwurf liegen. Ihn wiederzufinden, brauchte ein eigenes Kennzeichen, und wie sich das bei Microsoft verhält, ist ebenfalls nicht gemessen.

## Wo neue Befehle hingehören

Knöpfe, Menüs, Tasten, die Übersicht mit `?` und die Karten der Startseite kommen aus einer Tabelle in `app.js`. Neue Einträge trägt `app.register({ id: { label, icon, key, hint, when, run } })` ein. Was dort fehlt, ist nirgends zu sehen.

`when` und `run` bekommen das Ziel `{ message, messages, heads, rows }`. `message` ist die eine gemeinte Nachricht oder `null`, `messages` alle gemeinten, `heads` die neueste je Zeile. Örtliche Entwürfe kommen als Nachrichten mit `local: true` und `state` hinein, sie haben keinen Platz auf dem Server.

- Neue Symbole kommen in die Liste `ICONS` in `scripts/build.mjs`, sonst bricht der Bau ab.
- In der Testfassung steht `window.briefhafen = { app, trialGraph }` bereit.
