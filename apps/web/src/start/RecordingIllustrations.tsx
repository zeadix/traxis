import {ink, paper, accent, signal} from "../ui/PreviewSheet";

function VideoTestPatterns() {
  const bars=[signal,"var(--xv-series-6)","var(--xv-series-2)","var(--xv-series-5)",
    "var(--xv-series-4)","var(--xv-series-1)","var(--xv-series-8)"];
  return <>
    {[[50,12],[154,12],[50,72],[154,72]].map(([x,y],n)=>
      <g key={n} transform={`translate(${x} ${y})`}>
        <rect width="96" height="52" rx="4" stroke={ink} strokeWidth="2.5" fill={paper}/>
        {bars.map((color,i)=>
          <rect key={color} x={6+12*i} y="6" width="12" height="31" fill={color}/>)}
        <path d="M6 37H90M6 43H90" stroke={ink} strokeWidth="2"/>
        <path d={`M${14+n*19} 39v8`} stroke={accent} strokeWidth="4"/>
      </g>)}
    <circle cx="150" cy="68" r="22" fill={ink} stroke={paper} strokeWidth="4"/>
    <path d="M144 57 161 68 144 79Z" fill={paper}/>
    <path d="M26 43V21H36M26 93V115H36M274 43V21H264M274 93V115H264"
      stroke={signal} strokeWidth="3" fill="none"/>
  </>;
}

function Drive() {
  return <>
    <path d="M25 122 126 28H174L275 122" fill={ink} fillOpacity=".045" stroke={ink} strokeWidth="2"/>
    <path d="M76 122 137 28M224 122 163 28" stroke={ink} strokeWidth="2" strokeDasharray="9 7"/>
    <path d="M150 98 138 54H162Z" fill={signal} opacity=".2"/>
    <path d="M125 73Q150 53 175 73M134 78Q150 65 166 78M150 76V40" stroke={signal} strokeWidth="2" fill="none"/>
    {[[73,68,1],[169,45,.72],[125,33,.55],[127,86,1.25]].map(([x,y,s],i)=>
      <g key={x} transform={`translate(${x} ${y}) scale(${s})`} stroke={ink} strokeWidth="2">
        <path d="M0 17 6 4 13 1H27L34 4 40 17V26H0Z" fill={paper}/>
        <path d="M6 14 11 5H29L34 14Z" strokeWidth="0" fill={accent}/>
        <path d="M1 19H9M31 19H39M4 27V29M36 27V29" strokeWidth="4"/>
        {i<3&&<rect x="-5" y="-5" width="50" height="39" fill="none" stroke={signal}/>}
      </g>)}
    <path d="M16 39H90M210 39H284M30 53H65M235 53H270" opacity=".28" stroke={ink} strokeWidth="2"/>
  </>;
}

function Arm({grasp}: {grasp:boolean}) {
  return <>
    <path d="M36 117H264" stroke={ink} opacity=".35" strokeWidth="2"/>
    <path d="M61 114H114L107 99H70Z" fill={accent} stroke={ink} strokeWidth="3"/>
    {[ink,paper].map((color,i)=><path key={color} d="M87 98 107 49 153 27 195 56V67" stroke={color}
      strokeWidth={i?13:20} fill="none"/>)}
    <path d="M122 48 144 37M104 70 98 84" stroke={accent} strokeWidth="5"/>
    {[[87,98],[107,49],[153,27],[195,56]].map(([x,y])=><g key={x}>
      <circle cx={x} cy={y} r="11" fill={paper} stroke={ink} strokeWidth="3"/>
      <circle cx={x} cy={y} r="6" fill={accent}/>
    </g>)}
    {grasp?<g>
      <rect x="185" y="85" width="20" height="20" rx="2" fill={signal}/>
      <path d="M180 94V74H210V94" stroke={ink} fill="none" strokeWidth="5"/>
      <path d="M153 116V105H167M223 105H237V116M224 94V76L218 82M224 76L230 82" stroke={signal} fill="none" strokeWidth="2"/>
    </g>:<g>
      <path d="M184 75H206L195 87Z" fill={ink}/>
      <path d="M137 103Q197 122 229 79T182 16" stroke={signal} strokeWidth="2.5" strokeDasharray="4 5" fill="none"/>
      <path d="M195 86V109M174 96H217" stroke={signal} strokeWidth="2"/>
      <circle cx="195" cy="96" r="5" fill={signal}/>
    </g>}
  </>;
}

function Rover() {
  return <>
    <path d="M63 25H158V48H227V76H260M49 62H104V109H164M41 90V115H83M187 89H214V112H252"
      fill="none" stroke={ink} strokeOpacity=".26" strokeWidth="6"/>
    <path d="M39 45H134V69H186V29H251" fill="none" stroke={accent} strokeWidth="3" strokeDasharray="5 5"/>
    <circle cx="251" cy="29" r="6" fill={paper} stroke={signal} strokeWidth="3"/>
    <path d="M137 72 206 45Q222 74 196 108Z" fill={signal} fillOpacity=".17"/>
    <path d="M197 49Q209 78 189 101M177 56Q187 77 174 92" stroke={signal} strokeWidth="2" fill="none"/>
    <g transform="rotate(-12 134 72)">
      <rect x="114" y="39" width="40" height="68" rx="6" fill={ink}/>
      <rect x="101" y="47" width="69" height="51" rx="10" fill={paper} stroke={ink} strokeWidth="3"/>
      <path d="M112 56V88H130V56Z" fill={accent}/>
      <circle cx="150" cy="72" r="12" fill={ink}/><circle cx="150" cy="72" r="6" fill={signal}/>
    </g>
  </>;
}

function Humanoid() {
  return <>
    <ellipse cx="150" cy="122" rx="68" ry="7" fill={ink} opacity=".09"/>
    <rect x="137" y="11" width="26" height="22" rx="7" fill={paper} stroke={ink} strokeWidth="3"/>
    <rect x="141" y="18" width="18" height="7" rx="3" fill={accent}/>
    <path d="M150 34V42M126 45H174L165 77H135Z" fill={paper} stroke={ink} strokeWidth="6"/>
    <path d="M135 51H165L158 60H142Z" fill={accent}/>
    {[-1,1].map(s=><g key={s} transform={`translate(150) scale(${s} 1)`}>
      <path d="M26 46 49 65 74 38M13 79 24 98 22 119H36" fill="none" stroke={ink} strokeWidth="10"/>
      {[[26,46],[49,65],[13,78],[24,98]].map(([x,y])=>
        <circle key={x} cx={x} cy={y} r="6" fill={accent} stroke={paper} strokeWidth="2"/>)}
      <circle cx="74" cy="38" r="7" fill={signal}/>
      <path d="M86 86Q120 45 79 17" stroke={signal} strokeWidth="2" fill="none" strokeDasharray="4 5"/>
    </g>)}
  </>;
}

export function RecordingIllustration({id}:{id:string}) {
  if(id==="drive")return <VideoTestPatterns/>;
  if(id==="vehicle")return <Drive/>;
  if(id==="arm"||id==="grasp")return <Arm grasp={id==="grasp"}/>;
  if(id==="amr")return <Rover/>;
  if(id==="humanoid")return <Humanoid/>;
  if(id==="images-ros2")return <>
    {[0,1,2].map(i=><g key={i} transform={`translate(${66+i*24} ${15+i*13})`}>
      <rect width="124" height="80" rx="5" fill={paper} stroke={ink} strokeWidth="2.5"/>
      <path d="M9 70 45 33 63 52 79 39 115 70Z" fill={accent}/>
      <circle cx="94" cy="20" r="10" fill={signal}/>
    </g>)}
  </>;
  if(id==="markers-ros2")return <g stroke={ink} strokeWidth="2.5" fill={paper}>
    <path d="M56 55 84 40 113 55V92L84 107 56 92Z M56 55 84 70 113 55M84 70V107"/>
    <circle cx="149" cy="61" r="28" fill={accent}/>
    <path d="M194 48V90C194 105 242 105 242 90V48Z" fill={signal} fillOpacity=".25"/>
    <ellipse cx="218" cy="48" rx="24" ry="10"/>
    <path d="M126 101H178L167 91M178 101 167 111" fill="none" stroke={signal}/>
  </g>;
  if(id==="simple-ros1")return <>
    <path d="M32 95 134 41 268 77 165 125Z" fill={ink} fillOpacity=".04" stroke={ink} strokeOpacity=".22"/>
    <g stroke={ink} strokeOpacity=".21" fill="none">
      <path d="M66 77 199 109M100 59 233 93M78 106 179 53M120 115 222 65"/>
    </g>
    <path d="M60 88 154 75" stroke={accent} strokeWidth="3" strokeDasharray="5 5"/>
    <g fill="none" strokeWidth="4" strokeLinejoin="round">
      <path d="M155 75V15M148 24 155 15 162 24" stroke={ink}/>
      <path d="M155 75 110 62M115 72 110 62 121 56" stroke={signal}/>
      <path d="M155 75 214 49M202 46 214 49 209 61" stroke={accent}/>
    </g>
    <circle cx="155" cy="75" r="6" fill={paper} stroke={ink} strokeWidth="3"/>
  </>;
  if(id==="simple-ros2")return <>
    <path d="M74 38H117Q128 38 128 50V87Q128 99 140 99H224M128 70H171"
      stroke={ink} strokeWidth="3" fill="none"/>
    {[[39,24],[171,56],[202,85]].map(([x,y],i)=><g key={x} transform={`translate(${x} ${y})`}>
      <rect width="57" height="28" rx="5" fill={paper} stroke={ink} strokeWidth="2.5"/>
      <path d="M9 10H47M9 18H33" stroke={i?signal:accent} strokeWidth="3"/>
    </g>)}
    <path d="M128 52V26H237M229 18 237 26 229 34" fill="none" stroke={accent} strokeWidth="3"/>
    <circle cx="128" cy="70" r="6" fill={signal}/>
  </>;
  return <>
    {id==="misc-ros2-bundle"&&<path d="M64 36 150 13 236 36V105L150 126 64 105Z" stroke={ink} strokeWidth="2.5" fill={paper}/>}
    <path d="M84 99V39H133V68H166V39H214M174 97H210V65" fill="none" stroke={ink} strokeWidth="5"/>
    <path d="M78 114H155V84H149V55L131 17Q177 8 185 37L149 55" fill="none" stroke={signal} strokeWidth="2.5" strokeDasharray="5 5"/>
    {[17,27,38].map(r=><circle key={r} cx="149" cy="55" r={r} fill="none" stroke={accent} strokeOpacity=".48"/>)}
    <path d="M136 59 153 44 159 66 148 58Z" fill={accent}/>
  </>;
}
