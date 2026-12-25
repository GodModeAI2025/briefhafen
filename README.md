# Briefhafen

Post, Kalender, Adressbuch, Aufgaben und Notizen in einer einzigen HTML-Datei. Der Browser spricht direkt mit Microsoft 365 oder Outlook.com. EML und mbox lassen sich auch ohne Konto öffnen.

**Stand 0.3.0** · Die Tests arbeiten mit nachgestellten Microsoft-Postfächern. Die Anmeldung in einem echten Mandanten, die Exchange-Freigaben und der Versand an echte Empfänger sind noch nicht erprobt. Prüfe insbesondere bei privaten Microsoft-Konten zuerst mit einer Testnachricht, ob die Mail ankommt.

**Öffentliche Vorschau** · Nutze auf GitHub Pages das Probierpostfach. Für vertrauliche Daten brauchst du eine eigene, ausschließlich für Briefhafen genutzte Webadresse oder den lokalen Start. Andere Projekte unter derselben Domain können auf denselben Browserspeicher zugreifen.

## Ausprobieren

`index.html` öffnen, zum Ausprobieren reicht ein Doppelklick. Für echte Post nimm `npm start` oder eine eigene Adresse, [der Grund steht unten](#wo-deine-post-liegt). Die Startseite bietet drei Wege an:

- **Probierpostfach.** Ein Postfach voll erfundener Nachrichten. Alles lässt sich bedienen, auch das Senden, aber nichts verlässt den Rechner, und nach dem Schließen ist alles weg.
- **Maildateien.** EML und mbox, auch durch Hineinziehen. Damit liest du zum Beispiel ein altes Archiv.
- **Microsoft-Konto.** Braucht eine Adresse mit `https` oder `http://localhost` und einen kostenlosen Eintrag bei Microsoft. [docs/Anmeldung.md](docs/Anmeldung.md) führt Schritt für Schritt hindurch, auch was du deiner IT schicken kannst. Auf dem eigenen Rechner reicht `npm start`.

## Was geht

**Lesen.** Ordner, Liste und Nachricht nebeneinander, auf dem Telefon nacheinander. Gespräche stehen zusammen. Bilder aus dem Netz bleiben gesperrt, bis du sie für diese eine Nachricht lädst. Briefhafen warnt, wenn der angezeigte Absender nicht zur Adresse passt oder ein Link woanders hinführt, als er behauptet, und fragt nach, bevor du gefährliche Dateitypen sicherst.

**Ordnen.** Archivieren, löschen, verschieben, kennzeichnen, Junk, auch mehrere auf einmal und mit Ziehen. Fast alles lässt sich zurücknehmen. Wo nicht, wird vorher gefragt.

**Suchen.** Im Geladenen sofort beim Tippen, auch mit `von:`, `betreff:`, `hat:anhang` oder `vor:1.11.2026`. Ältere Post findet die Suche auf dem Server.

**Schreiben.** Antworten, weiterleiten, Anhänge bis zusammen 34 MB, Bilder im Text, Signatur je Postfach, Vorschläge für Empfänger aus der geladenen Post. Entwürfe aus dem Postfach lassen sich fortsetzen.

**Auf einem zweiten Gerät weiterschreiben.** Während du tippst, sichert Briefhafen den Entwurf lokal. Wähle die Wolke „Im Postfach sichern“ und bestätige das angezeigte Postfach. Der Entwurf darf noch ohne Empfänger sein. Warte die Bestätigung ab. Danach findest du ihn im Ordner „Entwürfe“ des Kontos, auch in Outlook. Jede weitere Bearbeitung bleibt bis zum nächsten ausdrücklichen Sichern oder Senden lokal. Bei einem Abbruch kann schon ein Teil im Postfach liegen. Prüfe dann beide Fassungen, bevor du es erneut versuchst.

**Senden.** Nach „Senden“ hast du zehn Sekunden, um die Nachricht zurückzuholen, einstellbar von null bis dreißig. So lange muss ein Tab offen bleiben. Reißt beim Senden die Verbindung ab, fragt Briefhafen erst bei Microsoft nach, ob die Mail schon draußen ist. Das kann ein paar Minuten dauern. Bleibt es unklar, entscheidest du, ob sie noch einmal hinausgeht.

**Mehrere Postfächer.** Ab dem zweiten gibt es einen gemeinsamen Posteingang. Unter Einstellungen kannst du Ordner und Unterordner anlegen, umbenennen, verschieben und leere eigene Ordner löschen. Das Menü einer Nachricht bietet Kategorien, auch für eine Mehrfachauswahl. Mit `kategorie:"Rote Liste"` findest du die passenden Mails im geladenen Bestand.

**Freigegebene Postfächer.** Öffne in den Einstellungen unter deinem verbundenen Arbeits- oder Schulkonto „Freigegebenes Postfach öffnen“. Du benötigst [Exchange-Rechte](docs/Anmeldung.md#freigegebenes-postfach). Achte auf das Feld „Von“. Andere mit Zugriff können auch Entwürfe und gesendete Nachrichten sehen. Vor dem Versand nennt Briefhafen den Absender noch einmal.

**Wiedervorlage.** Öffne in der Nachricht das Menü und wähle „Wiedervorlage“. Die Mail bleibt im Ordner. Die Uhrzeit ist nur in diesem Browser gespeichert. Unter „Einstellungen“ findest du die „Wiedervorlagen“ zum Öffnen, Ändern und Entfernen. Für einen Eintrag in Microsoft To Do wähle stattdessen „Aufgabe aus Nachricht“.

**Versand planen.** Im Schreibfenster „Später senden“ wählen. Bis zum Versand kannst du die Mail über den Postausgang zurückholen. Die Uhr läuft im Browser. Ist der Tab zum Termin geschlossen, geht die Mail frühestens beim nächsten Start mit verbundenem Konto hinaus.

## Weitere Bereiche

Jeder Bereich wird in den Einstellungen pro Postfach einzeln aktiviert. Beim ersten Mal bittet Briefhafen um die [passende Berechtigung](docs/Anmeldung.md). Das Probierpostfach hat alle Bereiche schon eingeschaltet.

- **Kalender** mit Tag, Woche, Monat, Liste und Suche. Klicke ins Zeitraster oder drücke `N` für einen Termin. Einzelne Vorkommen und Serien lassen sich bearbeiten. Vor einer Einladung, Änderung oder Absage zeigt Briefhafen, wer eine Nachricht erhalten kann. Auf eine Einladung kannst du auch aus der Mail heraus antworten.
- **Frei/Gebucht** für Arbeits- und Schulkonten. Trage bei einem neuen Termin Gäste und bei Bedarf Räume ein. „Frei/Gebucht prüfen“ fragt die Belegung der angegebenen Adressen bei Microsoft ab. Ein Klick auf eine freie Uhrzeit übernimmt sie mit gleicher Dauer. Das verschickt keine Einladung und reserviert keinen Raum.
- **Kontakte** mit Suche, Adressen, Telefon, Firmendaten und Kategorien. Beim Verfassen erscheinen sie vor Vorschlägen aus dem bisherigen Schriftverkehr.
- **Aufgaben** aus Microsoft To Do mit Liste, Fälligkeit, Priorität, Erinnerung und „Erledigt“. Fällige Termine und Aufgaben erscheinen im offenen Tab. Du kannst sie später erneut anzeigen lassen oder schließen. Systemmeldungen sind optional und brauchen eine Freigabe im Browser.
- **Notizen** aus Outlook lassen sich lesen, schreiben, ändern und löschen. Eine Änderung am Text einer formatierten Notiz braucht eine Bestätigung, weil dabei Formatierung und Bilder verloren gehen können. OneNote öffnet Notizbücher, Abschnitte und Seiten zum Lesen.
- **Aus einer Mail** kannst du über das Menü einen Termin, einen Kontakt, eine Aufgabe oder eine Notiz erstellen.
- **Regeln und Abwesenheit** in den Kontoeinstellungen. Neue Regeln können nach Absender und Text im Betreff filtern, Nachrichten verschieben und als gelesen markieren. Komplexe Regeln bearbeitest du in Outlook. Automatische Antworten können befristet sein, mit eigener Nachricht für externe Empfänger. Diese Einstellungen liegen bei Microsoft und wirken auch nach dem Schließen des Tabs. Durch Ausschalten des Zugriffs werden aktive Regeln und Antworten dort nicht beendet.

Schon geladene Inhalte bleiben ohne Netz lesbar. Änderungen an Terminen, Kontakten, Aufgaben und Notizen warten im Browser auf die nächste Verbindung. Postfachregeln, Ordnerverwaltung und automatische Antworten brauchen eine Verbindung.

Die Tasten stehen unter `?`.

## Was nicht geht

- **IMAP, POP3 und SMTP.** Eine Webseite darf solche Verbindungen nicht aufbauen. Andere Anbieter als Microsoft bleiben deshalb außen vor.
- **Weitere Outlook-Funktionen.** Einzelne freigegebene Ordner ohne Vollzugriff, Adressbuch und Kalender eines gemeinsamen Postfachs, Add-ins und das Bearbeiten von OneNote-Seiten fehlen.
- **S/MIME und PGP.** Verschlüsselte Mails kann Briefhafen nicht öffnen.
- **Ein Kennwort für die örtliche Kopie.** Siehe unten.
- **Post im Hintergrund.** Lokaler Versand, Abgleich und Erinnerungen brauchen einen offenen Tab. Bei angehaltenen Hintergrundtabs können sie sich verspäten.
- **Automatischer Abgleich beim Tippen.** Unfertige Texte werden nur auf deinen ausdrücklichen Wunsch ins Postfach übertragen.

## Wo deine Post liegt

Geladen werden Absender, Betreff und die ersten Worte der letzten 90 Tage, wahlweise 30 oder 365, erst Posteingang, Entwürfe und Gesendet, danach die anderen Ordner. Der ganze Text einer Nachricht kommt, sobald du sie öffnest. Die geladene Post, Entwürfe und die Daten der aktivierten Bereiche liegen **unverschlüsselt** in der Datenbank dieses Browsers. Wer an dein Benutzerkonto auf dem Rechner kommt, kann es lesen, ebenso jede Erweiterung, der du Zugriff auf alle Seiten gibst.

- Verbindungen gibt es nur zu Microsoft: `graph.microsoft.com`, `login.microsoftonline.com` und für große Anhänge `outlook.office.com` und `outlook.office365.com`. Eine Regel in der Seite (Content Security Policy) sperrt alle anderen. Bilder aus dem Netz sind die Ausnahme, und die lädst du selbst. Der Absender kann daran sehen, dass du die Mail geöffnet hast.
- Es gibt keine Statistik und keine Fehlerberichte.
- Dein Kennwort sieht Briefhafen nie. Der Schlüssel, den Microsoft nach der Anmeldung ausstellt, liegt im Tab und verschwindet mit ihm.
- Browser räumen auf. Safari löscht die Daten einer Webseite, die sieben Tage nicht benutzt wurde, andere bei knappem Platz. Post, die bei Microsoft liegt, kommt beim nächsten Abgleich wieder, ein nicht gesendeter Entwurf nicht.
- In einem privaten Fenster ist nach dem Schließen alles weg.
- **Als Datei geöffnet ist deine Post schlecht geschützt.** Chrome, Edge und Safari geben allen Seiten, die du von der Platte öffnest, denselben Speicher. Eine Datei aus einem Anhang, die als Seite läuft, könnte dort alles lesen und löschen, was Briefhafen gesichert hat. Dazu muss sie nicht HTML heißen, in Safari reicht der Name einer Word-Datei. Firefox trennt das ab Werk. Mit `npm start` oder unter einer eigenen Adresse mit `https` gibt es das Problem nicht.
- Die Datei auf der Platte und die Seite unter einer Webadresse haben getrennte Speicher.
- „Alles Örtliche löschen“ in den Einstellungen räumt vollständig auf. Bei Microsoft ändert das nichts.

Willst du Briefhafen ins Netz stellen, gib ihm eine eigene Adresse. Seiten unter derselben Adresse teilen sich den Speicher und könnten die Post mitlesen.

## Entwicklung

Node.js ab Version 22.

```
npm ci --ignore-scripts
npm run build                    # erzeugt index.html
npm run build -- --check         # passt index.html zu den Quellen?
npm test                         # Abgleich, Postausgang, Anmeldung, Prüfregeln
npx playwright install chromium firefox webkit   # einmalig für den Browsertest
npm run test:ui                  # alles in drei Browsern
npm start                        # http://localhost:8317/ für die Anmeldung
```

Der Browsertest kennt drei Schalter: `BROWSERS=firefox` nimmt nur diesen Browser, `STEPS="^Zwei Tabs"` nur passende Abschnitte, `SHOTS=/tmp/bilder` legt Bildschirmfotos ab. Er spielt Microsoft selbst und schickt keine Anfrage hinaus.

Wie alles zusammenhängt und warum, steht im [Bauplan](docs/Bauplan.md). `index.html` ist gebaut und wird nicht von Hand geändert.

## Herkunft

Der Funktionsumfang orientiert sich an [MailCraft](https://github.com/UCSLabs/mailcraft) (MIT oder Apache 2.0). Briefhafen ist ein eigenes Projekt und wird von UCS Labs weder herausgegeben noch unterstützt. Code ist nicht übernommen, Näheres in [HERKUNFT.md](HERKUNFT.md). Mit Microsoft hat Briefhafen nichts zu tun, außer dass es dessen öffentliche Schnittstelle benutzt.

Eingebaut sind DOMPurify, postal-mime und Zeichen aus Lucide, ihre Lizenzen stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
