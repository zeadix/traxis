export const languages = { zh: "简体中文", en: "English", de: "Deutsch", fr: "Français", ja: "日本語" };
export const prefix = lang => lang === "en" ? "" : lang + "/";

const labels = {
  website: "官网首页|Traxis home|Traxis-Startseite|Accueil Traxis|公式サイト",
  learn: "教程中心|Tutorials|Lernzentrum|Tutoriels|チュートリアル",
  directory: "按面板查找|Browse by panel|Nach Panel suchen|Parcourir les panneaux|パネル別に探す",
  basics: "第一次回放|Your first replay|Erste Wiedergabe|Première lecture|初めての再生",
  projects: "跟着示例做复盘|Guided projects|Praxisprojekte|Projets guidés|実践プロジェクト",
  toolchain: "设备录制与转换|Record and convert|Aufnehmen und konvertieren|Enregistrer et convertir|機器の収録と変換",
  extend: "开发一个扩展|Build an extension|Erweiterung erstellen|Créer une extension|拡張機能の開発",
  intro: "从一段录制开始，跟着事件时间练习。下方可按用途查找每个面板的操作步骤。|Start with a recording and practice at specific events. Browse panel instructions by task below.|Mit einer Aufnahme beginnen und an konkreten Ereignissen üben. Die Anleitungen sind nach Aufgabe sortiert.|Partez d’un enregistrement et travaillez sur des événements précis. Retrouvez chaque panneau par tâche ci-dessous.|記録を開き、特定のイベントで操作を練習します。下から目的別にパネルの手順を選べます。",
  start: "打开练习|Try in viewer|Übung öffnen|Ouvrir l’exercice|演習を開く",
  viewer: "打开工作台|Open viewer|Arbeitsbereich öffnen|Ouvrir l’atelier|ワークベンチを開く",
  input: "数据与配置|Data and settings|Daten und Einstellungen|Données et réglages|データと設定",
  steps: "动手练习|Try it|Ausprobieren|Mise en pratique|操作手順",
  goal: "核对结果|Check the result|Ergebnis prüfen|Vérifier le résultat|結果の確認",
  problem: "看不到预期结果时|Troubleshooting|Fehlersuche|Dépannage|うまくいかない場合",
  related: "接着练习|Next exercises|Weitere Übungen|Pour continuer|次の演習",
  demo: "示例专用|Project only|Nur im Beispiel|Propre à l’exemple|サンプル専用",
  tool: "工作台工具|Workbench tool|Werkzeug|Outil|ツール",
  panel: "功能面板|Panel|Panel|Panneau|パネル",
  toolOpen: "从窗口菜单打开功能面板，搜索上方名称，点击对应工具。|Open Panels from Window. Search for this name and click the tool.|Über Fenster die Panels öffnen, nach diesem Namen suchen und Werkzeug wählen.|Ouvrez les panneaux dans Fenêtre puis recherchez le nom et cliquez sur l’outil.|ウィンドウからパネル一覧を開き、上記の名前を検索してツールを選びます。",
  panelOpen: "若尚未显示，在「窗口 → 功能面板」中搜索上方名称并添加。选中面板，打开「面板配置」或使用面板内控件。|If absent, add by name under Window → Panels. Select the panel and use Panel settings or the controls inside it.|Falls nötig unter Fenster → Panels nach Namen hinzufügen. Panel auswählen und über Einstellungen oder direkt im Panel konfigurieren.|Si nécessaire, ajoutez le panneau par son nom dans Fenêtre → Panneaux. Sélectionnez-le puis utilisez ses réglages ou commandes intégrées.|表示がなければウィンドウのパネル一覧で名前を検索して追加します。選択後、パネル設定またはパネル内の操作部を使います。",
  demoOpen: "打开指定示例和配套布局。此仪表使用示例的内置字段，其他工程请选下方相关的通用面板。|Open the named project and its layout. This instrument uses built-in fields from that example. For other recordings use a general panel.|Das angegebene Beispiel mit Layout öffnen. Dieses Instrument nutzt die eingebauten Felder. Für andere Aufnahmen ein allgemeines Panel wählen.|Ouvrez cet exemple et sa disposition. L’instrument utilise les champs intégrés. Pour vos données, utilisez un panneau général.|指定のサンプルとレイアウトを開きます。この計器は組み込みの項目を使います。他の記録では汎用パネルを使います。",
  online: "此练习通过网络读取公开示例。若加载失败，可打开同类本地录制，按字段重新绑定。|This exercise loads a public sample online. If unavailable, open a similar local recording and rebind its fields.|Die Übung lädt ein öffentliches Beispiel online. Falls nicht verfügbar, ähnliche lokale Aufnahme öffnen und Felder neu zuordnen.|L’exercice lit un exemple public en ligne. Si nécessaire, ouvrez un fichier local similaire et réassociez les champs.|オンラインの公開サンプルを読み込みます。利用できない場合は同様のローカル記録を開き、項目を割り当て直します。",
  own: "自备录制|Bring a recording|Eigene Aufnahme|Votre enregistrement|手元の記録",
  preview: "示例工作区|Example workspace|Beispielansicht|Espace de travail de l’exemple|サンプルのワークスペース",
  projectsIntro: "先打开工程，再按下列顺序练习。切换面板教程时可保留同一个工作区。|Open a project and work through its panels in order. Keep the same workspace while reading the next lesson.|Projekt öffnen und die Panels der Reihe nach bearbeiten. Den Arbeitsbereich für weitere Schritte offen lassen.|Ouvrez le projet puis suivez les panneaux dans l’ordre. Gardez le même espace pendant la lecture.|プロジェクトを開き、同じワークスペースで各パネルを順に練習します。",
  notes: "更多资料|Reference|Referenz|Références|参考資料",
  duplicate: "另存自己的布局|Save a personal layout|Eigenes Layout sichern|Enregistrer une disposition|自分のレイアウトを保存",
  open: "打开数据|Open data|Daten öffnen|Ouvrir des données|データを開く",
  seek: "播放与定位|Replay and seek|Abspielen und suchen|Lecture et navigation|再生と移動",
  bind: "添加和绑定面板|Add and bind a panel|Panel hinzufügen und verbinden|Ajouter et lier un panneau|パネルの追加と設定",
  instruments: "按设备查看仪表|Read instruments by device|Instrumente nach Gerät ablesen|Lire les instruments par appareil|機器別に計器を読む",
  mapping: "映射自定义字段|Map vendor signals|Eigene Signale zuordnen|Associer les signaux du constructeur|独自の信号を割り当てる",
  skin: "语言和外观|Language and appearance|Sprache und Darstellung|Langue et apparence|言語と外観",
  record: "先试录五秒|Record five seconds|Fünf Sekunden aufnehmen|Enregistrer cinq secondes|5 秒間の試験収録",
  ros: "采集 ROS 2|Record ROS 2|ROS 2 aufnehmen|Capturer ROS 2|ROS 2 から収録",
  serve: "转换并通过 HTTP 回放|Convert and replay over HTTP|Konvertieren und per HTTP abspielen|Convertir et lire par HTTP|変換と HTTP 再生",
  scaffold: "生成工作台扩展|Scaffold the extension|Grundgerüst erzeugen|Générer le projet|ひな形の生成",
  install: "安装和验证|Install and verify|Installieren und prüfen|Installer et vérifier|インストールと確認",
  optin: "启用入口与卸载|Enable controls and uninstall|Bedienung aktivieren und entfernen|Activer les commandes et désinstaller|操作の許可と削除"
};

const issues = {
  calib: "逐路核对内参、图像尺寸和外参。不要把另一相机的标定用于当前图像。|Check intrinsics, resolution and transforms per camera. Use calibration from the same camera.|Intrinsik, Auflösung und Transformation je Kamera prüfen.|Vérifiez paramètres internes, résolution et repères de chaque caméra.|各カメラ固有の内部パラメータ、解像度、外部変換を確認します。",
  video: "先看轨道编码和关键帧。检查浏览器解码支持，改用支持该编码的环境复测。|Check track codec, keyframes and browser decoding support. Retry on a compatible device.|Codec, Schlüsselbilder und Browserunterstützung prüfen.|Vérifiez codec, images clés et compatibilité du navigateur.|コーデック、キーフレーム、ブラウザーの復号対応を確認します。",
  tf: "核对 frame_id、时间戳和完整坐标链。缺失 TF 时先回到有变换数据的时刻。|Check frame_id, timestamps and the whole transform chain. Seek to a time covered by TF.|frame_id, Zeit und Transformationskette prüfen. Zeitpunkt mit TF wählen.|Contrôlez frame_id, les dates et la chaîne de transformations à un instant couvert par TF.|frame_id、時刻、変換経路を確認し TF が有効な時点へ戻ります。",
  gps: "先验证经纬度顺序、单位和定位质量。无底图时检查瓦片网络。|Check latitude and longitude order, units and fix quality. Check tile access for a missing basemap.|Koordinatenfolge, Einheit, Ortung und Zugriff auf Kartenkacheln prüfen.|Vérifiez ordre des coordonnées, unités, qualité de position et accès aux tuiles.|緯度経度の順、単位、測位品質、地図タイルへの接続を確認します。",
  number: "确认路径指向数值叶节点，时间范围内有采样。空值不能当作零。|Pick a numeric leaf with samples inside the range. Missing values differ from zero.|Numerisches Feld und Messpunkte im Bereich prüfen. Fehlend bedeutet nicht null.|Choisissez un champ numérique échantillonné dans cet intervalle. Une absence diffère de zéro.|数値の末端フィールドと区間内のサンプルを確認します。欠損とゼロを区別します。",
  field: "在原始消息中核对字段拼写、嵌套层级和数组长度，切换来源后重新选择。|Check spelling, nesting and array length in raw messages. Reselect after a source change.|Feldnamen, Struktur und Arraylänge prüfen. Nach Quellenwechsel neu wählen.|Vérifiez noms, structure et taille des tableaux puis refaites la sélection après un changement de source.|生メッセージで綴り、階層、配列長を確認し、ソース変更後は選び直します。",
  audio: "检查标签页是否静音。先用完整 WAV 片段验证解码，再核对采样率和通道。|Check tab mute. Try a complete WAV clip, then verify sample rate and channels.|Stummschaltung, vollständige WAV-Datei, Abtastrate und Kanäle prüfen.|Vérifiez sourdine, fichier WAV complet, fréquence et canaux.|ミュート、完全な WAV、サンプリング周波数とチャンネルを確認します。",
  topic: "清空过滤并核对来源的时间范围与编码。只检查扫描到的通道。|Clear filters. Verify source time span and encoding. Check which channels were scanned.|Filter leeren und Zeitspanne, Kodierung sowie erfasste Kanäle prüfen.|Effacez les filtres et vérifiez durée, encodage et canaux analysés.|絞り込みを解除し、期間、符号化、走査済みチャンネルを確認します。",
  local: "确认重新打开的是原录制和对应布局。清除本地存储前先导出需要的内容。|Reopen the same recording and layout. Export needed content before clearing site storage.|Gleiche Aufnahme und gleiches Layout prüfen. Vor dem Löschen Daten exportieren.|Rouvrez le même fichier et la même disposition. Exportez avant d’effacer les données locales.|元の記録とレイアウトを開きます。ローカル保存を消す前に書き出します。",
  sync: "确认偏移量单位是毫秒。分别检查录制时间和消息头时间，排除无交集的区间。|Check offset in milliseconds. Distinguish log and header time and verify overlap.|Versatz in ms prüfen. Aufzeichnungszeit und Kopfzeit sowie Überlappung kontrollieren.|Vérifiez le décalage en ms, les temps de capture et d’en-tête et le recouvrement.|オフセットはミリ秒です。記録時刻とヘッダー時刻を区別し、区間の重なりを確認します。",
  mapping: "在面板配置核对设备前缀和字段映射。手动指定数据源并检查量纲。|Check the device prefix and field mappings. Bind the source manually and verify units.|Gerätepräfix und Feldzuordnung prüfen. Quelle manuell wählen und Einheiten prüfen.|Vérifiez préfixe et champs, associez la source manuellement et contrôlez les unités.|機器の接頭辞と割り当てを確認して手動でソースを選び、単位を確認します。",
  joint: "按名称对齐关节，检查弧度与角度、URDF 名称和数组长度。|Align joints by name. Check radians versus degrees, URDF names and array lengths.|Nach Gelenknamen abgleichen und Winkelmaß, URDF und Arraylängen prüfen.|Alignez les noms et contrôlez unité angulaire, URDF et longueurs des tableaux.|関節名で対応付け、ラジアンと度、URDF 名、配列長を確認します。",
  contact: "核对足端顺序。仅在力值单位为牛顿时调整接触阈值和迟滞，断采要保留为空。|Match foot order. Tune threshold and hysteresis only for newton readings. Keep dropouts missing.|Fußreihenfolge prüfen. Schwelle und Hysterese nur bei Newton anpassen. Lücken offen lassen.|Vérifiez l’ordre des pieds. Réglez seuil et hystérésis en newtons. Conservez les lacunes.|足の順を確認し、ニュートンの値のみ閾値とヒステリシスを調整します。欠測は空欄のままにします。",
  depth: "核对水深参考面、无效标记、采样间隔和声速。缺少基准时不要推算净空。|Check datum, validity, sampling interval and sound speed. Clearance needs a known datum.|Bezugsniveau, Gültigkeit, Intervall und Schallgeschwindigkeit prüfen.|Vérifiez référence, validité, période et vitesse du son avant tout calcul de dégagement.|深度基準、有効フラグ、周期、音速を確認します。基準なしで余裕を推定しません。",
  demo: "重新选择配套示例布局，把播放头移到事件时刻。若载入了自己的录制，请使用通用面板。|Restore the project layout and seek to the event. Use general panels for personal recordings.|Beispiellayout wiederherstellen und Ereignis anspringen. Für eigene Daten allgemeine Panels nutzen.|Rétablissez la disposition de l’exemple et rejoignez l’événement. Pour vos fichiers, utilisez les panneaux généraux.|対応するサンプルのレイアウトに戻しイベントへ移動します。自分の記録では汎用パネルを使います。"
};
export function translator(lang) {
  const index = Object.keys(languages).indexOf(lang);
  return (value) => {
    const parts = value.split("|");
    if (parts.length !== 5 || parts.some(part => !part.trim()) || index < 0) throw Error("Incomplete translation " + value);
    return parts[index];
  };
}

export function text(lang) {
  const tr = translator(lang);
  const translate = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, tr(value)]));
  return { ...translate(labels), errors: translate(issues) };
}
export const paths = ["learn", "basics", "projects", "toolchain", "extend"];
