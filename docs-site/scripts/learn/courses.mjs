import { reviewWorkflow } from "./review.mjs";
import { workshops } from "./workshops.mjs";
import practice from "../../../apps/web/src/start/practice.json" with {type:"json"};

// The launcher and these exercises use the same task and success criteria.
function labs(tr,code,open) {
  const cli="cargo build -p xv-cli\n";
  const exercises=[
    ["live","FFmpeg · Python websockets ≥ 13","python3 scripts/practice.py live"],
    ["record","Linux · Rust · FFmpeg","cargo build -p xvp-agent\npython3 scripts/practice.py record --width 320"],
    ["convert","Rust · Python mcap",cli+"python3 scripts/practice.py convert"],
    ["share"],
    ["cloud","Linux · prlimit · Rust · Python mcap · pnpm",cli+"pnpm --dir apps/web build\npython3 scripts/practice.py cloud --role editor"],
    ["layout",null,null,"fusion"], ["windows",null,null,"drive"], ["plugins",null,null,"aeb"],
  ];
  return ["## "+tr(practice.title)+" {#labs}",tr(practice.local),
    tr("命令各自独立。脱敏练习复用转换练习的输出。只想运行自检时，给 Python 命令追加 `--check`，退出时会清理临时数据。|Run each command separately. Redaction reuses the conversion output. For an automated check with cleanup, append `--check` to the Python command.|Befehle einzeln ausführen. Für die Feldfilterung die Konvertierungsausgabe nutzen. `--check` am Ende des Python-Befehls startet einen Selbsttest und entfernt temporäre Daten.|Exécutez les commandes séparément. Le masquage réutilise la sortie de la conversion. Ajoutez `--check` à la commande Python pour tester et supprimer les données temporaires.|各コマンドは個別に実行します。フィールドの除外には変換結果を使います。Python コマンドに `--check` を付けると、自動テスト後に一時データが削除されます。"),
    ...exercises.flatMap(([key,context,command,sample])=>{
      const [name,action,result]=practice[key].map(value=>tr(value));
      const task=["### "+name+" {#lab-"+key+"}"];
      if(command)task.push(context,code(command));
      if(sample)task.push(open(null,{sample,time:0,layout:null}));
      task.push(action);
      if(key==="live")task.push("`ws://127.0.0.1:9099` · `/speed` · `/camera/image/compressed`");
      task.push("**"+tr(practice.check)+"**  \n"+result);
      return task;
    })];
}


export function courses({lang, t, tr, link, panelLink, chain, open, screenshot, samples, page, lessons, i}) {
  const chapter = key => "## " + t[key];
  const code = body => "```sh\n" + body + "\n```";
  const ref = (id, name) => "[" + name + "](" + (lang === "zh" ? "/zh/" : "/") + id + ")";
  const basics = page("basics", t.basics, link("learn"), open("wall"),
    chapter("open"),
    tr("先用上方链接打开四路相机练习。换用自己的数据时，点击顶栏「打开」，选择本地 MCAP、ROS bag 或 XVP，也可以打开 HTTP 地址或实时连接。通过项目名旁的位置确认来源。|Try the four-camera exercise above. For your own data choose Open in the top bar and select a local MCAP, ROS bag or XVP, an HTTP address or a live connection. Verify the source next to the project name.|Oben die vier Kameras öffnen. Eigene MCAP-, ROS-bag- oder XVP-Daten über Öffnen, eine HTTP-Adresse oder eine Live-Verbindung laden. Die Quelle steht neben dem Projektnamen.|Essayez les quatre caméras ci-dessus. Dans Ouvrir, choisissez votre fichier MCAP, ROS bag ou XVP, une adresse HTTP ou une connexion en direct. Vérifiez la source à côté du projet.|上のリンクで 4 台のカメラを開きます。自分のデータは「開く」から MCAP、ROS bag、XVP、HTTP アドレス、ライブ接続を選択します。プロジェクト名の横でソースを確認します。"),
    screenshot("fusion"),
    chapter("seek"),
    tr("按空格播放和暂停。拖到第 14 秒，逐步前后移动。前摄行人框、3D 行人和速度曲线应该对应同一停车事件。回到 3 秒比较巡航速度。|Press Space to play and pause. Seek to 14 s and step both ways. Match the pedestrian box, 3D pedestrian and speed trace at the stop. Return to 3 s to compare cruising speed.|Mit Leertaste starten und pausieren. Zu 14 s ziehen und schrittweise vor und zurück gehen. Person im Bild und in 3D mit der Geschwindigkeit beim Halt vergleichen. Bei 3 s die Fahrt prüfen.|La barre d’espace lance ou suspend la lecture. À 14 s, avancez puis reculez par pas. Comparez piéton, cadre et vitesse à l’arrêt. Revenez à 3 s pour la vitesse en marche.|スペースで再生と停止を切り替えます。14 秒へ移動して前後にコマ送りし、画像の枠と 3D の歩行者、停止時の速度を照合します。3 秒に戻り走行時と比較します。"),
    chain("wall plot scene3d"),
    chapter("bind"),
    tr("示例默认选中左侧「功能面板」，相邻的「话题」可查数据源，「布局」可切换视图。如果关闭了面板列表，从「窗口 → 功能面板」重新打开。|Examples start on Panels at the left. Use Topics to inspect the source and Layouts to switch views. Reopen a closed list from Window → Panels.|Links ist bei Beispielen zuerst Panels aktiv. Unter Themen die Quelle prüfen und unter Layouts die Ansicht wechseln. Die Liste über Fenster → Panels wieder öffnen.|Les exemples s’ouvrent sur Panneaux à gauche. Consultez la source dans Sujets et changez de vue dans Dispositions. Pour rouvrir la liste, utilisez Fenêtre → Panneaux.|サンプルでは左側の「機能パネル」が最初に開きます。「トピック」でデータを確認し、「レイアウト」で表示を切り替えます。一覧を閉じた場合は「ウィンドウ → 機能パネル」で開き直します。"),
    tr("搜索并添加「仪表盘」。在面板配置中搜索 fusion，选择 `/fusion/state` 和 `speed_mps`。第 3 秒应显示 4.8 m/s。若无值，用原始消息核对字段。|Find and add Gauge. In panel settings search for fusion and select `/fusion/state` and `speed_mps`. Expect 4.8 m/s at 3 s. Check Raw if blank.|Messgerät suchen und hinzufügen. In den Einstellungen nach fusion suchen und `/fusion/state` und `speed_mps` wählen. Bei 3 s sind es 4,8 m/s. Bei Lücken die Rohdaten prüfen.|Recherchez et ajoutez Jauge. Dans les réglages, cherchez fusion et sélectionnez `/fusion/state` et `speed_mps`. Vérifiez les 4,8 m/s à 3 s. Au besoin, consultez le message brut.|「ゲージ」を検索して追加します。設定で fusion を検索し、`/fusion/state` と `speed_mps` を選びます。3 秒で 4.8 m/s になるか確認し、空欄なら生メッセージを開きます。"),
    chain("gauge raw"),
    "## " + t.instruments + " {#instruments}",
    tr("打开示例，按表中的时间暂停。小屏幕上可切换 3D 旁边或下方的标签查看仪表。|Open an example and pause at the time shown. On a small screen, select an instrument tab beside or below the 3D view.|Beispiel öffnen und zum angegebenen Zeitpunkt anhalten. Auf kleinen Bildschirmen den Instrumententab neben oder unter der 3D-Ansicht wählen.|Ouvrez un exemple et faites une pause au moment indiqué. Sur petit écran, choisissez l’onglet de l’instrument à côté ou en dessous de la vue 3D.|サンプルを開いて指定時刻で一時停止します。小さい画面では 3D ビューの横または下のタブで計器を切り替えます。"),
    [
      "| " + tr("示例|Example|Beispiel|Exemple|サンプル") + " | " + t.panel + " | " + t.goal + " |",
      "| --- | --- | --- |",
      ...[
        ["driveParking","demoCockpit",tr("暂停时仍在 R 挡，方向盘向右约 434.5°。|The car pauses in R with the wheel about 434.5° to the right.|Beim Halt bleibt R eingelegt. Das Lenkrad steht rund 434,5° nach rechts.|À l’arrêt, le rapport reste sur R et le volant est tourné d’environ 434,5° à droite.|一時停止中もギアは R で、ステアリングは右に約 434.5° 回っています。")],
        ["joints","joints",tr("选中关节，核对示意图中高亮的转轴和 3D 动作。|Select a joint and match its highlighted pivot to the 3D motion.|Gelenk wählen und markierte Achse mit der 3D-Bewegung vergleichen.|Sélectionnez une articulation et comparez son axe en surbrillance au mouvement 3D.|関節を選び、図で強調された回転軸と 3D の動きを照合します。")],
        ["navigation","demoChassis",tr("观察差速底盘的速度矢量。转弯时用弧形箭头核对方向。|Follow the velocity vector on the differential base. Check the curved arrow during a turn.|Geschwindigkeitsvektor des Differenzialantriebs verfolgen. In der Kurve den gebogenen Pfeil prüfen.|Suivez le vecteur vitesse de la base différentielle et la flèche courbe en virage.|差動駆動の速度ベクトルを見て、旋回時に円弧の矢印で向きを確認します。")],
        ["proR1","proR1",tr("比较右后足的计划接触和实际受力。|Compare planned contact with the load on the right hind foot.|Geplanten Kontakt mit der Last am rechten Hinterfuß vergleichen.|Comparez le contact prévu à la charge du pied arrière droit.|右後脚の接地予定と実際の荷重を比較します。")],
        ["proA1","proC3",tr("对照右摇杆横向偏移和人工地平仪的倾斜方向。|Compare the right stick’s lateral movement with the bank on the flight display.|Seitlichen Ausschlag des rechten Knüppels mit der Querneigung vergleichen.|Comparez le déplacement latéral du manche droit à l’inclinaison sur l’horizon artificiel.|右スティックの横方向の動きと人工水平儀の傾きを比較します。")],
        ["proM2","proM2",tr("左舷转速比右舷高 467 rpm，23 秒时转速相同。|Port runs 467 rpm faster than starboard. Both match at 23 s.|Backbord dreht 467 U/min schneller als Steuerbord. Bei 23 s sind beide gleich schnell.|Le régime bâbord dépasse celui de tribord de 467 tr/min. Ils sont égaux à 23 s.|左舷の回転数が右舷より 467 rpm 高く、23 秒には同じになります。")],
        ["proM3","proM2",tr("外圈三角标记是目标舵角，约 10.8°。实测舵角约 12.0°。|The outer triangle marks the target rudder angle of about 10.8°. The measured angle is about 12.0°.|Das äußere Dreieck zeigt den Sollwinkel von etwa 10,8°. Gemessen werden etwa 12,0°.|Le triangle extérieur marque la consigne de barre d’environ 10,8°. La mesure avoisine 12,0°.|外周の三角は目標舵角の約 10.8°、実測舵角は約 12.0° です。")],
      ].map(([exercise,instrument,check]) => {
        const { sample, time } = lessons.get(exercise);
        const project = link("projects#case-" + sample, samples[sample].title[lang]);
        return "| " + project + " · " + time + " s | " + panelLink(instrument) + " | " + check + " |";
      }),
    ].join("\n"),
    chapter("duplicate"),
    tr("拖动标题到边缘分屏，到中心合并为标签。工作区只能和工作区堆叠。调整示例布局后在「我的布局」找到同名副本，保存并导出 JSON。用工作区标签右侧的按钮新建或复制。|Drag a title to an edge to split or to the centre to stack tabs. Workspaces stack only with workspaces. Edit an example layout, find its copy in My layouts, save and export JSON. Use the workspace tab controls to add or duplicate.|Titel an den Rand für Teilung oder in die Mitte für Tabs ziehen. Arbeitsbereiche nur miteinander stapeln. Geänderte Vorlage in eigenen Layouts sichern und als JSON exportieren. Über den Tab einen Arbeitsbereich hinzufügen oder kopieren.|Glissez le titre au bord pour diviser ou au centre pour empiler. Les espaces ne s’empilent qu’entre eux. Modifiez un exemple, enregistrez sa copie dans vos dispositions et exportez le JSON. Créez ou copiez un espace depuis son onglet.|タイトルを端にドラッグして分割、中央でタブ化します。ワークスペースは同士でのみ重ねられます。例の配置を編集し、自分のレイアウトにできたコピーを保存し JSON で出力します。タブ右側で追加や複製ができます。"),
    chapter("skin"),
    tr("用右上角齿轮选择语言和皮肤，旁边按钮切换明暗。切换后再检查文字和曲线是否易读。|Use the top-right settings for language and skin, then the adjacent light/dark toggle. Recheck labels and trace visibility.|Oben rechts Sprache und Design wählen. Daneben Hell/Dunkel wechseln und Kurven prüfen.|Choisissez langue et thème dans les réglages en haut à droite. Basculez en mode sombre ou clair puis vérifiez la lisibilité.|右上の設定で言語とスキンを選び、隣でライトとダークを切り替えます。文字と曲線を確認します。"),
    screenshot("studio-dark-en", "Studio"),
    [link("projects"), link("toolchain"), link("learn")].join(" · "));
  const projects = page("projects",t.projects,link("learn"),t.projectsIntro,...workshops({
    samples,panelLink,open,lessons,t,tr,i,lang,screenshot,
  }));

  const toolchain = page("toolchain", t.toolchain, link("learn"),
    ...labs(tr,code,open),
    ...reviewWorkflow(tr, code),
    chapter("record"),
    tr("在 Linux 解压设备 Agent，在程序所在目录运行。所有命令都为输出选择全新目录，保留原录制。|Extract the Linux agent and work in its directory. Choose a new output path for every command. Keep original recordings intact.|Linux-Agent entpacken und dort arbeiten. Jeweils ein neues Ziel wählen und Originale behalten.|Décompressez l’agent Linux puis travaillez dans son dossier. Utilisez de nouvelles destinations et conservez vos originaux.|Linux エージェントを展開しその場所で実行します。出力は常に新しい場所にし、元の記録を残します。"),
    code("./traxis-agent record --source synthetic --seconds 5 -o ./sample"),
    tr("用「打开 → 本地目录」选 sample，查看时间范围和话题数量。确认合成数据可读再连接设备。|Open sample as a local directory. Verify time span and topic count before connecting a device.|Ordner sample öffnen und Zeitraum und Themenzahl vor dem Anschluss prüfen.|Ouvrez le dossier sample et vérifiez durée et nombre de sujets avant de connecter un appareil.|sample フォルダーを開いて記録時間とトピック数を確かめてから機器を接続します。"),
    chapter("ros"),
    tr("以下使用 ROS 2 Humble，请按实际发行版和话题名替换。按 Ctrl+C 正常结束，再检查分段目录。|Adapt the Humble setup and topic names to your ROS 2 environment. Stop with Ctrl+C and inspect the segments.|Humble und Themen an die ROS-2-Umgebung anpassen. Mit Ctrl+C beenden und Segmente prüfen.|Adaptez Humble et les sujets à votre ROS 2. Arrêtez avec Ctrl+C et contrôlez les segments.|Humble とトピック名を環境に合わせます。Ctrl+C で終了して分割結果を確認します。"),
    code("source /opt/ros/humble/setup.bash\n./traxis-agent record --source ros2 --topics /tf,/tf_static,/odom --split-duration 10m --split-size 4GB -o ./captures"),
    tr("远程控制需先为 Agent 的 manage 模式配置令牌、允许的 Origin 和端口。在工作台打开「设备录制」连接管理地址，选择话题，试录并停止。连接失败先核对来源权限和令牌。|For remote control configure the token, allowed origin and port in agent manage mode. Open Device recording, connect to the management address, select topics and start and stop a test. Check origin and token on connection errors.|Für Fernsteuerung Token, Origin und Port im Modus manage einrichten. Geräteaufnahme öffnen, Adresse verbinden, Themen wählen, starten und stoppen. Bei Fehlern Origin und Token prüfen.|En mode manage, configurez jeton, origine et port. Dans l’enregistrement d’appareil, connectez l’adresse, sélectionnez les sujets et lancez puis arrêtez un test. En cas d’erreur, vérifiez origine et jeton.|遠隔操作は manage モードでトークン、許可する Origin、ポートを設定します。機器収録から管理アドレスに接続してトピックを選び、試験収録します。失敗時は Origin とトークンを確認します。"),
    chapter("serve"),
    tr("安装 xvdata 命令和 FFmpeg。保留压缩图像时可去掉 --video --codec avc。|Install the xvdata CLI and FFmpeg. Omit --video --codec avc to keep compressed images.|xvdata und FFmpeg installieren. Für komprimierte Bilder --video --codec avc weglassen.|Installez xvdata et FFmpeg. Omettez --video --codec avc pour conserver les images compressées.|xvdata と FFmpeg を準備します。圧縮画像のまま残す場合は --video --codec avc を外します。"),
    code("xvdata convert recording.mcap -o out --video --codec avc\nxvdata validate out\nxvdata serve out --port 8080"),
    tr("在同一机器的工作台选择打开链接，填入下方地址。跳转到中段，核对视频、曲线与首尾时间。跨机器部署要验证 Range 与跨域响应。|Open the URL below in the viewer on the same machine. Seek to the middle and verify video, plots and both ends of the range. For remote hosting verify Range requests and CORS.|Adresse lokal öffnen und in der Mitte Video, Diagramme und Zeitbereich prüfen. Für externen Zugriff Range und CORS prüfen.|Ouvrez le lien sur cette machine. Vérifiez vidéo, courbes au milieu et bornes de temps. À distance, contrôlez Range et CORS.|同じ機器のワークベンチで下記のリンクを開きます。中間地点の動画、曲線、両端の時刻を確認します。遠隔配信では Range と CORS を確認します。"),
    code("http://127.0.0.1:8080"), open(),
    "## " + tr("桌面端升级|Desktop updates|Desktop-Updates|Mise à jour du bureau|デスクトップの更新"),
    tr("在桌面端点击顶栏最右侧的版本号，选择稳定版或 Beta，手动检查更新。查看更新说明，完成或停止当前录制和转换，再确认升级并重启。安装后再次打开版本页，核对新版本号。|In the desktop app click the version at the top right. Select stable or beta and check manually. Read the release notes and finish recording and conversion before confirming installation and restart. Reopen the version page to verify the update.|Oben rechts die Version öffnen, stabilen Kanal oder Beta wählen und prüfen. Hinweise lesen und Aufnahmen und Konvertierungen abschließen. Aktualisierung und Neustart bestätigen, danach die Versionsnummer prüfen.|Dans l’application de bureau, cliquez sur la version en haut à droite. Choisissez stable ou bêta, lancez la recherche et lisez les notes. Terminez toute capture et conversion avant d’installer et de redémarrer. Vérifiez le nouveau numéro.|デスクトップ右上のバージョンを開き、安定版かベータ版を選んで更新を確認します。更新内容を読み、収録と変換を終えてからインストールと再起動を許可します。再起動後のバージョンを確認します。"),
    tr("自动检查依赖已配置的签名更新源。验签失败会保留原版本。没有更新源的开发构建需手动下载安装包。|Automatic checks require a configured signed feed. A failed signature leaves the current version installed. Development builds without a feed require manual installation.|Automatische Prüfung erfordert eine konfigurierte signierte Quelle. Bei ungültiger Signatur bleibt die Version erhalten. Ohne Quelle manuell installieren.|La vérification automatique exige une source signée configurée. En cas de signature invalide, la version reste installée. Sans source, installez manuellement.|自動確認には署名付きの更新元が必要です。署名検証に失敗したら現在の版を維持します。更新元のない開発版は手動で導入します。"),
    "## " + t.notes, [ref("reference/cli/", "CLI"), ref("guide/deploy", "HTTP"), ref("guide/desktop", "Desktop"), panelLink("health")].join(" · "));

  const extend = page("extend", t.extend, link("learn"),
    chapter("scaffold"),
    tr("在源码根目录使用 Node.js 22.18 或更高版本生成 API 3 工作台示例。检查清单、入口模块和生成的类型声明。|Use Node.js 22.18 or newer at the source root to create an API 3 project. Inspect the manifest, entry point and generated types.|Im Quellstamm mit Node.js ab 22.18 ein API-3-Projekt erzeugen. Manifest, Einstieg und Typen prüfen.|Depuis la racine des sources avec Node.js 22.18 ou plus, créez un projet API 3. Inspectez manifeste, entrée et types.|ソースのルートで Node.js 22.18 以上を使い API 3 の例を生成します。マニフェスト、エントリー、型定義を確認します。"),
    code("node packages/create-xvdata-extension/index.mjs my-lab --template workbench\nnode my-lab/pack.mjs"),
    chapter("install"),
    tr("在「工具 → 扩展」选择从文件安装，打开 my-lab/dist 中的 .xvext。只安装可信来源的包。按 Ctrl+K 搜索新增面板，将它加入工作区。|In Tools → Extensions install the .xvext from my-lab/dist. Only load packages you trust. Use Ctrl+K to find and add the new panel.|Unter Werkzeuge → Erweiterungen die vertrauenswürdige .xvext aus my-lab/dist installieren. Mit Ctrl+K das neue Panel suchen und hinzufügen.|Dans Outils → Extensions, installez le fichier .xvext de my-lab/dist. N’installez que des paquets fiables. Ajoutez le panneau via Ctrl+K.|ツールの拡張機能から my-lab/dist の .xvext を選びます。信頼できるものだけを導入します。Ctrl+K でパネルを探して追加します。"),
    tr("通过窗口菜单打开插件窗口，对照原始消息检查转换和派生字段。若与已有插件冲突，为协议、文件后缀和标识符分配独立名称，再重新打包。|Open the extension window and verify conversions and derived fields in Raw. Resolve conflicts by giving protocols, suffixes and identifiers unique names, then repack.|Erweiterungsfenster öffnen und abgeleitete Felder in Rohdaten prüfen. Bei Konflikten Protokoll, Endung und Kennung eindeutig benennen und neu packen.|Ouvrez la fenêtre de l’extension et vérifiez les champs dérivés dans les données brutes. En cas de conflit, renommez protocole, suffixe et identifiant puis reconditionnez.|拡張のウィンドウを開き、生データで変換と派生項目を確認します。競合時はプロトコル名、拡張子、識別子を分けて再梱包します。"),
    link("panels/driveFunctions#mapping", "contributes.drivingProfiles · " + t.mapping),
    chapter("optin"),
    tr("插件运行在沙箱内。按需在扩展卡片授权一级菜单、顶栏按钮与快捷键。停用后检查入口消失，再卸载试验包。|Extensions run in a sandbox. Opt in to top-level menus, toolbar buttons and shortcuts in the extension card. Disable it, verify the entries disappear and remove the test package.|Erweiterungen laufen isoliert. Hauptmenü, Leiste und Tastenkürzel bei Bedarf erlauben. Deaktivieren, Einträge prüfen und Testpaket entfernen.|Les extensions sont isolées. Autorisez si besoin menus, boutons et raccourcis. Désactivez, vérifiez leur disparition puis retirez le paquet de test.|サンドボックスで動作します。必要なメニュー、ボタン、ショートカットを許可します。無効にして項目が消えることを確認し、テスト用パッケージを削除します。"),
    "## " + tr("在网页中嵌入查看器|Embed the viewer|Viewer einbetten|Intégrer le lecteur|ビューアの埋め込み"),
    tr("在使用打包器的前端工程中安装本地 SDK，替换下方地址。base 指向允许嵌入的工作台，pkg 指向支持跨域读取的 XVP。|Install the local SDK in a bundled frontend. Replace base with an embeddable viewer and pkg with an XVP accessible from that origin.|Lokales SDK im Frontend installieren. base durch einen einbettbaren Viewer und pkg durch ein von dort erreichbares XVP ersetzen.|Installez le SDK local dans votre projet. Remplacez base par une visionneuse intégrable et pkg par un XVP accessible depuis cette origine.|フロントエンドにローカル SDK を導入します。base は埋め込み可能なビューア、pkg はそのオリジンから読める XVP に置き換えます。"),
    code("pnpm add /path/to/traxis/packages/viewer"),
    [
      "```js",
      "import '@xvdata/viewer'",
      "const viewer = document.createElement('xvdata-viewer')",
      "viewer.base = 'https://viewer.example/'",
      "viewer.setAttribute('pkg', 'https://data.example/drive')",
      "viewer.setAttribute('t', '3')",
      "viewer.addEventListener('ready', async () => {",
      "  console.log(await viewer.getState())",
      "}, { once: true })",
      "document.body.append(viewer)",
      "```",
    ].join("\n"),
    tr("在浏览器控制台核对状态。URL 的 t 单位为秒，SDK 的 seek 参数单位为纳秒。嵌入失败时先检查查看器的 iframe 策略和数据访问权限。|Check state in the console. URL t is in seconds and SDK seek takes nanoseconds. Check iframe policy and data permissions if embedding fails.|Status in der Konsole prüfen. URL-Parameter t nutzt Sekunden, seek Nanosekunden. Bei Fehlern iframe-Regeln und Zugriff prüfen.|Vérifiez l’état dans la console. Le paramètre t est en secondes, seek utilise des nanosecondes. Vérifiez la politique iframe et les droits en cas d’échec.|コンソールで状態を確認します。URL の t は秒、SDK の seek はナノ秒です。埋め込めない時は iframe の制限とデータの権限を確認します。"),
    "## " + t.notes, [ref("reference/extensions","API 3"), ref("guide/embed", "SDK"), panelLink("raw")].join(" · "));
  return [basics, projects, toolchain, extend];
}
