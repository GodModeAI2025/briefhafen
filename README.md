# Briefhafen

Ein Mailprogramm in einer einzigen HTML-Datei, für Postfächer bei Microsoft 365 und Outlook.com und für Maildateien von der Platte. Nichts zu installieren, kein Server dazwischen. Der Browser spricht direkt mit Microsoft.

**Stand 0.1:** Lesen, Ordnen, Suchen, Schreiben und Senden sind gebaut und in Chromium, Firefox und WebKit geprüft, gegen ein nachgestelltes Postfach. Mit einem echten Microsoft-Konto ist Briefhafen noch nicht gelaufen. Bis dahin gehört dein wichtigstes Postfach hier nicht hinein.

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

**Senden.** Nach „Senden“ hast du zehn Sekunden, um die Nachricht zurückzuholen, einstellbar von null bis dreißig. So lange muss ein Tab offen bleiben. Reißt beim Senden die Verbindung ab, fragt Briefhafen erst bei Microsoft nach, ob die Mail schon draußen ist. Das kann ein paar Minuten dauern. Bleibt es unklar, entscheidest du, ob sie noch einmal hinausgeht.

**Mehrere Postfächer**, ab dem zweiten mit einem gemeinsamen Posteingang.

Die Tasten stehen unter `?`.

## Was nicht geht

- **IMAP, POP3 und SMTP.** Eine Webseite darf solche Verbindungen nicht aufbauen. Andere Anbieter als Microsoft bleiben deshalb außen vor.
- **Kalender, Kontakte und Aufgaben**, Regeln, Ordner anlegen oder umbenennen, Nachrichten auf Wiedervorlage legen.
- **S/MIME und PGP.** Verschlüsselte Mails kann Briefhafen nicht öffnen.
- **Ein Kennwort für die örtliche Kopie.** Siehe unten.
- **Post im Hintergrund.** Abgeglichen und gesendet wird nur, solange ein Tab offen ist. Benachrichtigungen des Systems gibt es nicht.
- **Entwürfe auf anderen Geräten.** Was du hier schreibst, liegt bis zum Senden nur in diesem Browser. Setzt du einen Entwurf aus dem Postfach fort, bleibt er dort in der alten Fassung stehen, bis du sendest.

## Wo deine Post liegt

Geladen werden Absender, Betreff und die ersten Worte der letzten 90 Tage, wahlweise 30 oder 365, erst Posteingang, Entwürfe und Gesendet, danach die anderen Ordner. Der ganze Text einer Nachricht kommt, sobald du sie öffnest. Beides liegt in der Datenbank dieses Browsers, **unverschlüsselt**. Wer an dein Benutzerkonto auf dem Rechner kommt, kann es lesen, ebenso jede Erweiterung, der du Zugriff auf alle Seiten gibst.

- Verbindungen gibt es nur zu Microsoft: `graph.microsoft.com`, `login.microsoftonline.com` und für große Anhänge `outlook.office.com` und `outlook.office365.com`. Eine Regel in der Seite (Content Security Policy) sperrt alle anderen. Bilder aus dem Netz sind die Ausnahme, und die lädst du selbst. Der Absender kann daran sehen, dass du die Mail geöffnet hast.
- Es gibt keine Statistik und keine Fehlerberichte.
- Dein Kennwort sieht Briefhafen nie. Der Schlüssel, den Microsoft nach der Anmeldung ausstellt, liegt im Tab und verschwindet mit ihm.
- Browser räumen auf. Safari löscht die Daten einer Webseite, die sieben Tage nicht benutzt wurde, andere bei knappem Platz. Post, die bei Microsoft liegt, kommt beim nächsten Abgleich wieder, ein nicht gesendeter Entwurf nicht.
- In einem privaten Fenster ist nach dem Schließen alles weg. Safari kann dort außerdem keine Anhänge sichern, Briefhafen sagt das dann.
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
