// A panel exercise has a matching topic, time and language-specific result.
// Other cases open the original layout, preserving every preconfigured pane.
const panels = {
  regression:"compare version", faults:"health diagnostics", "gps-recovery":"map", acoustics:"audio",
  fusion:"wall image plot", lidar:"scene3d", drive:"video log",
  aeb:"demoAssist demoTracking demoCockpit", regen:"demoPower demoBattery demoMotor",
  apa:"driveParking", havp:"driveMode", "highway-noa":"driveFunctions", "urban-noa":"driveTimeline", takeover:"driveEvents",
  can:"demoBus demoDbc demoDecoded demoGauges", force:"demoArm demoJointCurve demoWrench",
  arm:"joints jointplot endpose wrench", grasp:"episode gripper", amr:"navigation", humanoid:"robotstate",
  omni:"demoChassis demoVelocity demoPath", quadruped:"proR1 proR2 proR3",
  biped:"proR4", "wheel-leg":"proR5", bimanual:"proR6 proR7", "mobile-pick":"proR8",
  "quad-load":"proC2","quad-flight":"proA1 proC3 proA4 proA3", "gust-flight":"proC4","fixed-wing":"proA2",
  shoal:"proM4 proM5", "harbor-ais":"proM3", usv:"proM1 proM2",
};

// Time in seconds, then one action and one observable result per locale.
const projects = {
  tracking:[14,
    "点击前视图像中的行人框。打开选中项详情，展开目标生命周期，扫描整段录制。再选 /tracking/ros2 或 /tracking/protobuf 重扫。~地图与曲线跟随 crosswalk。301 条消息中有两段轨迹，12 秒缺席，13.5 秒重新出现。|Select the pedestrian box in the front image. In Selection details open Target lifecycle and scan the entire recording. Repeat with /tracking/ros2 or /tracking/protobuf.~The map and plot follow crosswalk. The 301 messages yield two intervals with loss at 12 s and reacquisition at 13.5 s.|Im Frontbild die Person markieren. In den Auswahldetails den Objektlebenszyklus öffnen und alles scannen. Mit /tracking/ros2 oder /tracking/protobuf wiederholen.~Karte und Kurve folgen crosswalk. 301 Nachrichten ergeben zwei Abschnitte mit Ausfall bei 12 s und Rückkehr bei 13,5 s.|Sélectionnez le piéton dans l’image avant. Dans les détails de sélection, ouvrez le cycle de vie et analysez tout l’enregistrement. Répétez avec /tracking/ros2 ou /tracking/protobuf.~La carte et la courbe suivent crosswalk. Les 301 messages donnent deux intervalles. Perte à 12 s et reprise à 13,5 s.|前方画像で歩行者の枠を選びます。選択の詳細から対象のライフサイクルを開き、全期間をスキャンします。/tracking/ros2 と /tracking/protobuf でも試します。~地図とグラフが crosswalk に連動します。301 件から 2 区間が見つかり、12 秒で消えて 13.5 秒に再出現します。"],
  streaming:[6,
    "打开标准版，确认九路出画，播放到末尾后循环，再跳回 6 秒。~九个视角各不相同。对照相机时间差、点云和曲线，记录跳转后的实际表现。|Open the standard profile. Wait for all nine images, loop at the end and seek back to 6 s.~Each camera has a distinct view. Compare inter-camera timing, the cloud and the plot after seeking.|Im Standardprofil alle neun Bilder abwarten, am Ende wiederholen und zu 6 s springen.~Neun unterschiedliche Perspektiven prüfen. Zeitversatz, Punktwolke und Diagramm nach dem Sprung vergleichen.|Ouvrez le profil standard. Attendez les neuf images, bouclez à la fin et revenez à 6 s.~Les neuf vues sont distinctes. Comparez les écarts temporels, le nuage de points et la courbe après le saut.|標準設定で 9 画面を待ち、末尾でループして 6 秒に戻ります。~9 台の視点が異なります。移動後の時刻差、点群、グラフを照合します。"],
  sequence:[16,
    "在 16 秒检查原始消息，再跳到 20 秒并回退。下载第二段单独打开。~制动峰值在第 2 段，20 秒进入第 3 段。单段保留原始时间戳。|Inspect the raw message at 16 s, jump to 20 s and go back. Download segment 2 and open it alone.~Peak braking is in segment 2 and 20 s is in segment 3. The single file keeps its timestamps.|Bei 16 s die Rohdaten lesen. Zu 20 s und zurück springen. Abschnitt 2 herunterladen und einzeln öffnen.~Maximale Bremsung in Abschnitt 2, bei 20 s Abschnitt 3. Die Zeitstempel bleiben erhalten.|Consultez le message brut à 16 s, passez à 20 s puis revenez. Ouvrez séparément le deuxième fichier téléchargé.~Le freinage maximal se trouve dans le segment 2 et 20 s dans le segment 3. Les horodatages restent intacts.|16 秒の生データを見て、20 秒に移動して戻ります。2 番目のファイルをダウンロードして単独で開きます。~制動のピークは区間 2、20 秒は区間 3 です。個別ファイルにも元の時刻が残ります。"],
  protocols:[15,
    "在 15 秒核对飞行仪表，然后下载 motion.log 和 motion.dbc，一起导入。~滚转约 31°。重新解码的 signals.speed_kph 应与原工程同一时刻的车速一致。|Read the flight display at 15 s. Download motion.log and motion.dbc and import them together.~Roll is about 31°. Compare the decoded signals.speed_kph with the original speed at that instant.|Fluganzeige bei 15 s ablesen. motion.log und motion.dbc herunterladen und zusammen importieren.~Rollwinkel etwa 31°. signals.speed_kph mit der ursprünglichen Geschwindigkeit zur selben Zeit vergleichen.|Relevez le roulis à 15 s. Téléchargez motion.log et motion.dbc puis importez-les ensemble.~Le roulis vaut environ 31°. Comparez signals.speed_kph à la vitesse initiale au même instant.|15 秒で飛行計器を読み、motion.log と motion.dbc を取得して一緒に読み込みます。~ロール角は約 31° です。復号した signals.speed_kph と元の同時刻の車速を比較します。"],
  steering:[6.38,
    "在 6.38 秒和 11.95 秒对照方向盘和前轮。~转向由右变左，15.92 秒回正。|Compare the wheel and front tyres at 6.38 and 11.95 s.~Steering changes from right to left, returning to centre at 15.92 s.|Lenkrad und Vorderräder bei 6,38 und 11,95 s vergleichen.~Von rechts nach links, bei 15,92 s wieder geradeaus.|Comparez volant et roues avant à 6,38 et 11,95 s.~La direction passe de droite à gauche et se recentre à 15,92 s.|6.38 秒と 11.95 秒でハンドルと前輪を比較します。~右から左へ切り替わり、15.92 秒で直進に戻ります。"],
  motorcycle:[11.95,
    "切换到倾角布局，比较两个弯道。~两次转向的侧倾方向相反，19.6 秒可见减速制动。|Open the lean-angle layout and compare both bends.~The bike leans in opposite directions. Check braking at 19.6 s.|Schräglagenansicht öffnen und die Kurven vergleichen.~Die Neigung wechselt die Seite. Bei 19,6 s Bremsung prüfen.|Affichez l’inclinaison et comparez les virages.~La moto penche de part et d’autre. Vérifiez le freinage à 19,6 s.|傾きのレイアウトで 2 つのカーブを比較します。~傾く方向が切り替わり、19.6 秒で制動します。"],
  tracked:[12.08,
    "比较转弯和停车时左右履带的速度。~转弯时两侧速度不同，停车后都趋近零。|Compare both tracks while turning and stopping.~Speeds differ during the turn and approach zero at rest.|Ketten beim Abbiegen und Anhalten vergleichen.~Beim Abbiegen unterschiedliche Geschwindigkeiten, im Stand beide nahe null.|Comparez les chenilles dans le virage et à l’arrêt.~Les vitesses diffèrent en virage et tendent vers zéro à l’arrêt.|旋回時と停止時の左右の履帯を比較します。~旋回中に速度差が生じ、停止後は両側ともゼロに近づきます。"],
  hexapod:[12.08,
    "查看各足接触状态，再跳到 14 秒。~单足断采时缺值，恢复后再次有读数。|Inspect contact for each foot and jump to 14 s.~One foot loses samples, then reports contact again.|Fußkontakte prüfen und zu 14 s springen.~Bei einem Fuß fehlen Werte, danach sind sie wieder vorhanden.|Vérifiez les contacts et passez à 14 s.~Un pied perd ses mesures puis les retrouve.|各足の接地を確認し、14 秒に移動します。~1 本の足で欠測が発生し、その後値が戻ります。"],
  "misc-ros2":[0,
    "在 3D 中依次开关 LaserScan 和 Path。~扫描和路径可以单独隐藏，占用栅格保留。|Toggle LaserScan and Path in 3D.~Scans and paths hide independently while the occupancy grid remains.|LaserScan und Path in 3D umschalten.~Scan und Pfad lassen sich einzeln ausblenden, das Raster bleibt.|Activez LaserScan et Path en 3D.~Masquez-les séparément en conservant la grille d’occupation.|3D で LaserScan と Path を切り替えます。~占有格子を残したままスキャンと経路を個別に非表示にできます。"],
  "misc-ros2-bundle":[0,
    "对照 ROS2 混合示例的话题列表和 TF。~单个 .xvp 文件应展示相同的扫描、路径和栅格。|Compare the topics and TF with the mixed ROS2 example.~One .xvp file shows the same scan, path and grid.|Topics und TF mit dem gemischten ROS2-Beispiel vergleichen.~Die .xvp-Datei zeigt denselben Scan, Pfad und Raster.|Comparez les sujets et TF avec l’exemple ROS2 mixte.~Le fichier .xvp affiche le même scan, trajet et grille.|ROS2 混合例のトピックと TF を比較します。~単一の .xvp にも同じスキャン、経路、格子が表示されます。"],
  "markers-ros2":[0,
    "在 3D 中选取不同形状的标记。~在原始消息里按 MarkerArray 的命名空间和 ID 区分它们。|Pick different marker shapes in 3D.~Distinguish them by namespace and ID in the raw MarkerArray.|Verschiedene Marker in 3D wählen.~Im MarkerArray über Namensraum und ID unterscheiden.|Sélectionnez plusieurs marqueurs en 3D.~Distinguez-les par espace de noms et identifiant dans MarkerArray.|3D で異なる形状を選択します。~生の MarkerArray の名前空間と ID で識別できます。"],
  "images-ros2":[0,
    "从彩色话题切换至深度话题，查看原始消息。~核对两张图像各自的宽度、高度和编码。|Switch from colour to depth and read the raw message.~Check width, height and encoding for each image.|Von Farbe zu Tiefe wechseln und Rohdaten öffnen.~Breite, Höhe und Kodierung beider Bilder prüfen.|Passez de la couleur à la profondeur et consultez le message brut.~Vérifiez la taille et le codage de chaque image.|カラーから深度に切り替え、生データを開きます。~各画像の幅、高さ、符号化形式を確認します。"],
  "simple-ros1":[.5,
    "用原始消息找到 PoseStamped 的 position 和 orientation。~对照 3D 中的位姿和朝向。|Find position and orientation in the raw PoseStamped.~Match the position and heading in 3D.|In PoseStamped Position und Orientierung suchen.~Mit der 3D-Darstellung vergleichen.|Repérez position et orientation dans PoseStamped.~Comparez-les avec la pose en 3D.|生の PoseStamped から位置と姿勢を探します。~3D の位置と向きに対応します。"],
  "simple-ros2":[.5,
    "将同一个数值字段绑定到原始消息和曲线图。~移动播放头，核对同一时间的值。|Use the same numeric field in Raw and Plot.~Move the playhead and match both values at one timestamp.|Ein Zahlenfeld in Rohdaten und Diagramm wählen.~Beide Werte zur selben Zeit vergleichen.|Choisissez le même champ numérique dans le message et la courbe.~Comparez les valeurs au même instant.|生メッセージとグラフで同じ数値を選びます。~再生位置を動かし、同時刻の値を照合します。"],
};

const analysis = {
  apa:"切到暂停与恢复布局，核对 17 秒的暂停原因和 19 秒的重新规划。|Open Pause and resume to check why parking paused at 17 s and replanned at 19 s.|In der zweiten Ansicht den Grund für die Pause bei 17 s und die Neuplanung bei 19 s prüfen.|Dans la seconde vue, vérifiez la cause de la pause à 17 s et le nouveau calcul à 19 s.|第 2 レイアウトで、17 秒の停止理由と 19 秒の再計画を確認します。",
  havp:"切到功能切换布局，比较 2 秒开始巡航和 12 秒开始泊入时的控制权。|In the second layout compare control at the start of cruising at 2 s and parking at 12 s.|In der zweiten Ansicht die Kontrolle bei Fahrtbeginn nach 2 s und beim Einparken ab 12 s vergleichen.|Dans la seconde vue, comparez les commandes au départ à 2 s et au début de la manœuvre à 12 s.|第 2 レイアウトで 2 秒の巡航開始と 12 秒の入庫開始の制御主体を比べます。",
  "highway-noa":"切到事件时序布局，查看 8 至 13 秒的变道区间。|In the second layout inspect the lane change from 8 to 13 s.|In der zweiten Ansicht den Spurwechsel von 8 bis 13 s prüfen.|Dans la seconde vue, examinez le changement de voie entre 8 et 13 s.|第 2 レイアウトで 8～13 秒の車線変更区間を確認します。",
  "urban-noa":"切到刹停分析布局，对照制动百分比与车速曲线。|In the second layout compare brake percentage with the speed trace.|In der zweiten Ansicht Bremsanteil und Geschwindigkeit vergleichen.|Dans la seconde vue, comparez le pourcentage de freinage à la courbe de vitesse.|第 2 レイアウトでブレーキ率と車速の推移を比較します。",
  takeover:"切换布局核对 19 秒之后的制动和车速变化。|Switch layouts and check brake input and speed after 19 s.|Ansicht wechseln und Bremsung sowie Tempo nach 19 s prüfen.|Changez de vue et vérifiez le freinage et la vitesse après 19 s.|レイアウトを切り替え、19 秒以降のブレーキと車速の変化を確認します。",
  aeb:"在 19.6 秒对照制动指令与实测响应，检查前车距离。|At 19.6 s compare requested and measured braking and check the gap to the lead car.|Bei 19,6 s Soll- und Istbremsung sowie Abstand vergleichen.|À 19,6 s comparez le freinage demandé et mesuré ainsi que la distance au véhicule précédent.|19.6 秒で制動指令と実測、先行車との距離を比較します。",
  regen:"在回收阶段对照电芯压差、温差和 recovered_wh。|During regeneration compare cell voltage spread, temperature spread and recovered_wh.|Bei Rückgewinnung Spannungs- und Temperaturspreizung mit recovered_wh vergleichen.|Comparez les écarts de tension et de température à recovered_wh pendant la récupération.|回生時のセル電圧差、温度差、recovered_wh を比較します。",
  can:"核对 /can/rx 原始帧与指令车速、实测车速和制动反馈。|Compare /can/rx frames with commanded speed, measured speed and brake feedback.|Frames von /can/rx mit Soll- und Isttempo und Bremsrückmeldung vergleichen.|Comparez /can/rx aux vitesses demandée et réelle et au freinage mesuré.|/can/rx のフレームを指令速度、実測速度、制動応答と比較します。",
  quadruped:"在 12.08 秒对照右后足受力与 missed_contacts。|Compare right hind load with missed_contacts at 12.08 s.|Bei 12,08 s rechte Hinterfußlast mit missed_contacts vergleichen.|À 12,08 s comparez la charge arrière droite à missed_contacts.|12.08 秒に右後脚の荷重と missed_contacts を比較します。",
  biped:"换脚时检查两足受力与重心横向修正。|Compare foot loads with lateral balance corrections during the switch.|Beim Wechsel Fußlast und seitliche Korrektur vergleichen.|Au changement d’appui, comparez charges et correction latérale.|支持脚の交代時に左右の荷重と横方向の補正を比較します。",
  "quad-flight":"比较实际与目标高度，核对 altitude_error_m。|Compare measured and target altitude with altitude_error_m.|Ist- und Sollhöhe mit altitude_error_m vergleichen.|Comparez altitude, consigne et altitude_error_m.|実高度と目標高度を altitude_error_m と照合します。",
  "harbor-ais":"在 25 秒对照收到与有效的目标数量。|At 25 s compare received and valid target counts.|Bei 25 s empfangene und gültige Ziele zählen.|À 25 s comparez le nombre de cibles reçues et valides.|25 秒で受信数と有効な目標数を比較します。",
  arm:"新版数据可在 12 秒检查肩关节指令、反馈和 error_rad。|With the updated recording, inspect shoulder command, feedback and error_rad at 12 s.|In der neuen Aufnahme bei 12 s Schulterbefehl, Rückmeldung und error_rad prüfen.|Avec le nouvel enregistrement, vérifiez la consigne de l’épaule, le retour et error_rad à 12 s.|新しい記録では 12 秒で肩の指令、実測値と error_rad を確認します。",
  amr:"新版数据可在 6 秒查看 deviation_m，8 秒检查恢复。|With the updated recording, read deviation_m at 6 s and check recovery at 8 s.|In der neuen Aufnahme bei 6 s deviation_m ablesen und bei 8 s die Rückkehr prüfen.|Avec le nouvel enregistrement, lisez deviation_m à 6 s et vérifiez le retour à 8 s.|新しい記録では 6 秒の deviation_m と 8 秒の復帰を確認します。",
  drive:"对照速度、转向角和数据健康扫描结果。|Compare speed and steering angle with the health scan.|Tempo und Lenkwinkel mit der Datenprüfung vergleichen.|Comparez la vitesse et l’angle de braquage au diagnostic des données.|速度と操舵角をデータ診断と照合します。",
  fusion:"在 14 秒比较 A、B 两个投影。B 的主点水平偏移 42 px。|Compare projections at 14 s. B shifts the principal point by 42 px horizontally.|Bei 14 s Projektionen vergleichen. In B ist der Hauptpunkt horizontal um 42 px versetzt.|À 14 s comparez les projections. Dans B, le point principal est décalé de 42 px horizontalement.|14 秒の投影を比較します。B の主点は横に 42 px ずれます。",
  lidar:"对照车顶、保险杠的单路点云和融合视图。|Compare the roof and bumper scans with the fused cloud.|Dach- und Stoßfängerscans mit der fusionierten Wolke vergleichen.|Comparez les relevés du toit et du pare-chocs au nuage fusionné.|屋根とバンパーの各点群を統合表示と比較します。",
};

// Shared by the launcher and the guide. Locale order matches lessons.mjs.
export function projectExercise(id,i,lessons) {
  const custom=projects[id];
  const lesson=lessons.get(panels[id]?.split(" ")[0]);
  const [action,result]=custom?custom[1].split("|")[i].split("~"):lesson.translations[i];
  const time=custom?custom[0]:lesson.time;
  return {time,action,result,analysis:analysis[id]?.split("|")[i]};
}

export function workshops({samples,panelLink,open,lessons,t,tr,i,lang,screenshot}) {
  const button=tr("专项分析|Analysis view|Detailanalyse|Analyse ciblée|詳細分析");
  const names=Object.keys(samples);
  const order=[...Object.keys(projects),...Object.keys(panels)];
  if (new Set(order).size!==order.length || names.length!==order.length || order.some(id=>!samples[id]))
    throw Error("Every sample must have exactly one project workshop");
  return names.flatMap(sample=>{
    const project=samples[sample];
    const sequence=panels[sample]?.split(" ");
    const exercise=projects[sample];
    const blocks=["## "+project.title[lang]+" {#case-"+sample+"}",project.description[lang]];
    if(exercise) {
      const [time,steps]=exercise;
      const pair=tr(steps).split("~");
      if(pair.length!==2||!pair.every(Boolean)||time<0||(project.duration==="snapshot"?time!==0:time>project.duration))
        throw Error("Invalid exercise for "+sample);
      blocks.push(open(null,{sample,layout:null,time}),pair[0],"**"+t.goal+"**  \n"+pair[1]);
    }else{
      if(sequence.some(id=>lessons.get(id)?.sample!==sample))throw Error("Exercise source mismatch "+sample);
      blocks.push(open(sequence[0]),sequence.map((id,n)=>{
        const {translations,time}=lessons.get(id);
        const [action,check]=translations[i];
        return (n+1)+". "+panelLink(id)+" · "+time+" s  \n   "+action+"  \n   **"+t.goal+"** "+check;
      }).join("\n"));
    }
    if(analysis[sample])blocks.push("**"+button+"** · "+tr(analysis[sample]));
    if(["tracking","regression","streaming","faults","sequence","gps-recovery","protocols","acoustics"].includes(sample))
      blocks.push(screenshot(sample));
    return blocks;
  });
}
