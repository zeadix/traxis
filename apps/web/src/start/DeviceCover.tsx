import {PreviewSheet,ink,paper as pale,accent,signal} from "../ui/PreviewSheet";
import type {ProId} from "../pro/catalog";

const corners=[[100,53],[184,43],[120,101],[204,91]];
function Hinge({x,y}:{x:number;y:number}){
  return <g><circle cx={x} cy={y} r="6" fill={pale} stroke={ink} strokeWidth={2}/>
    <circle cx={x} cy={y} r="2.8" fill={accent}/></g>;
}
function Arm({flip=false}:{flip?:boolean}){
  return <g transform={flip?"translate(306) scale(-1 1)":""}>
    <rect x="72" y="97" width="43" height="13" rx="4" fill={ink}/>
    {[ink,pale].map((c,i)=><path key={c} d="M94 97 68 56 106 30 133 54" fill="none" stroke={c} strokeWidth={i?10:15}/>)}
    <Hinge x={94} y={97}/><Hinge x={68} y={56}/><Hinge x={106} y={30}/>
    <path d="m128 50 10 10v14m0-14 12-2" fill="none" stroke={ink} strokeWidth={5}/>
  </g>;
}
function Payload(){
  return <>
    <path d="M99 54V32L116 18H161L144 32V54ZM99 32H144" fill={pale} fillOpacity=".5"
      stroke={signal} strokeWidth="1.6" strokeDasharray="4 4"/>
    <path d="M86 41H134l-7-6m7 6-7 6" stroke={signal} strokeWidth="2.8" fill="none"/>
    <path d="M150 56V31L169 16H215V40L196 56Z" fill={pale} stroke={ink} strokeWidth="2.4"/>
    <path d="M150 31H196L215 16V40L196 56V31" fill={accent} stroke={ink} strokeWidth="2"/>
    <path d="M168 55V31L187 16H194L175 32V55Z" fill={ink}/>
    <path d="M234 58V86l-5-7m5 7 5-7" stroke={signal} strokeWidth="2.5" fill="none"/>
    <ellipse cx="206" cy="98" rx="20" ry="6" fill={signal} fillOpacity=".15" stroke={signal} strokeWidth="2"/>
  </>;
}
function Biped(){
  return <>
    <g fill="none" stroke={signal}>
      <ellipse cx="140" cy="127" rx="27" ry="5" fill={signal} fillOpacity=".12"/>
      <path d="M69 124H106M78 116H100M163 122Q190 100 221 122" strokeWidth="1.7" strokeDasharray="5 5"/>
      <path d="m214 122 8 1-2-7" strokeWidth="2"/>
    </g>
    {/* The far arm trails the torso as the far knee swings forward. */}
    <path d="M150 42 120 54 114 71M149 73 176 85 180 110" stroke={ink} strokeWidth="10" fill="none"/>
    <path d="M116 68 113 77 108 76" stroke={ink} strokeWidth="5" fill="none"/>
    <circle cx="120" cy="54" r="3" fill={accent}/>
    <path d="M175 106 184 105 198 101 202 106 178 113Z" fill={ink}/>
    <circle cx="176" cy="85" r="4" fill={accent}/>
    <path d="M143 31 160 34 164 46 151 65 151 77H131L134 63 131 43Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M131 65 151 64V75H131ZM146 26H155V34H146Z" fill={ink}/>
    <path d="M143 18Q143 11 151 11H160L165 16 162 29H149L143 25Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M151 17H164L163 23H153Z" fill={accent}/>
    <path d="M140 48 152 48 146 58 139 57Z" fill={signal}/>
    <path d="M138 80V127" stroke={signal} strokeWidth="1.7" strokeDasharray="3 4"/>
    {[ink,pale].map((c,i)=><path key={c} d="M138 72 151 97 133 120M139 42 159 59 177 50"
      fill="none" stroke={c} strokeWidth={i?7:12}/>)}
    <path d="M129 117H139L151 121 153 127H127Z M174 46 181 43 185 51 177 55Z" fill={ink}/>
    <Hinge x={139} y={42}/><Hinge x={159} y={59}/><Hinge x={138} y={72}/><Hinge x={151} y={97}/>
    <path d="M128 127H153" stroke={signal} strokeWidth="3"/>
  </>;
}
function GustFlight(){
  return <>
    <g stroke={signal} fill="none" strokeWidth="2.2">
      <path d="M20 49H64a8 8 0 1 0-8-8M40 58H83l-6-5m6 5-6 5M28 68H55a7 7 0 1 1-7 7"/>
      <path d="M48 120 256 98" strokeDasharray="5 5" opacity=".65"/>
      <path d="M48 120C119 112 157 149 214 110Q225 102 256 98" stroke={accent}/>
      {[[48,120],[153,127],[256,98]].map(([x,y])=><circle key={x} cx={x} cy={y} r="3" fill={pale} stroke={accent}/>)}
    </g>
    <g transform="rotate(-12 169 65)">
      <path d="M145 76 137 94H127M192 76 200 94H210" fill="none" stroke={ink} strokeWidth="4"/>
      <path d="M128 48 168 70 210 48M106 75 168 70 233 75" stroke={ink} strokeWidth="7" fill="none"/>
      {[[128,40,23],[210,40,23],[106,67,28],[233,67,28]].map(([x,y,r])=>
        <g key={x} transform={"translate("+x+" "+y+")"}>
          <rect x="-5" y="-1" width="10" height="12" rx="3" fill={ink}/>
          <ellipse rx={r} ry="6" stroke={signal} fill={signal} fillOpacity=".18"/>
          <path d={"M"+(3-r)+" 2 "+(r-3)+" -2"} stroke={ink} strokeWidth="3"/>
          <circle r="3" fill={accent}/>
        </g>)}
      <path d="M142 68 150 58H187L196 68 186 79H151Z" stroke={ink} fill={pale} strokeWidth="2.5"/>
      <path d="M154 63H183L179 69H158Z" fill={accent}/>
      <rect x="160" y="75" width="17" height="13" rx="4" fill={ink}/>
      <circle cx="169" cy="82" r="4" fill={signal}/>
    </g>
  </>;
}
function Shoal(){
  return <>
    <path d="M18 71H282V113Q253 116 210 99T143 103Q101 128 18 126Z" fill={accent} opacity=".065"/>
    <path d="M18 126Q101 128 143 103T210 99Q253 116 282 113" stroke={ink} strokeWidth="2.5" fill="none"/>
    <path d="M129 121Q169 94 207 108T270 121" stroke={ink} strokeOpacity=".25" strokeWidth="2" fill="none"/>
    <g stroke={signal} fill="none" strokeWidth="1.5">
      <path d="M148 66 99 119Q121 116 143 103T181 93Z" fill={signal} fillOpacity=".16" stroke="none"/>
      <path d="M99 119 148 66 181 93M123 113 148 66 164 94M148 66V100" strokeOpacity=".7"/>
      <path d="M135 80Q148 88 161 77M126 90Q148 102 171 85"/>
      <path d="M99 119Q121 116 143 103T181 93" strokeWidth="3"/>
    </g>
    <path d="M18 71H275M34 65H111M59 59H89M222 77H249M46 80H71" fill="none" stroke={accent} strokeWidth="1.6"/>
    <path d="M106 49H216L198 63H115Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M184 54H204L201 57H187Z" fill={accent}/>
    <path d="M116 58 129 39H167L185 58ZM149 39V19M135 28H162" stroke={ink} strokeWidth="3" fill={pale}/>
    <path d="M133 44H145V53H126ZM150 44H164L172 53H150Z" fill={accent}/>
    <circle cx="149" cy="19" r="4" fill={signal}/>
    <path d="M139 14Q136 19 139 24M159 14Q162 19 159 24" stroke={signal} strokeWidth="2" fill="none"/>
    <path d="M88 57H197L182 72H97Z" fill={ink}/>
    <path d="M103 62H169L164 66H106Z" fill={pale}/>
    <path d="M119 62H145L140 66H116Z" fill={accent}/>
    <path d="M140 72H156" stroke={signal} strokeWidth="4"/>
  </>;
}
function Vehicle({id}:{id:ProId}){
  if(id==="biped")return <Biped/>;
  if(id==="gust-flight")return <GustFlight/>;
  if(id==="shoal")return <Shoal/>;
  if(id==="bimanual"||id==="mobile-pick")return <>
    <rect x="140" y="61" width="26" height="20" rx="4" fill={signal}/>
    <Arm/>{id==="bimanual"?<Arm flip/>:<>
      <rect x="50" y="105" width="92" height="16" rx="7" fill={accent}/>
      <Hinge x={75} y={121}/><Hinge x={118} y={121}/>
      <path d="M170 82V108H245V70H196" fill="none" stroke={signal} strokeWidth={2} strokeDasharray="6 4"/>
    </>}
  </>;
  if(id==="usv"||id==="harbor-ais")return <>
    {[30,48,66].map(r=><circle key={r} cx={150} cy={74} r={r} stroke={signal} strokeOpacity=".45" fill="none"/>)}
    <path d="M150 74 210 25 281 64" stroke={signal} strokeWidth="2" fill="none" strokeDasharray="5 4"/>
    <g transform="rotate(38 150 74)">
      {[135,165].map(x=><g key={x}>
        <path transform={"translate("+x+" 28)"} d="M0 0 8 20V79L0 84 -8 79V20Z" fill={pale} stroke={ink} strokeWidth={2}/>
        <path d={"M"+x+" 113v32"} stroke={signal} strokeWidth="3" strokeDasharray="8 4"/>
      </g>)}
      <rect x="130" y="54" width="40" height="40" rx="4" fill={ink}/><rect x="137" y="58" width="26" height="11" rx="3" fill={accent}/>
    </g>
    {id==="harbor-ais"&&<path d="M77 45 60 24 81 22Z M226 100 246 120 250 102Z" fill={accent}/>}
  </>;
  if(id==="fixed-wing")return <g transform="rotate(-16 150 78)">
    <path d="M156 76 40 87M148 72 62 44M155 80 75 119" stroke={signal} strokeDasharray="4 5"/>
    <path d="M229 72Q234 77 220 81L164 85 122 132H108L130 85 89 81 72 99H64L73 76 64 52H72L89 70 130 66 108 19H122L164 66Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M211 75 187 70Q179 75 187 81Z M156 65 124 28 137 65Z M156 85 124 123 137 85Z" fill={accent}/>
  </g>;
  if(id==="quad-flight")return <>
    <path d="M100 53 204 91 M184 43 120 101" stroke={ink} strokeWidth={11}/>
    <rect x="133" y="56" width="42" height="30" rx="10" fill={accent} transform="rotate(-9 150 72)"/>
    {corners.map(([x,y])=><g key={x}>
      <ellipse cx={x} cy={y} rx="33" ry="17" fill={signal} fillOpacity=".13" stroke={signal}/>
      <path d={"M"+(x-27)+" "+(y+5)+"l54 -10"} stroke={ink} strokeWidth="4"/><Hinge x={x} y={y}/>
    </g>)}
  </>;
  const track=id==="tracked", wheel=id==="wheel-leg";
  const legs=id==="hexapod"?[97,148,199]:[104,190];
  const side=(front:boolean)=><g transform={front?"translate(0 26)":"translate(20 0)"}>
    {track&&<rect x="72" y="70" width="142" height="29" rx="14" fill={pale} stroke={ink} strokeWidth={6}/>}
    {legs.map(x=><g key={x}>
      <path d={"M"+x+" 50l-21 22 17 26"} stroke={ink} strokeWidth="9" fill="none"/>
      <Hinge x={x-21} y={72}/>
      <circle cx={x-4} cy={track?84:98} r={wheel||track?11:5} fill={signal} stroke={ink} strokeWidth={wheel||track?4:0}/>
    </g>)}
  </g>;
  return <>{side(false)}
    <path d="M84 62 114 37H227L199 62Z" fill={pale} stroke={ink} strokeWidth={2}/>
    <path d="M84 62H199L227 37V50L199 79H84Z" fill={ink}/>
    {id==="quad-load"?<Payload/>:
      <path d="M120 55 138 40 M130 55 148 40 M140 55 158 40 M178 54H198L214 41" stroke={accent} strokeWidth={3} fill="none"/>}
    {side(true)}
  </>;
}
export default function DeviceCover({id}:{id:ProId}){
  return <PreviewSheet sample>
    {id!=="shoal"&&<ellipse cx={150} cy={108} rx={96} ry={16} fill={ink} opacity=".055"/>}
    <Vehicle id={id}/>
  </PreviewSheet>;
}
