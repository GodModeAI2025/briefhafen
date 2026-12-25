# Mit Microsoft verbinden

Microsoft lässt nur Programme an ein Postfach, die dort eingetragen sind. Briefhafen bringt keinen Eintrag mit, denn er gehört dem, der das Programm betreibt. Du oder deine IT legt ihn einmal an, das dauert ein paar Minuten und kostet nichts. Heraus kommt eine Client-ID, und die trägst du in Briefhafen ein.

> **Stand der Prüfung:** Der ganze Ablauf ist mit nachgestellten Antworten von Microsoft geprüft, mit einem echten Konto noch nicht. Gemessen ist, dass eine Webseite die Dienste erreicht und Fehlerantworten lesen kann. Ein geglückter Austausch gegen einen echten Schlüssel und das Hochladen großer Anhänge zu Microsoft stehen noch aus. Fang mit einem Konto an, dessen Verlust nicht wehtut.

## Zuerst die Adresse

Nach der Anmeldung schickt Microsoft den Browser zurück, und zwar nur an eine Adresse mit `https` oder an `http://localhost`. Als Datei geöffnet, hat Briefhafen keine. Es gibt zwei Wege:

- **Auf dem eigenen Rechner:** Node.js ab Version 22 installieren, im Ordner von Briefhafen `npm start` aufrufen und <http://localhost:8317/> öffnen. Der kleine Server ist nur von diesem Rechner aus erreichbar und gibt genau eine Datei heraus. `http://127.0.0.1:8317/` zeigt dieselbe Seite, aber die Anmeldung geht dort nicht.
- **Auf einer Webadresse:** `index.html` auf einen Webspace mit `https` legen. Nimm dafür eine eigene Adresse oder Unterdomain. Alles, was unter derselben Adresse liegt, teilt sich den Speicher des Browsers. Bei `name.github.io/briefhafen` könnte also jede andere Seite unter `name.github.io` deine gespeicherte Post lesen.

Entscheide dich vor dem Eintrag. Zieht die Seite später um, muss die Adresse dort geändert werden, und Briefhafen fängt unter der neuen leer an.

## Den Eintrag anlegen

Du brauchst ein Azure-Konto mit aktivem Abonnement und darin mindestens die Rolle „Application Developer“. Die Namen der Menüs sind die englischen aus der Anleitung von Microsoft, Stand Dezember 2026.

1. <https://entra.microsoft.com> öffnen, dann **Entra ID > App registrations > New registration**.
2. Einen Namen vergeben, zum Beispiel „Briefhafen“. Er steht später auf der Anmeldeseite.
3. Unter **Supported account types** wählen, wer sich anmelden darf. Davon hängt ab, was in Briefhafen unter „Mandant“ steht, siehe Tabelle.
4. **Register** drücken. Auf der Übersicht steht die **Application (client) ID**. Das ist die Client-ID.
5. Links **Manage > Authentication** öffnen, **Add Redirect URI** und dort **Single-page application** wählen. Eintragen, was Briefhafen im Dialog „Microsoft-Konto verbinden“ anzeigt, Zeichen für Zeichen, auch den Schrägstrich am Ende. Mit **Configure** abschließen. Die Art „Web“ klappt nicht.
6. Links **API permissions** öffnen und für **Microsoft Graph** diese Rechte der Art **Delegated** hinzufügen: `User.Read`, `Mail.ReadWrite`, `Mail.Send`.

Zusätzliche Rechte werden erst beim Einschalten des jeweiligen Bereichs angefordert. Sie gelten für das gewählte Konto. Wird eine Freigabe verweigert, kann die Post weiterlaufen. Je nach Mandant muss die IT die Verwendung vorab genehmigen.

| Bereich | Delegiertes Recht in Microsoft Graph |
| --- | --- |
| Kalender und Einladungen | `Calendars.ReadWrite` |
| Kontakte | `Contacts.ReadWrite` |
| Aufgaben und ihre Erinnerungen | `Tasks.ReadWrite` |
| Kurznotizen | [`ShortNotes.ReadWrite`](https://learn.microsoft.com/en-us/graph/api/note-get?view=graph-rest-1.0) |
| OneNote zum Lesen | `Notes.Read` |
| [Regeln](https://learn.microsoft.com/en-us/graph/api/mailfolder-post-messagerules?view=graph-rest-1.0) und [automatische Antworten](https://learn.microsoft.com/en-us/graph/api/user-update-mailboxsettings?view=graph-rest-1.0) | `MailboxSettings.ReadWrite` |
| Freigegebenes Postfach unter einem Arbeits- oder Schulkonto | `Mail.ReadWrite.Shared` und `Mail.Send.Shared` |

Das Ausschalten entfernt die örtlichen Daten dieses Bereichs und stoppt die Nutzung in Briefhafen. Zum Widerruf einer erteilten Microsoft-Berechtigung verwende die Kontoverwaltung von Microsoft. Wenn die IT den Zugriff einschränkt, gilt diese Einschränkung weiterhin.

Ein Geheimnis („client secret“) wird nicht gebraucht. Leg keins an, in einer Webseite könnte es jeder lesen.

| Auswahl bei „Supported account types“ | Mandant in Briefhafen |
| --- | --- |
| Single tenant only | Domain der Firma oder ihre „Directory (tenant) ID“ |
| Multiple Entra ID tenants | `organizations` |
| Any Entra ID Tenant + Personal Microsoft accounts | `common` |
| Personal accounts only (Outlook.com, Hotmail, Live) | `consumers` |

## In Firmen

Die drei Rechte gelten nur für das Postfach der angemeldeten Person und verlangen von sich aus keine Freigabe. Trotzdem kommst du ohne die IT meist nicht weiter: Programme aus einem fremden Verzeichnis ohne geprüften Herausgeber sperrt Microsoft ab Werk für normale Konten. Am besten trägt die IT Briefhafen im Verzeichnis der Firma ein, wählt „Single tenant only“ und erteilt dort gleich die Zustimmung (**API permissions > Grant admin consent**).

Zum Weitergeben:

> Ich möchte Briefhafen für mein Postfach nutzen, ein Mailprogramm, das als einzelne HTML-Datei im Browser läuft. Es spricht direkt mit Microsoft Graph, ein weiterer Server ist nicht beteiligt. Bitte legt dafür eine App-Registrierung an: Single tenant, Plattform „Single-page application“, Umleitungsadresse `<Adresse aus dem Dialog>`, delegierte Rechte `User.Read`, `Mail.ReadWrite`, `Mail.Send` mit Zustimmung für mein Konto. Ich brauche danach die Client-ID und die Mandantenkennung. Zu bedenken: Die geladenen Mails liegen unverschlüsselt im Profil meines Browsers.

## Verbinden

In Briefhafen „Microsoft-Konto verbinden“ öffnen, Client-ID und Mandant eintragen, „Bei Microsoft anmelden“. Kennwort und zweiter Faktor laufen ganz auf der Seite von Microsoft. Danach landest du wieder in Briefhafen, und der Abgleich beginnt. Für ein zweites Postfach den Schritt in den Einstellungen wiederholen, Client-ID und Mandant stehen dann schon da.

Mit [örtlichem Kennwortschutz](../README.md#kennwortschutz) erscheint nach der Rückkehr zuerst „Briefhafen entsperren“. Verwende dort nur dein selbst gewähltes lokales Kennwort oder den Ersatzschlüssel. Der Anmeldecode wartet im Arbeitsspeicher, bis du entsperrst. Wenn du zwischendurch neu lädst oder die Anmeldung abläuft, starte die Verbindung erneut.

Die Anmeldung gehört zu dem Tab, in dem du sie gemacht hast. Schließt du ihn, ist sie weg. Die geladenen Mails bleiben lesbar, zum Abgleichen und Senden drückst du auf „Verbinden“. In einem Tab, der offen bleibt, hält sie 24 Stunden, länger erlaubt Microsoft es Webseiten nicht. Ein offener Entwurf ist vor jedem Weg zur Anmeldung gesichert und liegt danach wieder da.

## Wenn es nicht klappt

| Meldung | Grund und Abhilfe |
| --- | --- |
| Die Umleitungsadresse stimmt nicht überein (AADSTS50011) | Adresse im Eintrag und im Dialog vergleichen. Bei `localhost` ist der Port egal, der Rest nicht. |
| Nicht als „Single-page application“ eingetragen (AADSTS9002326) | Die Adresse steht unter „Web“. Dort löschen und unter „Single-page application“ neu anlegen. |
| Diese Client-ID gilt nur für eine Firma (AADSTS50194) | Unter „Mandant“ die Domain oder Kennung der Firma eintragen statt `common`. |
| Deine Firma verlangt die Zustimmung der IT (AADSTS90094, 65001 und andere) | Siehe „In Firmen“. |
| Deine Firma sperrt dieses Programm (AADSTS53003, 50105 und andere) | Das kann nur die IT ändern. |
| Mit dieser Art von Konto geht diese Client-ID nicht (AADSTS50020 und andere) | Kontotyp und Mandant passen nicht zusammen, siehe Tabelle oben. |
| Microsoft kennt diese Client-ID oder den Mandanten nicht (AADSTS700016, 90002) | Vertippt, oder der Eintrag liegt in einem anderen Verzeichnis. |
| Die Anmeldung ist abgelaufen (AADSTS700084 und andere) | „Verbinden“ drücken. |

## Freigegebenes Postfach

1. Melde dich mit deinem persönlichen Arbeits- oder Schulkonto an und öffne die Einstellungen. Für den Zugriff auf das ganze gemeinsame Postfach brauchst du Vollzugriff in Exchange. Zum Versenden kommt „Senden als“ oder „Senden im Auftrag von“ hinzu. Die Zustimmung zur App allein erteilt keine dieser Freigaben.
2. Wähle „Freigegebenes Postfach öffnen“. Gib die Hauptadresse des Postfachs an. Briefhafen verwendet sie zugleich als Anmeldenamen des Postfachs (UPN). Abweichende Anmeldenamen und reine Aliasadressen sind noch nicht unterstützt.
3. Bestätige bei Microsoft deine eigene Identität. Das gemeinsame Postfach erhält eine getrennte Anmeldung und eigene lokale Ordner. Die beiden Graph-Rechte umfassen die für diese Identität freigegebene Post. Die App richtet ihre Anfragen an das ausgewählte Postfach.
4. Prüfe den Absender und zunächst mit einer Testmail, wo Exchange die gesendete Nachricht ablegt und wen der Empfänger als Absender sieht. Das hängt von den Freigaben und den Einstellungen der Organisation ab. Teste große Anhänge vor dem Einsatz gesondert.

Microsoft beschreibt den [Zugriff auf geteilte Nachrichten](https://learn.microsoft.com/en-us/graph/outlook-share-messages-folders) und [den Versand im Auftrag anderer](https://learn.microsoft.com/en-us/graph/outlook-send-mail-from-other-user). Die [Frei/Gebucht-Abfrage](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule?view=graph-rest-1.0) verwendet die Kalenderfreigabe des eigenen Arbeits- oder Schulkontos.

## Wieder trennen

„Entfernen“ in den Einstellungen löscht die Kopie in diesem Browser und vergisst die Anmeldung dieses Postfachs. Separat verbundene gemeinsame Postfächer musst du einzeln entfernen. Schließe auch alte Tabs. Die Postfächer bei Microsoft bleiben erhalten. Zum Widerruf von Rechten nutze die Microsoft-Kontoverwaltung oder frage die IT.
