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

## Erkenntnisse aus der Umsetzung

- Eine lokale Kopie kann sensible Nachrichten enthalten. Erkläre ihren Speicherort, die fehlende Verschlüsselung, die Folgen beim Entfernen eines Kontos und die Grenzen geteilter Webdomains. Für echte Post eine eigene vertrauenswürdige Origin verwenden.
- Fremder Mailinhalt darf weder Code ausführen noch unbemerkt externe Bilder nachladen. Prüfe importierte EML- und MBOX-Dateien, Links, HTML und Anhänge mit künstlichen Testdaten.
- Einladungen, Absagen und Terminänderungen können Nachrichten auslösen. Zeige Empfänger und Umfang vor der Bestätigung. Erhalte Serienausnahmen und vermeide doppelten Versand nach einer unklaren Serverantwort.
- Offline-Änderungen brauchen sichtbare Zustände, Wiederholung bei Verbindungsproblemen und eine Auflösung von Konflikten. Schließe Datenverlust bei einem Kontowechsel oder einer zweiten geöffneten Seite aus.
- Ein geschlossener Tab führt lokale Erinnerungen und geplante Sendungen nicht aus. Serverregeln können unabhängig davon weiterlaufen. Mache den Unterschied bereits bei der Einrichtung deutlich.
- Speichere Eingaben beim Tippen lokal. Übertrage einen Entwurf auf ausdrücklichen Wunsch ins richtige Postfach, ohne den Versand aufzurufen. Prüfe die Antwort samt Dateiliste und die lokale Version erneut. Bei einer unterbrochenen Übertragung kann bereits eine Teilkopie vorliegen.
- Trenne bei freigegebenen Postfächern die angemeldete Person, die Adresse in „Von“ und die Rechte von Exchange. Binde jede Anfrage einschließlich Folgeadressen an das gewählte Konto. Prüfe parallel geöffnete Tabs, auch während eines Versionswechsels.
- Zeige bei Frei/Gebucht unbekannte Ergebnisse als unbekannt. Prüfe einen übernommenen Vorschlag ein zweites Mal. Schicke keine Betreffzeile und keinen Nachrichtentext mit. Verwechsle eine lokale Wiedervorlage nicht mit einer synchronisierten Aufgabe.
- Prüfe Quellmodule, generierte Seite und komplette Arbeitsabläufe in Chromium, Firefox und WebKit. Trenne Tests mit nachgebildeten Graph-Antworten von einem echten Kontotest. Beschreibe verbleibende Lücken gegenüber Outlook ausdrücklich.

Die [aktuelle Bedienung, Einrichtung und Funktionsgrenzen](README.md) bleiben Teil der Abnahme.
