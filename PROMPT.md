# Projektauftrag für Briefhafen

## Ausgangspunkt

„Briefhafen muß ein vollwertige outlook ersatz werden“

Baue Briefhafen als eigenständige deutschsprachige Arbeitsumgebung für die tägliche Arbeit mit Microsoft-Postfächern aus. Aktualisiere nach den bestandenen Prüfungen auch das bestehende öffentliche Repository und GitHub Pages.

## Anforderungen an die Umsetzung

- Erhalte die statische, vollständig bedienbare `index.html`. Zeige einem neuen Nutzer einen klar gekennzeichneten lokalen Probelauf. Unterstütze Handy und Desktop, Tastatursteuerung und einen lesbaren Fokus.
- Ermögliche das Lesen, Suchen, Organisieren und Verfassen von Nachrichten für mehrere Konten, einschließlich Entwürfen, Anhängen, Antworten, Weiterleiten und zeitversetztem Versand.
- Verbinde Mail mit Kalender, Einladungen und Serien, Kontakten, Aufgaben, Notizen und Erinnerungen. Regeln und Abwesenheit sollen sich pro Konto verwalten lassen.
- Lasse Benutzer ihre Daten ohne Verbindung weiter lesen und lokal geänderte Inhalte nachvollziehbar abgleichen. Halte lokale Daten und den bestätigten Stand bei Microsoft auseinander.
- Verwende Microsoft Graph und die Anmeldung von Microsoft. Fordere zusätzliche Berechtigungen nur für die gewählten Funktionen an. Hinterlege niemals Kennwörter, Tokens, private App-Schlüssel oder Postfachinhalte im Repository.
- Prüfe vor dem Ausbau die Architekturentscheidungen des Projekts und dokumentiere die Entscheidungen, verwendeten Bausteine, verworfenen Alternativen und Prüfgrenzen im Bauplan.

## Erkenntnisse aus der Umsetzung

- Eine lokale Kopie kann sensible Nachrichten enthalten. Erkläre die anfangs ungeschützte Ablage, die Folgen beim Entfernen eines Kontos und die Grenzen geteilter Webdomains. Verwende für echte Post eine eigene vertrauenswürdige Webadresse.
- Biete freiwilligen Schutz vor dem ersten Import und in den Einstellungen an. Verwende den vorhandenen Kennwortbaustein. Prüfe Datenbank, Sitzung, Notkopien und Eingabefelder. Ein Versionswechsel braucht die Bestätigung des Ersatzschlüssels und eine erfolgreiche Leseprobe für jeden Eintrag. Bei Fehlern muss der alte Stand vollständig bleiben. Prüfe auch das Sperren mit mehreren Tabs und verzögertem Neuladen.
- Lies Kalender und Visitenkarten mit einer erprobten Bibliothek. Zeige einen ausgewählten Eintrag im Editor und übernimm ihn erst nach bewusster Bestätigung. Erzeuge keine Einladung aus einer Datei. Prüfe Aufgabendateien im Zielprogramm auf Kennung, Status und Fälligkeit. Beschreibungen und private Angaben brauchen bei der Ausgabe eine eigene Auswahl.
- Fremder Mailinhalt darf weder Code ausführen noch unbemerkt externe Bilder nachladen. Prüfe importierte EML- und MBOX-Dateien, Links, HTML und Anhänge mit künstlichen Testdaten.
- Einladungen, Absagen und Terminänderungen können Nachrichten auslösen. Zeige Empfänger und Umfang vor der Bestätigung. Erhalte Serienausnahmen und vermeide doppelten Versand nach einer unklaren Serverantwort.
- Offline-Änderungen brauchen sichtbare Zustände, Wiederholung bei Verbindungsproblemen und eine Auflösung von Konflikten. Schließe Datenverlust bei einem Kontowechsel oder einer zweiten geöffneten Seite aus.
- Ein geschlossener Tab führt lokale Erinnerungen und geplante Sendungen nicht aus. Serverregeln können unabhängig davon weiterlaufen. Mache den Unterschied bereits bei der Einrichtung deutlich.
- Speichere Eingaben beim Tippen lokal. Übertrage einen Entwurf auf ausdrücklichen Wunsch ins richtige Postfach, ohne den Versand aufzurufen. Prüfe die Antwort samt Dateiliste und die lokale Version erneut. Bei einer unterbrochenen Übertragung kann bereits eine Teilkopie vorliegen.
- Trenne bei freigegebenen Postfächern die angemeldete Person, die Adresse in „Von“ und die Rechte von Exchange. Binde jede Anfrage einschließlich Folgeadressen an das gewählte Konto. Prüfe parallel geöffnete Tabs, auch während eines Versionswechsels.
- Zeige bei Frei/Gebucht unbekannte Ergebnisse als unbekannt. Prüfe einen übernommenen Vorschlag ein zweites Mal. Schicke keine Betreffzeile und keinen Nachrichtentext mit. Verwechsle eine lokale Wiedervorlage nicht mit einer synchronisierten Aufgabe.
- Prüfe Quellmodule, generierte Seite und komplette Arbeitsabläufe in Chromium, Firefox und WebKit. Trenne Tests mit nachgebildeten Graph-Antworten von einem echten Kontotest. Beschreibe verbleibende Lücken gegenüber Outlook ausdrücklich.

- Prüfe Visitenkarten in beiden Richtungen mit einem zweiten Programm. Wenn eine Zeile mehrere `type`-Angaben enthält, müssen private und geschäftliche Adressen sowie Mobilnummern richtig zugeordnet bleiben.
- Tippe bei schmalen Ansichten auch auf der Bildschirmtastatur des simulierten iPhones. Prüfe, dass Betreff, Schreibmarke und Speichern sichtbar bleiben, die Kennzeichnung des Probierpostfachs beim Tippen lesbar ist und die Erinnerungen nach dem Schließen wieder vollständig erscheinen.

Die [aktuelle Bedienung, Einrichtung und Funktionsgrenzen](README.md) bleiben Teil der Abnahme.
