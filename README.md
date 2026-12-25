# Briefhafen

Post, Kalender, Adressbuch, Aufgaben und Notizen in einer einzigen HTML-Datei. Der Browser spricht direkt mit Microsoft 365 oder Outlook.com. EML und mbox lassen sich auch ohne Konto öffnen.

**Stand 0.4.0** · Die Tests arbeiten mit nachgestellten Microsoft-Postfächern. Die Anmeldung in einem echten Mandanten, die Exchange-Freigaben und der Versand an echte Empfänger sind noch nicht erprobt. Prüfe insbesondere bei privaten Microsoft-Konten zuerst mit einer Testnachricht, ob die Mail ankommt.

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

## Dateien mit anderen Programmen austauschen

- **Termine** über „ICS-Datei öffnen“ im Kalender übernehmen. Wähle eine einzelne Veranstaltung und prüfe Zeit, Zielkalender und Inhalt im Editor. Erst „Speichern“ legt eine neue Kopie an. Gäste werden nicht übernommen. Serien, Absagen und Antworten sind hier ausgeschlossen. „Termin als ICS“ schreibt eine einzelne Kopie mit Titel, Zeit, Ort und Kennzeichen „privat“. Die Datei enthält weder Teilnehmerliste noch Beschreibung.
- **Kontakte** über „vCard öffnen“ ansehen und gezielt anlegen. Briefhafen liest vCard 3.0 und 4.0. „vCard sichern“ schreibt eine vCard 3.0 mit geschäftlichen Kontaktdaten, allen E-Mail-Adressen und der Mobilnummer. Prüfe diese Angaben vor der Weitergabe. Privatnummern, weitere Anschriften, Geburtstag, Spitzname und Notiz sind optional.
- **Aufgaben** über „Aufgabe als Datei“ in eine JSON-Datei im Format `arbeitsschritte/1` übernehmen. Titel, Fälligkeit, Priorität und Status reisen mit. Die Beschreibung kommt nur auf Wunsch hinzu. Die Datei enthält weder Mailverweise noch Anhänge. Das ist eine einzelne Übergabe ohne laufenden Abgleich. Der Import solcher Aufgabendateien ist in Briefhafen nicht vorgesehen.

Für ICS und VCF kannst du auch eine Datei ins Fenster ziehen oder den passenden Anhang einer Mail öffnen. Ein Kalender bzw. die Kontakte müssen im gewählten Konto eingeschaltet sein. Briefhafen liest pro Datei bis zu 1.000 Einträge in UTF-8 und höchstens 2 MiB. Du übernimmst jeweils einen Eintrag. Exporte und heruntergeladene Anhänge liegen außerhalb des lokalen Kennwortschutzes.

## Was nicht geht

- **IMAP, POP3 und SMTP.** Eine Webseite darf solche Verbindungen nicht aufbauen. Andere Anbieter als Microsoft bleiben deshalb außen vor.
- **Weitere Outlook-Funktionen.** Einzelne freigegebene Ordner ohne Vollzugriff, Adressbuch und Kalender eines gemeinsamen Postfachs, Add-ins und das Bearbeiten von OneNote-Seiten fehlen.
- **S/MIME und PGP.** Verschlüsselte Mails kann Briefhafen nicht öffnen.
- **Post im Hintergrund.** Lokaler Versand, Abgleich und Erinnerungen brauchen einen offenen, entsperrten Tab. Bei angehaltenen Hintergrundtabs können sie sich verspäten.
- **Automatischer Abgleich beim Tippen.** Unfertige Texte werden nur auf deinen ausdrücklichen Wunsch ins Postfach übertragen.

## Wo deine Post liegt

Geladen werden Absender, Betreff und die ersten Worte der letzten 90 Tage, wahlweise 30 oder 365, erst Posteingang, Entwürfe und Gesendet, danach die anderen Ordner. Der ganze Text einer Nachricht kommt, sobald du sie öffnest. Die lokale Kopie liegt zunächst **unverschlüsselt** im Browser. Wer Zugang zu deinem Benutzerkonto auf dem Rechner hat, kann sie lesen.

### Kennwortschutz

1. Wähle auf der Startseite oder unter „Einstellungen“ im Abschnitt „Dieser Browser“ die Schaltfläche „Kennwortschutz einrichten“. Das geht schon vor der ersten Anmeldung. Sobald du eigene Post öffnest, fragt Briefhafen einmal nach und merkt sich ein Nein. Die Probierdaten bleiben im Arbeitsspeicher.
2. Sichere offene Änderungen und schließe andere Briefhafen-Tabs, auch ältere Fassungen. Gib ein eigenes Kennwort mit mindestens zwölf Zeichen ein. Bewahre den einmal gezeigten Ersatzschlüssel getrennt auf. **Ohne beide Zugangsmöglichkeiten gehen die lokalen Inhalte verloren.** Die letzte Möglichkeit „Beides verloren?“ löscht die örtlichen Daten nach Rückfrage.
3. Bestätige erst jetzt „Schutz einschalten“. Briefhafen prüft jeden Eintrag beim Umschreiben. Bei einem Schreibfehler bleibt der vorherige Datenbestand erhalten. Nach der ersten Umstellung braucht dieser Browser mindestens Briefhafen 0.4, auch wenn du den Schutz später aufhebst.
4. „Jetzt sperren“ in den Einstellungen sperrt die Briefhafen-Tabs dieses Browsers. Schließe vorher offene Formulare in anderen Tabs. Bei einer lokal geöffneten Datei kann die Nachricht an andere Fenster ausbleiben, besonders in Safari. Sperre sie dann einzeln. Für den Wechsel oder das Aufheben brauchst du das bisherige Kennwort oder den Ersatzschlüssel.

Der Schutz umfasst die lokalen Postfächer und Bereiche, Entwürfe, Anhänge, Einstellungen, Notkopien und die Anmeldedaten im Tab. Systemmeldungen nennen dann keine persönlichen Angaben. Die Daten bei Microsoft ändern sich dadurch nicht. Während die Seite entsperrt ist, kann Schadsoftware mitlesen. Auch nach einer erfolgreichen Umstellung können frühere Datenreste auf der Festplatte liegen.

### Verbindungen und Aufbewahrung

- Verbindungen gibt es nur zu Microsoft: `graph.microsoft.com`, `login.microsoftonline.com` und für große Anhänge `outlook.office.com` und `outlook.office365.com`. Eine Regel in der Seite (Content Security Policy) sperrt alle anderen. Bilder aus dem Netz sind die Ausnahme, und die lädst du selbst. Der Absender kann daran sehen, dass du die Mail geöffnet hast.
- Es gibt keine Statistik und keine Fehlerberichte.
- Dein Microsoft-Kennwort gibst du ausschließlich bei Microsoft ein. Briefhafen legt die erteilte Anmeldung im Sitzungsspeicher des Tabs ab. Das örtliche Kennwort bleibt auf deinem Gerät.
- Browser können Websitedaten entfernen. Post, die bei Microsoft liegt, kommt beim nächsten Abgleich wieder. Ein nur lokal gespeicherter Entwurf kann verloren gehen. Sichere wichtige Inhalte vor dem Löschen von Cookies oder Websitedaten. Ein Ersatzschlüssel allein stellt gelöschte Daten nicht wieder her.
- In einem privaten Fenster ist nach dem Schließen alles weg.
- **Für vertrauliche Post eine eigene Webadresse verwenden.** Lokal geöffnete Seiten können sich je nach Browser den Speicher teilen. Eine als Seite geöffnete fremde Datei könnte dort Daten löschen oder ungeschützte Inhalte lesen. Nutze `npm start` oder eine eigene Adresse mit `https`, die ausschließlich Briefhafen dient.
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

Mit `BROWSERS=firefox` läuft der Test in einem einzelnen Browser. `STEPS="^Zwei Tabs"` wählt Fälle nach Namen aus. `SHOTS=/tmp/bilder` legt Bildschirmfotos ab. Der Test bildet Microsoft lokal nach. Die drei Prüfungen für den Umstieg von 0.1, 0.2 und 0.3 holen die ausgelieferten Dateien aus dem Git-Verlauf. Fehlen diese Stände etwa in einer ZIP-Datei, meldet der Test die ausgelassenen Fälle.

Wie alles zusammenhängt und warum, steht im [Bauplan](docs/Bauplan.md). `index.html` ist gebaut und wird nicht von Hand geändert.

## Herkunft

Der Funktionsumfang orientiert sich an [MailCraft](https://github.com/UCSLabs/mailcraft) (MIT oder Apache 2.0). Briefhafen ist ein eigenes Projekt und wird von UCS Labs weder herausgegeben noch unterstützt. Code ist nicht übernommen, Näheres in [HERKUNFT.md](HERKUNFT.md). Mit Microsoft hat Briefhafen nichts zu tun, außer dass es dessen öffentliche Schnittstelle benutzt.

Eingebaut sind DOMPurify, postal-mime, ical.js, @noble/ciphers, @noble/hashes, Zeichen aus Lucide und die Windows-Zeitzonen aus Unicode CLDR. Die Lizenzen stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
