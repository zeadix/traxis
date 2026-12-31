<h1 align="center">
  <a href="https://traxis.zeadix.com/de/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/src/brand/traxis-dark.svg">
      <img src="apps/web/src/brand/traxis-light.svg" width="244" alt="traxis">
    </picture>
  </a>
</h1>

[English](README.md)　·　[简体中文](README.zh-CN.md)　·　**Deutsch**　·　[日本語](README.ja.md)

**Eine gemeinsame Zeitachse für alle Sensoren.** traxis ist eine quelloffene Visualisierungssoftware für Fahrzeuge, Roboter, Flugzeuge und Schiffe. Spielen Sie Kamerabilder, 3D-Punktwolken und Steuersignale synchron ab und untersuchen Sie Ereignisse Bild für Bild.

[MIT-Lizenz, auch kommerziell kostenlos nutzbar](LICENSE)　·　Windows / Linux / macOS

## [Traxis herunterladen](https://traxis.zeadix.com/de/download/)

**Installationspakete und portable Versionen**

| Windows | macOS | Linux |
| --- | --- | --- |
| EXE · MSI · ZIP | DMG · ZIP | DEB · RPM · AppImage |

Öffnen Sie in der Desktop-App das Beispiel mit mehreren Kameras und wählen Sie bei Sekunde 14 den Fußgänger in der Frontkamera aus.

[Startseite](https://traxis.zeadix.com/de/)　·　[Im Browser ausprobieren](https://traxis.zeadix.com/app/?lang=de&sample=fusion)　·　[Alle Beispiele](https://traxis.zeadix.com/de/examples/)　·　[Download](https://traxis.zeadix.com/de/download/)　·　[Anleitungen](https://traxis.zeadix.com/docs/de/guide/learn.html)

[![Fahrt mit mehreren Kameras — Vier Kameras, Straßenpunktwolke und Geschwindigkeit bei 14 s](docs/images/projects/fusion.webp)](https://traxis.zeadix.com/app/?sample=fusion&t=14&lang=de&skin=cloud&theme=light)

[Helle Designs](#helle-designs) · [Funktionen](#funktionen) · [Projektgalerie](#projektgalerie) · [Lokale Entwicklung](#lokale-entwicklung) · [Build und Pakete](#build-und-pakete) · [Tests](#tests) · [Arbeiten mit traxis](#arbeiten-mit-traxis) · [Erweiterungen](#erweiterungen)

## 0.3.0 · Von der Aufnahme zum Prüfbericht

- **Segmentierte Aufnahme**　Speichere unter Geräteaufnahme eine Aufgabe mit Topics und Nachrichtentypen. Lege Kameraformat, Segmentdauer und Speicherlimit fest. Pausiere die Probeaufnahme und setze sie fort. Ein Codecwechsel startet ein neues Segment und leert den Ereignisvorlauf.
- **Dateiübergreifende Wiedergabe**　Wähle unter Öffnen abgeschlossene XVP-Segmente oder lokale MCAP-Dateien mit Index. Die Kanaldefinitionen müssen übereinstimmen und die Zeiten dürfen sich nicht überschneiden. Vergleiche Bilder und Kurven an der Segmentgrenze.
- **Globale Ereignisse und Diagnose**　Prüfe die Zeitachse auf Datenlücken, TF-Ausfälle und Kalibrierfehler. Gruppiere bis zu acht Bedingungen, etwa Tempo über 60 km/h UND Bremse über 80 %. Prüfe die Einheiten, springe zum Treffer und exportiere alle Ergebnisse.
- **Szene prüfen**　Verfolge ein Objekt über Kanal und ID in 3D und speichere bei Bedarf das GLB lokal. Springe in der Karte zum nächsten gültigen GPS-Punkt und prüfe die Strecke. Wähle die Geräte-ID und zoome in die Kurve.
- **Ergebnisse teilen**　Gruppiere Aufnahmen nach Projekt. Filtere Ereignisse, ergänze das Fazit und bis zu sechs Screenshots und exportiere den HTML-Bericht. Der Teamindex verwaltet Rechte, Versionen und Konflikte.
- **Datenwerkzeuge**　Prüfe Größe und Frequenz in der Spuranalyse der Datenquelle. Validiere die Aufnahme und miss die Lesegeschwindigkeit per CLI. Repariere nur ein abgeschnittenes Verzeichnis mit intakten Daten und wähle eine neue Zieldatei.
- **Online und offline**　Vergleiche die Kamerawand in der Schleife mit Punktwolken und Kurven. Kurze Clips verwenden komprimierte Daten erneut, Punktwolken ihre GPU-Puffer. Unterbrochene Abrufe können bei gleicher Version fortgesetzt werden. Prüfe die Beispiele vor der Offline-Nutzung.
- **Erweiterungen und Entwicklung**　Prüfe die Rechte der Erweiterung und teile abgeleitete Topics mit API 3. Lies lokale XVP-Videopakete nach Zeitstempel mit optionalem Decodervorlauf in Python. Sichere vor Updates den Arbeitsbereich.

[Von der Aufnahme zum Prüfbericht ↗](https://traxis.zeadix.com/docs/de/guide/toolchain.html) · [CLI](docs-site/reference/cli/index.md) · [Python SDK](crates/xvdata-py/README.md)

## Helle Designs

Ein Klick auf ein Bild öffnet das Beispiel mit demselben Layout und Design auf Deutsch. Die gemeinsamen Bildschirmfotos zeigen die chinesische Oberfläche.

| Lenkung und Spurwechsel | Inspektion mit Vierbeiner |
| --- | --- |
| [![Lenkung und Spurwechsel — Cockpit · Lenkeingabe mit dem Einschlag der Vorderräder vergleichen.](docs/images/projects/steering-light.webp)](https://traxis.zeadix.com/app/?sample=steering&t=11.95&lang=de&skin=cockpit&theme=light) | [![Inspektion mit Vierbeiner — Paper · Fußpositionen mit dem Stützpolygon abgleichen.](docs/images/projects/quadruped-light.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=de&skin=paper&theme=light&layout=demo:quadruped:1) |
| Cockpit · Lenkeingabe mit dem Einschlag der Vorderräder vergleichen. [Vollbild](docs/images/projects/steering-light.webp) | Paper · Fußpositionen mit dem Stützpolygon abgleichen. [Vollbild](docs/images/projects/quadruped-light.webp) |

| Vermessung mit Quadrokopter | Kraftregelung des Roboterarms |
| --- | --- |
| [![Vermessung mit Quadrokopter — Cloud · Sichtfeld und Höhe beim Rückflug verfolgen.](docs/images/projects/quad-flight-light.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=24&lang=de&skin=cloud&theme=light) | [![Kraftregelung des Roboterarms — Studio · Gelenkbewegung und Kraft an der Werkzeugspitze prüfen.](docs/images/projects/force-light.webp)](https://traxis.zeadix.com/app/?sample=force&t=12.48&lang=de&skin=studio&theme=light&layout=demo:force:1) |
| Cloud · Sichtfeld und Höhe beim Rückflug verfolgen. [Vollbild](docs/images/projects/quad-flight-light.webp) | Studio · Gelenkbewegung und Kraft an der Werkzeugspitze prüfen. [Vollbild](docs/images/projects/force-light.webp) |

## Funktionen

- **Große Aufzeichnungen streamen.** Beim Springen lädt traxis zuerst die benötigten XVP-Blöcke und Videobilder per HTTP Range und danach den nächsten Abschnitt. [Messwerte](https://traxis.zeadix.com/de/performance/)
- **Ereignisse untersuchen.** Eine MCAP-Datei hineinziehen, Bildprojektionen mit 3D-Objekten und Rohdaten vergleichen und einen Kurvenabschnitt wiederholen. [Signalanalyse](https://traxis.zeadix.com/docs/de/guide/panels/signals.html)
- **Arbeitsbereich einrichten.** Fenster teilen, Tabs gruppieren oder Layouts aus Topics erzeugen und als JSON teilen. Vier Designs mit hellem und dunklem Modus und fünf Sprachen stehen bereit. [61 Vorlagen](https://traxis.zeadix.com/de/templates/)
- **Fernaufzeichnung.** Den Linux-Rekorder im Viewer steuern, Aufzeichnungen aufteilen und herunterladen. MCAP-Dateien stapelweise konvertieren. [Werkzeuge](https://traxis.zeadix.com/docs/de/guide/toolchain.html)
- **Eigene Werkzeuge einbinden.** Mit API v3 Panels, Fenster und Menübefehle ergänzen oder den Viewer in eine Webseite einbetten. [Erweiterungen](https://traxis.zeadix.com/docs/de/guide/extend.html)

### 3D-Modelle austauschen

Öffne in der 3D-Ansicht über das Würfelsymbol die Modellauswahl. Wähle das aufgezeichnete Modell, eines von 15 integrierten Modellen, ein installiertes Paket oder eine lokale GLB-Datei. Über die Vorschau kannst du das Modell vor dem Anwenden drehen. Die Aufzeichnung bleibt unverändert.

Weitere Geräte lassen sich an einen TF-Frame oder ein Pose-Topic binden. Ein einzelnes Modell wird über Topic, Entitäts-ID und Index (ab 0) ausgewählt. Die 11 optionalen Pakete enthalten 12 weitere Varianten und sind nach der Installation offline verfügbar. Das Layout speichert die Paketversion. Lokale GLB-Dateien bleiben standardmäßig nur für die Sitzung im Speicher. Auf Wunsch kannst du eine Kopie auf diesem Gerät speichern und später entfernen. Beim erneuten Öffnen prüft traxis die Prüfsumme. Für bewegliche Gelenke verwende URDF mit Gelenkdaten.

### Städtische LiDAR-Punktwolke im Detail

[![LiDAR-Punktwolke einer Stadt — Straßenscan nach Reflexionsintensität eingefärbt](docs/images/projects/lidar.webp)](https://traxis.zeadix.com/app/?sample=lidar&t=3&lang=de&skin=cockpit&theme=dark)

## Projektgalerie

[Sensoren und ROS](#sensoren-und-ros) · [Fahrzeuge und Energie](#fahrzeuge-und-energie) · [Roboterarme und Tastsensorik](#roboterarme-und-tastsensorik) · [Laufroboter und Humanoide](#laufroboter-und-humanoide) · [Fahrwerke und Lasten](#fahrwerke-und-lasten) · [Luftfahrzeuge und Flugsteuerung](#luftfahrzeuge-und-flugsteuerung) · [Schifffahrt und Sonar](#schifffahrt-und-sonar)

### Sensoren und ROS

| Fahrt mit mehreren Kameras | LiDAR-Punktwolke einer Stadt |
| --- | --- |
| [![Fahrt mit mehreren Kameras — Den entgegenkommenden Bus im Bild und im Scan finden.](docs/images/projects/fusion-alt.webp)](https://traxis.zeadix.com/app/?sample=fusion&lang=de&skin=studio&theme=light&t=24&layout=demo:fusion:1) | [![LiDAR-Punktwolke einer Stadt — Nach Höhe einfärben und zum Stillstand springen.](docs/images/projects/lidar-alt.webp)](https://traxis.zeadix.com/app/?sample=lidar&lang=de&skin=cloud&theme=light&t=14&layout=demo:lidar:1) |
| Den entgegenkommenden Bus im Bild und im Scan finden. [Bild](https://traxis.zeadix.com/docs/de/guide/panels/image.html) · [Vollbild](docs/images/projects/fusion-alt.webp) | Nach Höhe einfärben und zum Stillstand springen. [3D-Szene](https://traxis.zeadix.com/docs/de/guide/panels/scene3d.html) · [Vollbild](docs/images/projects/lidar-alt.webp) |

| ROS2 gemischt | Mobile Navigation |
| --- | --- |
| [![ROS2 gemischt — Einen Laserscan bis zur Rohmeldung zurückverfolgen.](docs/images/projects/misc-ros2.webp)](https://traxis.zeadix.com/app/?sample=misc-ros2&lang=de&skin=studio&theme=light&panel=topicGraph) | [![Mobile Navigation — Geplante Route mit der Odometrie vergleichen.](docs/images/projects/amr.webp)](https://traxis.zeadix.com/app/?sample=amr&lang=de&skin=studio&theme=light&t=8) |
| Einen Laserscan bis zur Rohmeldung zurückverfolgen. [Themengraph](https://traxis.zeadix.com/docs/de/guide/panels/topicGraph.html) · [Rohdaten](https://traxis.zeadix.com/docs/de/guide/panels/raw.html) · [Vollbild](docs/images/projects/misc-ros2.webp) | Geplante Route mit der Odometrie vergleichen. [Roboternavigation](https://traxis.zeadix.com/docs/de/guide/panels/navigation.html) · [Vollbild](docs/images/projects/amr.webp) |

### Fahrzeuge und Energie

| Notbremsung in der Stadt | Kurvenfahrt mit dem Motorrad |
| --- | --- |
| [![Notbremsung in der Stadt — Wann setzt beim Auffahren die Bremsung ein?](docs/images/projects/aeb.webp)](https://traxis.zeadix.com/app/?sample=aeb&t=19.6&lang=de&skin=cockpit&theme=dark) | [![Kurvenfahrt mit dem Motorrad — Schräglage und Raddrehzahlen vergleichen.](docs/images/projects/motorcycle.webp)](https://traxis.zeadix.com/app/?sample=motorcycle&t=11.95&lang=de&skin=cloud&theme=light) |
| Wann setzt beim Auffahren die Bremsung ein? [Fahrassistenz](https://traxis.zeadix.com/docs/de/guide/panels/demoAssist.html) · [Vollbild](docs/images/projects/aeb.webp) | Schräglage und Raddrehzahlen vergleichen. [Cockpit](https://traxis.zeadix.com/docs/de/guide/panels/demoCockpit.html) · [Fahrzeugstatus](https://traxis.zeadix.com/docs/de/guide/panels/demoWheels.html) · [Vollbild](docs/images/projects/motorcycle.webp) |

| Rekuperation | CAN-Bus-Dekodierung |
| --- | --- |
| [![Rekuperation — Energiefluss und alle 96 Zellen prüfen.](docs/images/projects/regen.webp)](https://traxis.zeadix.com/app/?sample=regen&t=19.8&lang=de&skin=paper&theme=light) | [![CAN-Bus-Dekodierung — Rohbytes einem dekodierten Signal zuordnen.](docs/images/projects/can.webp)](https://traxis.zeadix.com/app/?sample=can&t=19.6&lang=de&skin=studio&theme=dark) |
| Energiefluss und alle 96 Zellen prüfen. [Batterieleistung](https://traxis.zeadix.com/docs/de/guide/panels/demoPower.html) · [Batteriezellen](https://traxis.zeadix.com/docs/de/guide/panels/demoCells.html) · [Vollbild](docs/images/projects/regen.webp) | Rohbytes einem dekodierten Signal zuordnen. [CAN-Frames](https://traxis.zeadix.com/docs/de/guide/panels/demoBus.html) · [DBC-Dekoder](https://traxis.zeadix.com/docs/de/guide/panels/demoDbc.html) · [Vollbild](docs/images/projects/can.webp) |

### Roboterarme und Tastsensorik

| Sichtgeführter Griff | Sechsachsiger Roboterarm |
| --- | --- |
| [![Sichtgeführter Griff — Beim Greiferschluss die Handgelenkkamera prüfen.](docs/images/projects/grasp.webp)](https://traxis.zeadix.com/app/?sample=grasp&lang=de&skin=cloud&theme=light&t=6) | [![Sechsachsiger Roboterarm — Gelenkgrenzen und Werkzeugpose prüfen.](docs/images/projects/arm.webp)](https://traxis.zeadix.com/app/?sample=arm&lang=de&skin=cockpit&theme=light&t=7) |
| Beim Greiferschluss die Handgelenkkamera prüfen. [Kamerawand](https://traxis.zeadix.com/docs/de/guide/panels/wall.html) · [Greifer](https://traxis.zeadix.com/docs/de/guide/panels/gripper.html) · [Episode](https://traxis.zeadix.com/docs/de/guide/panels/episode.html) · [Vollbild](docs/images/projects/grasp.webp) | Gelenkgrenzen und Werkzeugpose prüfen. [Gelenkverfolgung](https://traxis.zeadix.com/docs/de/guide/panels/jointplot.html) · [Werkzeugpose](https://traxis.zeadix.com/docs/de/guide/panels/endpose.html) · [Vollbild](docs/images/projects/arm.webp) |

| Kraftregelung des Roboterarms | Mobile Manipulation |
| --- | --- |
| [![Kraftregelung des Roboterarms — Kontaktkräfte und Momente auf sechs Achsen verfolgen.](docs/images/projects/force.webp)](https://traxis.zeadix.com/app/?sample=force&t=18.32&lang=de&skin=paper&theme=light) | [![Mobile Manipulation — Werkzeugbahn bei fahrender Basis verfolgen.](docs/images/projects/mobile-pick.webp)](https://traxis.zeadix.com/app/?sample=mobile-pick&t=12&lang=de&skin=cloud&theme=light) |
| Kontaktkräfte und Momente auf sechs Achsen verfolgen. [Gelenkbewegung](https://traxis.zeadix.com/docs/de/guide/panels/demoJointCurve.html) · [Vollbild](docs/images/projects/force.webp) | Werkzeugbahn bei fahrender Basis verfolgen. [Mobile Manipulation](https://traxis.zeadix.com/docs/de/guide/panels/proR8.html) · [Vollbild](docs/images/projects/mobile-pick.webp) |

| Übergabe zwischen Roboterarmen | Übergabe zwischen Roboterarmen |
| --- | --- |
| [![Übergabe zwischen Roboterarmen — Druck an den einzelnen Fingerspitzen prüfen.](docs/images/projects/bimanual-alt.webp)](https://traxis.zeadix.com/app/?sample=bimanual&lang=de&skin=cloud&theme=light&t=4&layout=demo:bimanual:1) | [![Übergabe zwischen Roboterarmen — Beide Hände bei der Übergabe vergleichen.](docs/images/projects/bimanual.webp)](https://traxis.zeadix.com/app/?sample=bimanual&t=12&lang=de&skin=cockpit&theme=dark) |
| Druck an den einzelnen Fingerspitzen prüfen. [Hand und Tastsinn](https://traxis.zeadix.com/docs/de/guide/panels/proR7.html) · [Vollbild](docs/images/projects/bimanual-alt.webp) | Beide Hände bei der Übergabe vergleichen. [Zweiarmkoordination](https://traxis.zeadix.com/docs/de/guide/panels/proR6.html) · [Vollbild](docs/images/projects/bimanual.webp) |

### Laufroboter und Humanoide

| Inspektion mit Vierbeiner | Gewichtsverlagerung beim Zweibeiner |
| --- | --- |
| [![Inspektion mit Vierbeiner — Welche Füße tragen die Last?](docs/images/projects/quadruped.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=de&skin=cloud&theme=dark) | [![Gewichtsverlagerung beim Zweibeiner — Kräfte im Einbeinstand vergleichen.](docs/images/projects/biped.webp)](https://traxis.zeadix.com/app/?sample=biped&t=12.5&lang=de&skin=studio&theme=light) |
| Welche Füße tragen die Last? [Fußkontakte](https://traxis.zeadix.com/docs/de/guide/panels/proR1.html) · [Vollbild](docs/images/projects/quadruped.webp) | Kräfte im Einbeinstand vergleichen. [Stützung und Balance](https://traxis.zeadix.com/docs/de/guide/panels/proR4.html) · [Vollbild](docs/images/projects/biped.webp) |

| Sechsbeiniger Gang | Humanoide und Dual Arme |
| --- | --- |
| [![Sechsbeiniger Gang — Die Rückkehr des Sensorsignals am mittleren Bein prüfen.](docs/images/projects/hexapod.webp)](https://traxis.zeadix.com/app/?sample=hexapod&lang=de&skin=paper&theme=light&t=14) | [![Humanoide und Dual Arme — Handbahnen und Gelenkzustände des ganzen Körpers vergleichen.](docs/images/projects/humanoid.webp)](https://traxis.zeadix.com/app/?sample=humanoid&lang=de&skin=paper&theme=light&t=7) |
| Die Rückkehr des Sensorsignals am mittleren Bein prüfen. [Aktoren](https://traxis.zeadix.com/docs/de/guide/panels/proC2.html) · [Vollbild](docs/images/projects/hexapod.webp) | Handbahnen und Gelenkzustände des ganzen Körpers vergleichen. [Werkzeugbahnen](https://traxis.zeadix.com/docs/de/guide/panels/toolpath.html) · [Lage und Gleichgewicht](https://traxis.zeadix.com/docs/de/guide/panels/robotstate.html) · [Vollbild](docs/images/projects/humanoid.webp) |

### Fahrwerke und Lasten

| Hindernisfahrt mit Radbeinen | Steigung mit Kettenantrieb |
| --- | --- |
| [![Hindernisfahrt mit Radbeinen — Jedes Rad beim Überwinden des Hindernisses verfolgen.](docs/images/projects/wheel-leg.webp)](https://traxis.zeadix.com/app/?sample=wheel-leg&lang=de&skin=studio&theme=light&t=12.08) | [![Steigung mit Kettenantrieb — Antriebslasten links und rechts am Hang vergleichen.](docs/images/projects/tracked.webp)](https://traxis.zeadix.com/app/?sample=tracked&lang=de&skin=cockpit&theme=light&t=12.08) |
| Jedes Rad beim Überwinden des Hindernisses verfolgen. [Rad- und Beinbewegung](https://traxis.zeadix.com/docs/de/guide/panels/proR5.html) · [Vollbild](docs/images/projects/wheel-leg.webp) | Antriebslasten links und rechts am Hang vergleichen. [Aktoren](https://traxis.zeadix.com/docs/de/guide/panels/proC2.html) · [Vollbild](docs/images/projects/tracked.webp) |

| Omnidirektionales Fahrwerk | Lastverlagerung beim Vierbeiner |
| --- | --- |
| [![Omnidirektionales Fahrwerk — Ausrichtung und Tempo bei Querfahrt prüfen.](docs/images/projects/omni.webp)](https://traxis.zeadix.com/app/?sample=omni&t=11&lang=de&skin=paper&theme=dark) | [![Lastverlagerung beim Vierbeiner — Die zusätzliche Last am linken Vorderfuß prüfen.](docs/images/projects/quad-load.webp)](https://traxis.zeadix.com/app/?sample=quad-load&lang=de&skin=cloud&theme=light&t=13) |
| Ausrichtung und Tempo bei Querfahrt prüfen. [Basispfad](https://traxis.zeadix.com/docs/de/guide/panels/demoPath.html) · [Lage](https://traxis.zeadix.com/docs/de/guide/panels/demoImu.html) · [Vollbild](docs/images/projects/omni.webp) | Die zusätzliche Last am linken Vorderfuß prüfen. [Fußkontakte](https://traxis.zeadix.com/docs/de/guide/panels/proR1.html) · [Diagramm](https://traxis.zeadix.com/docs/de/guide/panels/plot.html) · [Vollbild](docs/images/projects/quad-load.webp) |

### Luftfahrzeuge und Flugsteuerung

| Vermessung mit Quadrokopter | Vermessung mit Quadrokopter |
| --- | --- |
| [![Vermessung mit Quadrokopter — Gimbal beim Kurswechsel am Wegpunkt verfolgen.](docs/images/projects/quad-flight.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=14&lang=de&skin=studio&theme=dark) | [![Vermessung mit Quadrokopter — Knüppelausschlag und Motordrehzahlen vergleichen.](docs/images/projects/quad-flight-alt.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&lang=de&skin=cockpit&theme=light&t=14&layout=demo:quad-flight:1) |
| Gimbal beim Kurswechsel am Wegpunkt verfolgen. [Fluginstrumente](https://traxis.zeadix.com/docs/de/guide/panels/proA1.html) · [Gimbal und Sichtfeld](https://traxis.zeadix.com/docs/de/guide/panels/proA4.html) · [Vollbild](docs/images/projects/quad-flight.webp) | Knüppelausschlag und Motordrehzahlen vergleichen. [RC-Eingänge](https://traxis.zeadix.com/docs/de/guide/panels/proC3.html) · [Flugereignisse](https://traxis.zeadix.com/docs/de/guide/panels/proA3.html) · [Vollbild](docs/images/projects/quad-flight-alt.webp) |

| Drohne bei Seitenwind | Starrflügler-Mission |
| --- | --- |
| [![Drohne bei Seitenwind — Seitenwind mit Abdrift und Rollwinkel abgleichen.](docs/images/projects/gust-flight.webp)](https://traxis.zeadix.com/app/?sample=gust-flight&t=15&lang=de&skin=cockpit&theme=light) | [![Starrflügler-Mission — Höhe und Flugspur im Kurvenflug vergleichen.](docs/images/projects/fixed-wing.webp)](https://traxis.zeadix.com/app/?sample=fixed-wing&t=14&lang=de&skin=cloud&theme=light) |
| Seitenwind mit Abdrift und Rollwinkel abgleichen. [Wind](https://traxis.zeadix.com/docs/de/guide/panels/proC4.html) · [Karte](https://traxis.zeadix.com/docs/de/guide/panels/map.html) · [Vollbild](docs/images/projects/gust-flight.webp) | Höhe und Flugspur im Kurvenflug vergleichen. [Route und Höhe](https://traxis.zeadix.com/docs/de/guide/panels/proA2.html) · [Vollbild](docs/images/projects/fixed-wing.webp) |

### Schifffahrt und Sonar

| Vermessung mit Katamaran | Vermessung mit Katamaran |
| --- | --- |
| [![Vermessung mit Katamaran — Kurs und Wassertiefe während der Wende verfolgen.](docs/images/projects/usv.webp)](https://traxis.zeadix.com/app/?sample=usv&t=13&lang=de&skin=studio&theme=dark) | [![Vermessung mit Katamaran — Schubvorgaben an Backbord und Steuerbord vergleichen.](docs/images/projects/usv-alt.webp)](https://traxis.zeadix.com/app/?sample=usv&lang=de&skin=cloud&theme=light&t=13&layout=demo:usv:1) |
| Kurs und Wassertiefe während der Wende verfolgen. [Kommandobrücke](https://traxis.zeadix.com/docs/de/guide/panels/proM1.html) · [Vollbild](docs/images/projects/usv.webp) | Schubvorgaben an Backbord und Steuerbord vergleichen. [Ruder und Antrieb](https://traxis.zeadix.com/docs/de/guide/panels/proM2.html) · [RC-Eingänge](https://traxis.zeadix.com/docs/de/guide/panels/proC3.html) · [Vollbild](docs/images/projects/usv-alt.webp) |

| Begegnungen im Hafen | Vermessungsboot im Flachwasser |
| --- | --- |
| [![Begegnungen im Hafen — Abstände zu Schiffen in der Nähe prüfen.](docs/images/projects/harbor-ais.webp)](https://traxis.zeadix.com/app/?sample=harbor-ais&t=15&lang=de&skin=cloud&theme=light) | [![Vermessungsboot im Flachwasser — Sonarechos mit dem Tiefenprofil abgleichen.](docs/images/projects/shoal.webp)](https://traxis.zeadix.com/app/?sample=shoal&t=15&lang=de&skin=cloud&theme=dark) |
| Abstände zu Schiffen in der Nähe prüfen. [AIS-Begegnungen](https://traxis.zeadix.com/docs/de/guide/panels/proM3.html) · [Vollbild](docs/images/projects/harbor-ais.webp) | Sonarechos mit dem Tiefenprofil abgleichen. [Sonar](https://traxis.zeadix.com/docs/de/guide/panels/proM5.html) · [Tiefenprofil](https://traxis.zeadix.com/docs/de/guide/panels/proM4.html) · [Vollbild](docs/images/projects/shoal.webp) |

## Lokale Entwicklung

> **[Aktuelle Desktop-Version herunterladen](https://traxis.zeadix.com/de/download/)** Lokale Builds und Pakete sind möglich. Online-Updates sind dabei standardmäßig deaktiviert. Bei neun Streams in voller Auflösung und dichten Punktwolken kann die Bildrate unter Last sinken. [Testbedingungen](docs/dev-plan.md)

### Webviewer

Sie benötigen Node.js ab 22.18 und pnpm 10. Dank der mitgelieferten WASM-Module brauchen Sie weder Rust noch einen Serverdienst. Führen Sie die Bash-Befehle im Projektstamm aus. Lassen Sie den Entwicklungsserver in einem eigenen Terminal laufen und beenden Sie ihn mit `Ctrl+C`.

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
python3 scripts/restore-fixtures.py
pnpm --dir apps/web dev --port 5183 --strictPort
```

[Viewer](http://localhost:5183/?lang=de) · [Fahrt mit mehreren Kameras](http://localhost:5183/?lang=de&sample=fusion) · [LiDAR-Punktwolke einer Stadt](http://localhost:5183/?lang=de&sample=lidar) · [Videodekodierung](http://localhost:5183/?lang=de&pkg=/samples/drive)

Die Desktop-App und Browsertests nutzen Port 5183. Legen Sie private XVP-Verzeichnisse in `apps/web/.dev-samples/my-drive/` ab und öffnen Sie `?pkg=/my-drive`. Entwicklungsserver und Vorschau liefern diese Dateien lokal aus. Legen Sie sie nie in `public/` ab und stellen Sie den Server nicht ins Internet.

### Website und Cloudflare Pages

Für die [Website allein](http://127.0.0.1:5192/) genügt `pnpm --dir website dev`. Für die Vorschau mit Viewer, Beispielen und Anleitungen erstellen Sie zuerst den Build.

```sh
test -d website || git clone https://github.com/zeadix/traxis-website.git website
pnpm install --frozen-lockfile
pnpm --dir website build
pnpm --dir website preview
```

[Lokale Vorschau](http://127.0.0.1:5194/de/) · [Pages-Konfiguration](https://github.com/zeadix/traxis-website)

Im Sprachmenü können Sie die Sprache wechseln oder zur Automatik zurückkehren. Ohne Sprachpräfix prüft Pages der Reihe nach den Sprachparameter, Ihre gespeicherte Auswahl, die Region Ihrer IP-Adresse und die Browsersprachen. Im Zweifel wird Englisch angezeigt.

### Rust-CLI und Live-Weiterleitung

Installieren Sie die stabile Rust-Version. Die CLI trägt weiterhin den Namen `xvdata`. Das Beispiel prüft ein Paket und verbindet den Agenten mit einer WebSocket-Quelle.

```sh
cargo run --locked -p xv-cli -- --help
cargo run --locked -p xv-cli -- inspect apps/web/public/samples/drive
```

```sh
cargo run --release --locked -p xvp-agent -- --connect ws://127.0.0.1:9097 --serve 127.0.0.1:9120
```

### Desktop-Entwicklung

Unter Debian oder Ubuntu installieren Sie zuerst die Systempakete. Für andere Systeme siehe [Desktop-Checkliste](docs/desktop-release-checklist.md).

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf rpm file jq xvfb
```

```sh
pnpm install --frozen-lockfile
(cd apps/desktop && pnpm exec tauri dev)
```

### WASM nach Rust-Änderungen aktualisieren

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked

pnpm --dir apps/web build:wasm
pnpm --dir apps/web check:wasm
```

## Build und Pakete

Mit `pnpm package` erstellen Sie die Desktop-App. Der [Release-Workflow](.github/workflows/release.yml) veröffentlicht Installationspakete, portable Versionen und signierte Updates für Windows, macOS und Linux. Die zusätzlichen Werkzeuge lassen sich lokal erstellen.

```sh
pnpm package:desktop
pnpm package:desktop --bundles deb
pnpm package:cli
pnpm package:agent
pnpm package:sdk
pnpm package:verify
pnpm package
```

Desktop-Installationspakete liegen in `target/release/bundle/`, die übrigen Pakete in `target/packages/`. `CARGO_TARGET_DIR` ändert das Stammverzeichnis. Die Website wird separat mit `pnpm --dir website build` erstellt.

### Web-Build und Vorschau

```sh
pnpm --dir apps/web check:wasm
pnpm --dir apps/web build
mkdir -p target/packages
pnpm --dir apps/web preview --host 127.0.0.1 --port 5297 --strictPort
```

[Vorschau](http://127.0.0.1:5297/?pkg=/samples/drive&lang=de) · [Statisches Hosting und HTTP Range](deploy/README.md)


### CLI-Archiv und Funktionstest

```sh
cargo build --release --locked -p xv-cli
target/release/xvdata --version
```

```sh
host=$(rustc -vV | awk '/^host:/ {print $2}')
version=$(target/release/xvdata --version | awk '{print $2}')
archive=$(bash packaging/make-cli-archive.sh "$host" target/release/xvdata "$version" "$PWD/target/packages")
echo "$archive"

smoke=$(mktemp -d)
tar -xf "$archive" -C "$smoke"
bash packaging/smoke-cli.sh "$smoke/xvdata-$version-$host/xvdata" "$version"
```

### Desktop-Installation und Updates

```sh
pnpm package:desktop
```

Klicken Sie auf der Startseite unten rechts auf **Über traxis** oder in der Arbeitsleiste auf die Version. Hier können Sie den Autor [Kunpeng Wang](mailto:msr.rsm@qq.com) kontaktieren, die E-Mail-Adresse kopieren, die Website besuchen, den [Quellcode](https://github.com/zeadix/traxis) einsehen, [Probleme melden](https://github.com/zeadix/traxis/issues) und die [MIT-Lizenz](LICENSE) offline lesen. Das Zahnrad oben rechts öffnet die Einstellungen.

Der Webviewer prüft `version.json` und fragt vor dem Neuladen nach. Mit Update-Quelle und öffentlichem Schlüssel prüft die Desktop-App täglich auf stabile oder Beta-Versionen und kontrolliert vor der Installation die Signatur. Siehe [Paketierung](packaging/README.md).

### Fernaufzeichnung unter Linux

Testen Sie im entpackten Verzeichnis `traxis-agent` zuerst mit synthetischen Daten. Laden Sie dann die passende ROS-Umgebung. Die zweite Aufzeichnung wird nach 10 Minuten oder 4 GB geteilt.

```sh
./traxis-agent record --source synthetic --seconds 5 -o ./sample
source /opt/ros/humble/setup.bash
./traxis-agent record --source ros2 --topics /tf,/tf_static,/odom --split-duration 10m --split-size 4GB -o ./captures
```

Mit `--compression zstd` bei `record` oder `manage` werden Nachrichtenblöcke verlustfrei komprimiert. Standard ist `none`. Prüfen Sie vorher die CPU-Reserve und die Warteschlangenlänge auf dem Gerät. Die Videokodierung bleibt unverändert.

Kameradaten werden standardmäßig im Original gespeichert. In der Geräteaufnahme lassen sich pro Kamera JPEG, H.264 oder HEVC, maximale Auflösung und Bildrate sowie eine zusätzliche Originalspur festlegen. FFmpeg muss auf dem Gerät installiert sein, um Bilder umzuwandeln. Ereignisse speichern Originalnachrichten. Der Arbeitsspeicher begrenzt den Vorlauf.

Bei einer Pause auf einem Schlüsselbild lädt die HTTP-Wiedergabe nur die dafür benötigten Seiten. Neue, nativ konvertierte XVP-Dateien können identische, geprüfte Videoseiten zwischen Kamerakanälen wiederverwenden. Die Einsparung hängt vom Anteil identischer Inhalte ab. Bitrate und separate Spuren bleiben erhalten.

Für verlustfreie Konvertierung gibt es `--compression fast`, `balanced` (Standard) und `compact`. Mit `--format bundle` entsteht eine einzelne Datei für HTTP-Bereichsanfragen.

Für die Fernsteuerung Token, Origin und Port laut [Agentenhandbuch](crates/xvp-agent/README.md) einrichten, `manage` starten und die Geräteaufzeichnung öffnen. Unterstützt werden ROS 1, ROS 2, Foxglove WebSocket und rosbridge. Nach einem Abbruch rettet `./traxis-agent recover damaged -o recovered.xvp` vollständige Blöcke in ein neues Paket.

### Konvertieren, prüfen und herunterladen

Stehen dem Prozess nur eine oder zwei logische CPUs zur Verfügung, senken beide Skripte automatisch die Priorität für Konvertierung und Prüfung und verarbeiten standardmäßig eine Datei nach der anderen. So bleibt mehr Rechenzeit für die Wiedergabe, die Konvertierung kann jedoch länger dauern. Verweigert das System die automatische Prioritätsänderung, geben die Skripte eine Warnung aus und bleiben bei einer Datei zur gleichen Zeit. Bei mehr als zwei CPUs oder unbekannter Anzahl behalten sie die aktuelle Priorität bei und verarbeiten standardmäßig bis zu zwei Dateien gleichzeitig.

Mit `--background` lässt sich die Priorität ausdrücklich senken, mit `--foreground` bleibt sie unverändert. Die beiden Optionen schließen sich aus. Mit `--jobs` legen Sie in beiden Modi die Zahl der gleichzeitig verarbeiteten Dateien fest. Ausgabequalität und Prüfungen bleiben gleich.

```sh
./scripts/mcap-to-xvp.sh drive.mcap output.xvp
./scripts/batch-convert.sh ./recordings ./converted --jobs 2 --resume --report report.csv
./scripts/validate.sh output.xvp
python3 scripts/pull.py http://127.0.0.1:9121 RECORDING_ID downloaded.xvp
```

### Dokumentation und SDKs

```sh
export XV_CLI="$PWD/target/release/xvdata"
pnpm --filter @xvdata/docs-site check
pnpm --filter @xvdata/docs-site build
pnpm --filter @xvdata/docs-site preview
```

Aktivieren Sie für das Wheel eine virtuelle Python-Umgebung. Die letzten Befehle verpacken den Viewer und die Erweiterungsvorlage lokal.

```sh
python -m pip install 'maturin>=1.5,<2'
maturin develop --release -m crates/xvdata-py/Cargo.toml
maturin build --release -m crates/xvdata-py/Cargo.toml -o target/wheels
```

```sh
mkdir -p target/packages
pnpm --dir packages/viewer pack --pack-destination "$PWD/target/packages"
pnpm --dir packages/create-xvdata-extension pack --pack-destination "$PWD/target/packages"
```

## Tests

```sh
pnpm --dir apps/web test:unit
pnpm --dir apps/web check:i18n
pnpm --dir apps/web check:tokens
pnpm --dir apps/web check:contrast
pnpm --dir apps/web check:inline

cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --exclude xv-desktop
cargo test -p xv-desktop
```

Starten Sie für die Browsertests den Entwicklungsserver auf Port 5183. Erstellen Sie vor der CSP-Prüfung den Web-Build.

```sh
pnpm --dir apps/web exec playwright install chromium
pnpm --dir apps/web check:devserver
pnpm --dir apps/web e2e
pnpm --dir apps/web e2e:list
pnpm --dir apps/web exec node e2e/launch.mjs
pnpm --dir apps/web exec node e2e/telemetry.mjs
pnpm --dir apps/web exec node e2e/workspace-shell.mjs
pnpm --dir apps/web exec node e2e/sidebar-docks.mjs
pnpm --dir apps/web exec node e2e/timeline-transport.mjs
pnpm --dir apps/web exec node e2e/project-layout.mjs
pnpm --dir apps/web exec node e2e/launch-directory.mjs
pnpm --dir apps/web exec node e2e/workbench-modes.mjs
pnpm --dir apps/web exec node e2e/panel-catalog.mjs
pnpm --dir apps/web exec node e2e/map.mjs
pnpm --dir apps/web e2e:all

pnpm --dir apps/web check:csp

XV_CSP_PORT=5289 pnpm --dir apps/web check:csp dist telemetry.mjs
```

Die Offline-Prüfung der gespeicherten Messungen mit neun Streams liefert wegen bekannter Zielverfehlungen den Status 1. Siehe Spalte `failed`.

```sh
node apps/web/scripts/check-nine.mjs --check docs/perf/2026-12-18/nine-retest
```

```sh
pnpm --dir website build
pnpm --dir website test
node apps/web/scripts/capture-portal.mjs --readme --check
```

## Arbeiten mit traxis

### Startseite und Layouts

Die Startseite enthält 42 synthetische Projekte. Der Browser erzeugt 30 bei Bedarf. Elf nutzen bestehende Datenpakete. Für die Kamerawiedergabe stehen drei Profile mit je einer XVP-Datei zur Wahl. Eine Karte öffnet das empfohlene Layout. Über die zuletzt geöffneten Projekte setzen Sie Ihren Entwurf fort. Mit `Esc` gelangen Sie zur Arbeitsfläche, über das Logo zurück. Die Sprache wählen Sie über das Globussymbol rechts neben dem Schalter für den hellen und dunklen Modus.

Unter **Empfohlen** finden Sie Objektverfolgung, A/B-Vergleich, Kamerawiedergabe und Fehlerdiagnose. Über **Funktionen** filtern Sie die übrigen Projekte. Die **Kurzanleitung** jeder Karte springt zur passenden Stelle und nennt das erwartete Ergebnis. Sie lässt sich in der Zeitleiste erneut öffnen. Die acht **Übungen** behandeln unter anderem Aufnahme, Konvertierung, Anonymisierung und die Suche in der privaten Bibliothek. Der Fortschritt bleibt lokal.

Für die Kamerawiedergabe im Projektordner zuerst `cargo build --release -p xv-cli`, dann `python3 -B tests/synth/gen_stream.py --missing` ausführen. Die [Anleitung](tests/synth/README.md) beschreibt die FFmpeg- und Python-Abhängigkeiten sowie die neuen Aufnahmen für AMR und Roboterarm. Für die Konvertierungsübung das Python-Paket `mcap` installieren und `cargo build -p xv-cli` sowie `python3 scripts/practice.py convert` ausführen.

Ziehen Sie Fenster zum Teilen oder Gruppieren als Tabs. Arbeitsbereiche können nur mit anderen Arbeitsbereichen gruppiert werden. Über Plus und Kopieren legen Sie weitere an. Beim Bearbeiten einer Vorlage entsteht eine eigene Kopie. In der Layoutliste importieren und exportieren Sie JSON. `Ctrl+Z` macht Änderungen rückgängig.

`Ctrl+K` durchsucht Panels, Topics und Felder. Die Suche ignoriert Großschreibung und Leerzeichen am Rand. `VhStAtE` findet `/vehicle/state`. Bestätigen Sie mit Enter. Ordnen Sie bei eigenen Geräten Felder in den Panel-Einstellungen zu und prüfen Sie die Einheiten. Der Faktor `3.6` wandelt m/s in km/h um. Die Angabe eines Koordinatensystems allein bewirkt keine Transformation.

[Grundlagen](https://traxis.zeadix.com/docs/de/guide/basics.html) · [Projekte](https://traxis.zeadix.com/docs/de/guide/projects.html) · [Panel-Handbuch](https://traxis.zeadix.com/de/panels/)

<details>
<summary>Lokale Links zu allen 42 Projekten</summary>

| Projekt | Prüfpunkte |
| --- | --- |
| [Objektverfolgung](http://localhost:5183/?sample=tracking&lang=de) | Verlust und Wiedererfassung in allen Ansichten |
| [A/B-Erkennungsvergleich](http://localhost:5183/?sample=regression&lang=de) | Zeitabgleich und Fehlklassifikationen |
| [Neun Kameras](http://localhost:5183/?sample=streaming&lang=de) | H.264 · Punktwolken-Stream |
| [Sensorfehleranalyse](http://localhost:5183/?sample=faults&lang=de) | Drift, Lücken und GPS-Ausfall |
| [Dateiübergreifende Wiedergabe](http://localhost:5183/?sample=sequence&lang=de) | Drei MCAPs, Bremsung und Lücke |
| [GPS-Wiedererfassung](http://localhost:5183/?sample=gps-recovery&lang=de) | Zwei Fahrzeuge, Kursabweichung |
| [Rohdatenprotokolle](http://localhost:5183/?sample=protocols&lang=de) | CAN + DBC · MAVLink · ULog · AIS |
| [Motorbild und Ton](http://localhost:5183/?sample=acoustics&lang=de) | Lagerschaden und Vibration |
| [Notbremsung in der Stadt](http://localhost:5183/?sample=aeb&lang=de) | Cockpit · Bremsverhalten · AEB |
| [Rekuperation](http://localhost:5183/?sample=regen&lang=de) | 96 Zellen · Strom · Motor |
| [Kraftregelung des Roboterarms](http://localhost:5183/?sample=force&lang=de) | Gelenkwinkel · Kraft und Drehmoment am Handgelenk |
| [CAN-Bus-Dekodierung](http://localhost:5183/?sample=can&lang=de) | Rohframes · DBC · Dekodierte Signale |
| [Omnidirektionales Fahrwerk](http://localhost:5183/?sample=omni&lang=de) | Raddrehzahlen · Pfad · Lage |
| [Lenkung und Spurwechsel](http://localhost:5183/?sample=steering&lang=de) | Lenkung · Soll- und Istwert · Räder |
| [Kurvenfahrt mit dem Motorrad](http://localhost:5183/?sample=motorcycle&lang=de) | Lenker · Schräglage · Vorder- und Hinterrad |
| [LiDAR-Punktwolke einer Stadt](http://localhost:5183/?sample=lidar&lang=de) | 10 Hz simuliert · Intensität oder Höhe |
| [Fahrt mit mehreren Kameras](http://localhost:5183/?sample=fusion&lang=de) | Vier synchrone Ansichten · 3D-Punktwolke · Objektprojektion |
| [Mehrkanal-Videodekodierung](http://localhost:5183/?sample=drive&lang=de) | Vier Farbtestbilder · PointCloud2 · XVP |
| [Sechsachsiger Roboterarm](http://localhost:5183/?sample=arm&lang=de) | Gelenke · Tracking-Fehler · Werkzeughaltung |
| [Mobile Navigation](http://localhost:5183/?sample=amr&lang=de) | Rasterkarte · Plan · Odometrie |
| [Sichtgeführter Griff](http://localhost:5183/?sample=grasp&lang=de) | Kameras · Greifer · Episode |
| [Humanoide und Dual Arme](http://localhost:5183/?sample=humanoid&lang=de) | Werkzeugpfade · Gelenke · Saldo |
| [ROS2 gemischt](http://localhost:5183/?sample=misc-ros2&lang=de) | LaserScan / Path / OccupancyGrid / TF: siehe die 2D Flugbahn und 3D Szenetafeln |
| [ROS2 Single-File-Bundle](http://localhost:5183/?sample=misc-ros2-bundle&lang=de) | Die gleiche Mischung ROS 2 Sample als eine Datei: eine einzelne .xvp Datei ist ein ganzes Paket |
| [ROS Marker](http://localhost:5183/?sample=markers-ros2&lang=de) | MarkerArray alle Typen + Automodell |
| [ROS 2 Bilder](http://localhost:5183/?sample=images-ros2&lang=de) | Farb- und Tiefenbilder |
| [ROS 1 Posen und Nachrichten](http://localhost:5183/?sample=simple-ros1&lang=de) | 3D Position und Richtung · PoseStampft · Zahlen und Text |
| [ROS 2 Meldungen](http://localhost:5183/?sample=simple-ros2&lang=de) | Nachrichtenstruktur · Rohdaten |
| [Inspektion mit Vierbeiner](http://localhost:5183/?sample=quadruped&lang=de) | Kontaktkräfte · Schrittzyklen |
| [Hindernisfahrt mit Radbeinen](http://localhost:5183/?sample=wheel-leg&lang=de) | Rollen · Schreiten · Aufsetzen |
| [Steigung mit Kettenantrieb](http://localhost:5183/?sample=tracked&lang=de) | Antrieb links und rechts · Lage |
| [Sechsbeiniger Gang](http://localhost:5183/?sample=hexapod&lang=de) | Stützmuster · Signalausfall |
| [Übergabe zwischen Roboterarmen](http://localhost:5183/?sample=bimanual&lang=de) | Werkzeugposen · Tastsinn |
| [Mobile Manipulation](http://localhost:5183/?sample=mobile-pick&lang=de) | Basisbewegung · Werkzeugabweichung |
| [Lastverlagerung beim Vierbeiner](http://localhost:5183/?sample=quad-load&lang=de) | Last vorne links · Stabilisierung |
| [Gewichtsverlagerung beim Zweibeiner](http://localhost:5183/?sample=biped&lang=de) | Stützphasenwechsel · Fußkräfte |
| [Vermessung mit Quadrokopter](http://localhost:5183/?sample=quad-flight&lang=de) | Fluginstrumente · Gimbal |
| [Starrflügler-Mission](http://localhost:5183/?sample=fixed-wing&lang=de) | Fluglage · Fluggeschwindigkeit · Höhe |
| [Vermessung mit Katamaran](http://localhost:5183/?sample=usv&lang=de) | Ruder · Doppelantrieb |
| [Begegnungen im Hafen](http://localhost:5183/?sample=harbor-ais&lang=de) | AIS-Ziele · Verlauf |
| [Drohne bei Seitenwind](http://localhost:5183/?sample=gust-flight&lang=de) | Windböe · Querabweichung |
| [Vermessungsboot im Flachwasser](http://localhost:5183/?sample=shoal&lang=de) | Mehrstrahlsonar · Verzögerung |

</details>

[Ausführliche Anleitung auf Chinesisch](README.zh-CN.md#启动页与项目布局)

### Kameras und LiDAR

Die 30 Sekunden lange Straßenszene läuft mit 10 Hz und vier Kameras mit je 800 × 450 Pixeln. Bei 14 s überquert ein Fußgänger die Straße, bei 24 s kommt Gegenverkehr. Schalten Sie die Projektionen über die 3D-Option der Kamerawand ein. Geometrische Projektionen können verdeckte Objekte zeigen. Im LiDAR-Beispiel können Sie für `/lidar/points` zwischen Höhe und Intensität wechseln.

Die Renderüberwachung zeigt Aktualisierungsraten und Gründe für einen Wechsel des Renderers. Der 3D-Automatikmodus versucht nacheinander WebGPU, WebGL2 und Canvas 2D. WebCodecs allein belegt keine Hardwaredekodierung. Jedes 3D-Panel kann dem Design der App folgen oder eigene Farben verwenden.

### Roboterwiedergabe

[Mobile Navigation](http://localhost:5183/?lang=de&sample=amr) · [Sechsachsiger Roboterarm](http://localhost:5183/?lang=de&sample=arm) · [Sichtgeführter Griff](http://localhost:5183/?lang=de&sample=grasp) · [Humanoide und Dual Arme](http://localhost:5183/?lang=de&sample=humanoid)

Laden Sie eine lokale URDF mit Meshes, die enthaltene `robot.urdf` oder ein Topic mit der Modellbeschreibung. Wählen Sie TF, Vorwärtskinematik oder TF mit Ergänzung durch Gelenkdaten. Allein für `/joint_states` ist weiterhin das passende Modell nötig. Prüfen Sie die vier synthetischen Aufzeichnungen mit `node tests/synth/check-robots.mjs`. Für folgende Tests muss der Entwicklungsserver laufen.

```sh
(cd apps/web
node e2e/project-layout.mjs
node e2e/robot-model.mjs
node e2e/robot-indexed.mjs
node e2e/robot-preferences.mjs
node e2e/robot-workspaces.mjs
)
```

### Eine Fahrt auswerten

[Technischer Arbeitsbereich](http://localhost:5183/?lang=de&pkg=/samples/drive&desk=engineering&t=15) · [Fokusansicht](http://localhost:5183/?lang=de&pkg=/samples/drive&desk=focus&t=15)

![Punktwolke, Kameratestbilder und Kurven bei 15 s](docs/images/workbench.png)

Die Testbilder dienen der Synchronisationsprüfung. Vergrößern Sie eine Kamera per Doppelklick oder tauschen Sie Ansichten durch Ziehen des Titels. Suchen Sie in der Signalanalyse nach Abschnitten, in denen `speed_kph` auf `/vehicle/state` zwei Sekunden lang über 30 liegt. Wählen Sie den dritten Treffer und wiederholen Sie 12,4–17,6 s.

![Dritter Geschwindigkeitstreffer mit Schleifenbereich](docs/images/review-event.png)

### Eigene Aufzeichnungen öffnen

Ziehen Sie eine MCAP- oder ROS-1-Bag-Datei in den Viewer oder drücken Sie `Ctrl+O` (macOS `⌘O`). Die Daten bleiben lokal. Indizierte MCAP-Dateien werden abschnittsweise geladen. Konvertieren Sie nicht indizierte Dateien über 64 MiB sowie Dateien mit Blöcken über 64 MiB vor oder nach Dekompression per CLI. Verwenden Sie einen neuen Zielpfad.

```sh
cargo build --release -p xv-cli
target/release/xvdata convert recording.mcap -o out --video --codec avc
target/release/xvdata convert recording.mcap -o original.xvp --format bundle --compression balanced
target/release/xvdata verify original.xvp --source recording.mcap
target/release/xvdata benchmark original.xvp
target/release/xvdata validate out
target/release/xvdata serve out --port 8080
```

[Konvertierte Aufzeichnung öffnen](http://localhost:5183/?lang=de&pkg=http://127.0.0.1:8080)

Die Spuransicht im Datenquellenfenster zeigt Nachrichtenanzahl, mittlere Frequenz, Blockgröße und Kompressionsverhältnis direkt aus dem Index. Bei abschnittsweise konvertierten MCAP-Dateien gelten die Werte für den aktuellen Abschnitt. Der Render-Monitor im Werkzeugmenü exportiert bis zu 60 Messungen als JSON ohne Topic-Namen und Quelladressen.

Der lokale Lesetest nutzt den Betriebssystemcache. Bei einem abgeschnittenen Zentralverzeichnis am Dateiende kann eine neue Datei erstellt werden. Alle Einträge und Nutzdaten müssen intakt sein. Dateien mit nachträglich angehängten Verzeichnisgenerationen sind ausgeschlossen.

```sh
target/release/xvdata repair truncated.xvp -o recovered.xvp
target/release/xvdata verify recovered.xvp
```

Mit `-o recording.xvp --format bundle` entsteht eine einzelne Datei. ROS 2 DB3 lässt sich mit CLI oder Desktop-App konvertieren. Für CSV, Parquet, Arrow, BLF, ASC und MF4 siehe `python3 tools/xvimport.py --help`. Live-Daten können über rosbridge, Foxglove Bridge oder einen XVP-Stream eingehen.

Beim lokalen Import von MAVLink, PX4 ULog, NMEA 0183/2000, AIS und candump gelten 250.000 Nachrichten und jeweils 64 MiB für Eingabe und dekodierte Daten als Obergrenze. Eine zugehörige DBC-Datei darf bis zu 2 MiB groß sein.

### Karten und GPS

Die Karte erkennt `NavSatFix`, `LocationFix` sowie Breiten- und Längengrade. Über die Feldzuordnung lassen sich bis zu acht Spuren überlagern. Ein Klick auf die Spur springt zur Messzeit. Das Standardraster ist offline. Online-Kartenanbieter sehen den abgerufenen Kartenausschnitt.

Die Fußzeile zeigt doppelte Zeitstempel und die Strecke im geladenen Fenster an. **Nächste Position nach Lücke** springt zum ersten gültigen Punkt nach einem Ausfall. Lücken und ungültige Intervalle zählen nicht zur Strecke.

### Mehrere Kameras streamen

Erstellen Sie schmalere Vorschauspuren in einem neuen Verzeichnis. Das Werkzeug liest die Aufzeichnung zweimal.

```sh
python3 scripts/camera-preview.py recording.mcap drive-web --cli target/release/xvdata --width 640
target/release/xvdata serve drive-web --port 8081
```

Öffnen Sie `http://127.0.0.1:8081` im Viewer. Stellen Sie `preview/` mit dem Hauptpaket bereit. Ein Doppelklick auf eine Kachel zeigt das Original. Pixelwerte und Bildschirmfotos beziehen sich auf die angezeigte Auflösung.

### Vergleichen und teilen

Richten Sie zwei Aufzeichnungen am Start, am Spitzenwert oder manuell aus. Für die zweite Quelle gilt `B = A − offset`. Prüfen Sie vor dem Teilen Adressen, Layouttexte und Felder. Links enthalten weder Medien noch Anmerkungen. Empfänger benötigen Datenzugriff. Bei Speicherfehlern exportieren Sie die Anmerkungen als JSON.

Im Ereigniszentrum lassen sich bis zu acht Bedingungen gruppieren. Für `(A ODER B) UND C` die erste Zeile mit `(` beginnen, die zweite mit `)` abschließen und in Zeile zwei und drei die Operatoren wählen. Ohne Klammern hat UND Vorrang.

### [Plugin-Store](https://traxis.zeadix.com/de/plugins/)

Unter Werkzeuge → Erweiterungen installieren und aktualisieren Sie API-3-Pakete. Bei installierten Plugins prüft traxis zum Start den Katalog. Offline ist die mitgelieferte Liste verfügbar. Updates erfolgen per Klick mit SHA-256-Prüfung.

Wählen Sie Tianditu und geben Sie für WMTS einen temporären Browser-Schlüssel ein. Google Maps, AMap und Baidu liefern **manuell abgerufene Standortbilder**. Starten Sie den lokalen Dienst mit Node.js 22.18+ und konfigurieren Sie den Schlüssel. Anfragen teilen den Standort mit dem Anbieter und können kostenpflichtig sein. OSM und NASA benötigen keinen Schlüssel.

```sh
node website/public/map-bridge.mjs
```

## Erweiterungen

Der Arbeitsbereich lädt nur `.xvext`-Pakete mit API 3, etwa `"engines": ">=3.0.0"`. Installieren Sie Signal Lab unter Werkzeuge → Erweiterungen. Öffnen Sie `lab:wave` mit 301 synthetischen Nachrichten. Suchen Sie mit `Ctrl+K` nach Signal Monitor. Menüs, Schaltflächen der Werkzeugleiste und Tastenkürzel müssen ausdrücklich freigegeben werden.

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

Installieren Sie das Paket aus `my-lab/dist/` in der Erweiterungsverwaltung. Der eingebettete Viewer nutzt das eigenständige Nachrichtenprotokoll `xvdata.v2`.

## Quellcode und Mitarbeit

Die [Rust-Crates](crates/) importieren Aufzeichnungen und indizieren XVP-Pakete nach Zeit, Kanal und Bytebereich. Der [Viewer](apps/web/) liest die Daten über WASM, steuert die Wiedergabe und synchronisiert die Panels.

[CLI](crates/xv-cli/) · [Desktop](apps/desktop/) · [Python](crates/xvdata-py/) · [MCP](crates/xv-mcp/) · [Viewer SDK](packages/viewer/) · [XVP](docs/format-spec.md) · [API](docs-site/reference/extensions.md)

[Mitwirken](CONTRIBUTING.md) · [Entwicklungsplan](docs/dev-plan.md) · [Änderungen](CHANGELOG.md) · [Sicherheit](SECURITY.md)

## Lizenz

Die [MIT-Lizenz](LICENSE) erlaubt kommerzielle Nutzung, Änderung und Weitergabe. Bewahren Sie den Urheberrechtshinweis und den Lizenztext in Kopien oder wesentlichen Teilen der Software auf. Für Drittanbieterkomponenten gelten die jeweiligen Lizenzen.

[NOTICE](NOTICE) · [Rust](licenses/rust.md) · [Web](licenses/web.md)

[English](README.md)　·　[简体中文](README.zh-CN.md)　·　**Deutsch**　·　[日本語](README.ja.md)
