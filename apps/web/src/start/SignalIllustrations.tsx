import {ink,paper as pale,accent,signal} from "../ui/PreviewSheet";

function Braking() {
  return <>
    <ellipse cx="143" cy="111" rx="112" ry="6" fill={ink} opacity=".06"/>
    <path d="M35 109H265M32 88H46M40 77H55M28 67H77" stroke={ink} strokeWidth="2" opacity=".45"/>
    <path d="M55 55V34H81V43H97V20H117V43H136V36H154V59M160 60V46H177V26H193V49H201"
      fill="none" stroke={ink} strokeWidth="2" opacity=".18"/>
    <path d="M178 86 225 52V106Z" fill={signal} fillOpacity=".13"/>
    <path d="M190 78Q195 85 191 92M198 72Q207 83 201 97M206 66Q219 81 212 101"
      stroke={signal} strokeWidth="2.5" fill="none"/>
    <path d="M54 93V73L78 67 95 52Q102 48 120 52L147 69 172 74Q181 76 181 84V96H65Z"
      fill={pale} stroke={ink} strokeWidth="3"/>
    <path d="M85 68 99 55H108V68ZM112 55H119L139 68H112Z" fill={accent}/>
    <path d="M54 78H65L70 83H54ZM160 77 179 79V84H168ZM54 87 99 91H181V97H62Z" fill={ink}/>
    <path d="M99 74H104M117 74H122M111 71V89" fill="none" stroke={ink} strokeWidth="2"/>
    {[81,151].map(x=><g key={x}>
      <circle cx={x} cy="96" r="13" fill={ink}/>
      <circle cx={x} cy="96" r="7" fill={pale}/>
      <circle cx={x} cy="96" r="4" fill={accent}/>
    </g>)}
    <path d="M214 45V34H225M247 34H258V45M214 103V114H225M247 114H258V103"
      stroke={accent} strokeWidth="2.5" fill="none"/>
    <circle cx="235" cy="48" r="6" fill={ink}/>
    <path d="M224 105 235 81 249 103M222 76 235 59 239 68 249 72M235 59V81"
      stroke={ink} strokeWidth="6" fill="none"/>
  </>;
}

function Regeneration() {
  return <>
    <ellipse cx="150" cy="115" rx="108" ry="8" fill={ink} opacity=".06"/>
    <g fill="none" stroke={signal} strokeWidth="3">
      <path d="M78 37C95 12 171 13 192 38L181 36M192 38 191 27"/>
      <path d="M116 75H136M116 85H136" strokeDasharray="5 5"/>
    </g>
    <circle cx="79" cy="79" r="37" fill={ink}/>
    <circle cx="79" cy="79" r="28" fill={pale}/>
    <circle cx="79" cy="79" r="22" stroke={accent} strokeWidth="5" fill="none" strokeDasharray="19 4"/>
    <path d="M84 62 66 82H77L73 96 92 75H81Z" fill={ink}/>
    <path d="M134 61 154 46H254V97L234 112H134Z" fill={pale} stroke={ink} strokeWidth="3"/>
    <path d="M134 61H234L254 46V97L234 112V61" fill={ink} stroke={ink} strokeWidth="2.5"/>
    <path d="M156 51H172L166 56H150ZM223 51H239L233 56H217Z" fill={ink}/>
    {[0,1,2,3].map(i=><rect key={i} x={142+i*22} y="69" width="18" height="35" rx="2"
      fill={i===2?signal:accent} fillOpacity={i===3 ? .12 : 1}/>)}
    <path d="M208 71V102H226V71Z" fill="none" stroke={accent} strokeWidth="1.6" strokeDasharray="3 4"/>
  </>;
}

function ForceControl() {
  return <>
    <ellipse cx="150" cy="118" rx="100" ry="8" fill={ink} opacity=".06"/>
    <path d="M62 118H233M92 82 54 43" stroke={ink} strokeWidth="2" opacity=".4"/>
    <path d="M74 118V107L87 100H110L122 107V118Z" fill={ink}/>
    <path d="M84 109H112" stroke={accent} strokeWidth="4"/>
    <path d="M185 61H212V74H185ZM191 74H206V92H191Z" fill={ink}/>
    <path d="M198 90V105" stroke={ink} strokeWidth="7"/>
    <path d="M168 105H227V117H168Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M177 109H216" stroke={signal} strokeWidth="4"/>
    {[ink,pale].map((c,i)=><g key={c} stroke={c} fill="none">
      <path d="M98 94 81 36 158 42" strokeWidth={i?14:20}/>
      <path d="M158 42 181 57H198" strokeWidth={i?9:15}/>
    </g>)}
    <path d="M88 55 94 77M104 38 135 40M193 83H204" stroke={accent} strokeWidth="4"/>
    {[[98,94,12],[81,36,12],[158,42,10],[181,57,7],[198,57,7]].map(([x,y,r])=><g key={x}>
      <circle cx={x} cy={y} r={r} fill={pale} stroke={ink} strokeWidth="3"/>
      <circle cx={x} cy={y} r={r*.55} fill={accent}/>
    </g>)}
    <g stroke={signal} strokeWidth="2.5" fill="none">
      <path d="M174 33C190 18 216 27 220 48L211 42M220 48 224 38"/>
      <path d="M225 62V95L218 87M225 95 232 87"/>
      <path d="M58 60Q45 30 68 15" strokeDasharray="4 5" strokeWidth="2"/>
    </g>
  </>;
}

function Bus() {
  return <>
    <g fill="none" strokeWidth="2.5">
      <path d="M36 57H52V39H67V57H82V39H99V57H119M36 89H52V107H67V89H82V107H99V89H119" stroke={accent}/>
      <path d="M38 73H116M180 73H262" stroke={ink} strokeOpacity=".28" strokeDasharray="4 5"/>
      <path d="M184 57H204Q213 57 217 45T230 33Q239 33 241 45T258 57" stroke={signal}/>
    </g>
    {[0,1,2,3,4,5].map(i=><g key={i} stroke={ink} strokeWidth="4">
      <path d={`M106 ${48+i*10}h87M${124+i*10} 30v86`}/>
    </g>)}
    <rect x="113" y="37" width="73" height="72" rx="7" fill={pale} stroke={ink} strokeWidth="3"/>
    <rect x="120" y="44" width="59" height="58" rx="4" fill={ink}/>
    <circle cx="127" cy="51" r="2.5" fill={pale}/>
    {Array.from({length:8},(_,i)=><rect key={i} x={128+i%4*12} y={59+Math.floor(i/4)*17}
      width="8" height="13" rx="1.5" fill={i===2||i===3?signal:i===5||i===6?accent:pale}/>)}
    {[13,22,29,17,9].map((height,i)=><rect key={i} x={205+i*12} y={110-height}
      width="8" height={height} rx="1.5" fill={i===2?signal:accent}/>)}
  </>;
}

function Omni() {
  return <>
    <ellipse cx="150" cy="112" rx="98" ry="9" fill={ink} opacity=".06"/>
    <path d="M38 76H263M50 65 38 76 50 87M251 65 263 76 251 87M104 31Q149 10 193 27L188 19M193 27 183 31"
      stroke={signal} fill="none" strokeWidth="3"/>
    {[false,true].map(right=><g key={String(right)} transform={right?"translate(300 0) scale(-1 1)":undefined}>
      {[34,82].map((y,i)=><g key={y} transform={`translate(90 ${y})`}>
        <rect x="-13" y="0" width="26" height="37" rx="7" fill={ink}/>
        {[7,16,25].map(n=><path key={n} transform={i?"scale(-1 1)":undefined} d={`M-7 ${n}l14 5`}
          stroke={pale} strokeWidth="4"/>)}
      </g>)}
    </g>)}
    <path d="M99 47H201V106H99Z" fill={ink}/>
    <path d="M111 38H189L195 44V109L189 115H111L105 109V44Z" fill={pale} stroke={ink} strokeWidth="2.5"/>
    <path d="M119 48H130M170 48H181M119 105H130M170 105H181" stroke={ink} strokeWidth="4"/>
    <circle cx="150" cy="76" r="25" fill={accent} fillOpacity=".12" stroke={accent} strokeWidth="2"/>
    <path d="M150 56 165 90 150 83 135 90Z" fill={accent}/>
  </>;
}

function Steering() {
  return <>
    <path d="M162 16V124M260 16V124" stroke={ink} strokeWidth="2" opacity=".4"/>
    <path d="M211 16V124" stroke={ink} strokeWidth="2" strokeDasharray="8 10" opacity=".4"/>
    <path d="M186 122C186 64 236 76 236 20L230 28M236 20 242 28" fill="none" stroke={signal} strokeWidth="3"/>
    <g transform="rotate(37 207 74)">
      <rect x="193" y="46" width="28" height="56" rx="8" stroke={ink} strokeWidth="2.5" fill={pale}/>
      <path d="M196 60Q207 55 218 60L215 70H199ZM199 85H215L218 92Q207 96 196 92Z" fill={accent}/>
      <path d="M192 66H189M222 66H225M198 99H203M211 99H216" stroke={ink} strokeWidth="3"/>
    </g>
    <g transform="rotate(30 90 78)">
      <circle cx="90" cy="78" r="42" fill={pale} stroke={ink} strokeWidth="9"/>
      <path d="M48 72H132V82L105 88 95 118H85L75 88 48 82Z" fill={ink}/>
      <circle cx="90" cy="80" r="17" fill={ink}/>
      <circle cx="90" cy="80" r="9" fill={accent}/>
      <path d="M60 78H65M115 78H120M90 101V111" stroke={pale} strokeWidth="2.5"/>
      <path d="M86 36H94" stroke={accent} strokeWidth="9"/>
    </g>
    <path d="M47 44A55 55 0 0 1 135 45L123 42M135 45 134 33" stroke={signal} strokeWidth="3" fill="none"/>
  </>;
}

function Motorcycle() {
  return <>
    <ellipse cx="152" cy="113" rx="116" ry="6" fill={ink} opacity=".07"/>
    <path d="M29 61H73M17 72H51M34 48H54M151 113H249" stroke={ink} strokeWidth="2" opacity=".35"/>
    {[87,212].map(x=><g key={x}>
      <circle cx={x} cy="86" r="26" fill={pale} stroke={ink} strokeWidth="8"/>
      <circle cx={x} cy="86" r="16" fill="none" stroke={accent} strokeWidth="2"/>
      <circle cx={x} cy="86" r="6" fill={ink}/>
    </g>)}
    <g stroke={ink} strokeWidth="5" strokeLinejoin="round" strokeLinecap="round" fill="none">
      <path d="M87 86 119 55 169 64 150 86ZM127 86 109 57M212 86 183 30 163 28"/>
      <path d="M106 47 65 35 85 52 114 58 132 95 161 95 183 51 159 40 131 51Z" fill={accent}/>
      <path d="M132 51 149 35 169 36 185 51 166 61Z" fill={pale}/>
      <path d="M188 32 194 19 206 46 191 51Z" fill={signal}/>
      <circle cx="143" cy="74" r="11" fill={pale}/>
      <path d="M88 69 123 83" strokeWidth="9"/>
    </g>
    <path d="M59 36 73 39M192 68Q207 55 228 65" fill="none" stroke={signal} strokeWidth="4"/>
  </>;
}

function CityScan() {
  return <>
    <path d="M27 119 128 52H172L273 119Z" fill={ink} opacity=".055"/>
    {/* Point returns on facades, kerbs and pavement. Dashes keep the SVG small. */}
    {[-1,1].map(side=><g key={side} transform={side===1?undefined:"translate(300) scale(-1 1)"} fill="none">
      <path d="M16 94V35H33V16H59V83M71 76V38H87V30H105V61M113 57V39H126V51"
        stroke={ink} strokeWidth="2" opacity=".32"/>
      <g stroke={accent} strokeWidth="3" strokeDasharray=".1 5.3">
        <path d="M21 44H54M21 52H54M21 60H54M21 68H54M21 76H54M21 84H50M38 24H54M38 32H54"/>
        <path d="M60 17 67 24V77M60 28 67 35M60 41 67 46M60 55 67 58M60 68 67 69"
          opacity=".56"/>
        <path d="M76 44H102M76 51H102M76 58H101M76 65H90M92 37H102M117 45H124M117 51H124"
          strokeWidth="2.5" opacity=".75"/>
        <path d="M16 108 127 52M23 113 129 54" stroke={signal}/>
        <path d="M40 120 132 55M65 122 136 55M95 122 141 55" stroke={ink} opacity=".42" strokeWidth="2.25"/>
      </g>
      <path d="M85 120 99 104M108 94 116 85M122 78 127 72M132 66 136 61" stroke={ink} strokeWidth="2.5"/>
    </g>)}
    <g fill="none" stroke={accent} strokeDasharray=".1 5" strokeWidth="2.75">
      <ellipse cx="150" cy="99" rx="114" ry="27"/>
      <ellipse cx="150" cy="99" rx="90" ry="21" opacity=".68"/>
      <ellipse cx="150" cy="99" rx="65" ry="15" opacity=".38"/>
    </g>
    <ellipse cx="150" cy="112" rx="41" ry="5" fill={ink} opacity=".15"/>
    <path d="M119 99V110H128V99M181 99V110H172V99" fill={ink} stroke={ink} strokeWidth="3"/>
    <path d="M117 102V86L122 81 128 66Q150 61 172 66L178 81 183 86V102Z"
      stroke={ink} strokeWidth="3" fill={pale}/>
    <path d="M126 81 132 69H168L174 81Z" fill={accent}/>
    <path d="M116 80H121M179 80H184M118 98H182M144 93H156" stroke={ink} strokeWidth="4"/>
    <path d="M120 88H132M168 88H180" stroke={signal} strokeWidth="5"/>
    <path d="M143 63V57H157V63Z" fill={ink}/>
    <path d="M138 54Q150 47 162 54M131 48Q150 36 169 48M124 42Q150 24 176 42"
      fill="none" stroke={signal} strokeWidth="2.8"/>
  </>;
}

function SurroundView() {
  return <>
    <path d="M150 34 117 7H183ZM150 104 117 130H183ZM130 69 101 43V95ZM170 69 199 43V95Z"
      fill={accent} fillOpacity=".16" stroke={accent} strokeWidth="1.5"/>
    <g stroke={accent} strokeWidth="2.6" strokeDasharray=".1 5" fill="none">
      <ellipse cx="150" cy="69" rx="37" ry="50"/>
      <ellipse cx="150" cy="69" rx="43" ry="56" opacity=".52"/>
    </g>
    <path d="M132 96V45Q132 32 145 32H155Q168 32 168 45V96Q168 105 158 105H142Q132 105 132 96Z"
      fill={pale} stroke={ink} strokeWidth="3"/>
    <path d="M136 49Q150 43 164 49L161 61H139ZM137 92 140 82H160L163 92Z" fill={accent}/>
    <path d="M136 61V80M164 61V80M127 55H131M169 55H173" fill="none" stroke={ink} strokeWidth="3"/>
    <circle cx="150" cy="70" r="6" fill={ink}/>
    <circle cx="150" cy="70" r="3" fill={signal}/>
    {[[14,12],[198,12],[14,75],[198,75]].map(([x,y],i)=>
      <g key={i} transform={`translate(${x} ${y})`} stroke={ink} strokeWidth="2" fill="none">
        <rect width="88" height="49" rx="4" fill={pale}/>
        {i<2 ? <>
          <path d="M5 45 34 14H54L83 45M4 14H84" opacity=".38"/>
          <path d="M24 45 38 14M64 45 50 14" strokeDasharray="5 5"/>
          <g transform={i===0?"translate(29 14)":"translate(48 10) scale(.7)"}>
            <path d="M3 20V11L8 4H22L27 11V20Z" fill={pale}/>
            <path d="M8 11 11 6H19L22 11Z" stroke="none" fill={accent}/>
            <path d="M5 15H9M21 15H25M6 20V22M24 20V22"/>
            <path d="M0 24V1H30V24ZM30 1 35 -3V19L30 24M35 -3H6L0 1" stroke={signal} strokeWidth="1.6"/>
          </g>
        </> : <>
          <path d="M4 38H84M4 30H84M8 30V13H21V21H33V6H43V30M57 30V15H78V30" opacity=".25"/>
          {i===2 ? <>
            <path d="M14 33V23L25 21 34 13H52L60 20 72 24V33Z" fill={pale}/>
            <path d="M31 21 36 16H50L55 21Z" fill={accent} stroke="none"/>
            {[27,60].map(cx=><circle key={cx} cx={cx} cy="33" r="4" fill={ink}/>)}
            <rect x="10" y="9" width="66" height="32" stroke={signal}/>
          </> : <>
            <path d="M26 43H32M40 43H46M54 43H60" strokeWidth="3.5" opacity=".55"/>
            <circle cx="43" cy="12" r="3" fill={ink}/>
            <path d="M36 26 43 18 49 24M43 18V27L37 35M43 27 49 35" strokeWidth="3.3"/>
            <rect x="31" y="5" width="23" height="34" stroke={signal}/>
          </>}
        </>}
      </g>)}
  </>;
}

function TopCar({x,y,angle=0,active=false}:{x:number;y:number;angle?:number;active?:boolean}) {
  const paint=active?accent:ink;
  return <g transform={`translate(${x} ${y}) rotate(${angle})`}>
    <rect x="-11" y="-23" width="22" height="46" rx="6" fill={pale} stroke={paint} strokeWidth="2.5"/>
    <path d="M-9-13Q0-16 9-13L7-6H-7ZM-8 15 -7 9H7L8 15Z" fill={paint}/>
    <path d="M-8-3V6M8-3V6" stroke={paint} strokeWidth="2"/>
  </g>;
}
function Parking({memory=false}:{memory?:boolean}) {
  const target=memory?210:166;
  return <>
    <path d="M34 12H266M34 68V124H266V68M78 68V124M122 68V124M166 68V124M210 68V124M254 68V124"
      stroke={ink} strokeWidth="2" strokeOpacity=".44" fill="none"/>
    <rect x={target+3} y="69" width="38" height="52" rx="3" fill={signal} fillOpacity=".19" stroke={signal} strokeWidth="2"/>
    {[56,100,144,188,232].filter(x=>x!==target+22).map(x=><TopCar key={x} x={x} y={96}/>)}
    <path d={memory?"M36 44H179Q232 44 232 95":"M248 40Q188 40 188 95"} fill="none"
      stroke={accent} strokeDasharray="5 4" strokeWidth="3"/>
    {memory&&[36,99,172].map(x=><circle key={x} cx={x} cy="44" r="4" fill={pale} stroke={accent} strokeWidth="2"/>)}
    <circle cx={target+22} cy="95" r="5" fill={signal}/>
    <TopCar x={memory?133:223} y={memory?44:42} angle={memory?90:77} active/>
  </>;
}
function LaneChange() {
  return <>
    <path d="M39 9V126M263 9V126M114 9V126M189 9V126" stroke={ink} strokeWidth="2" strokeOpacity=".55"
      strokeDasharray="13 7"/>
    <path d="M151 110C151 58 76 81 76 22M65 34 76 22 87 34" stroke={signal} strokeWidth="4" fill="none"/>
    <TopCar x={151} y={33}/><TopCar x={226} y={88}/><TopCar x={143} y={96} angle={-20} active/>
  </>;
}
function Takeover() {
  return <>
    <circle cx={110} cy={70} r="45" fill={pale} stroke={ink} strokeWidth={10}/>
    <path d="M65 64H155M110 64V114" fill="none" stroke={ink} strokeWidth={9}/>
    <circle cx={110} cy={68} r="16" fill={accent}/>
    <path d="M70 25A59 59 0 0 1 149 25L147 13M149 25 136 26M81 112 67 82Q66 75 74 78L83 87"
      fill="none" stroke={signal} strokeWidth={3}/>
    <path d="M171 97 206 32 241 97Z" fill={pale} stroke={signal} strokeWidth="4"/>
    <path d="M206 57V72" stroke={ink} strokeWidth="6"/>
    <circle cx="206" cy="84" r="3" fill={ink}/>
  </>;
}

const illustrations={motorcycle:Motorcycle,aeb:Braking,regen:Regeneration,force:ForceControl,can:Bus,omni:Omni,steering:Steering,lidar:CityScan,fusion:SurroundView,
  apa:Parking,havp:()=> <Parking memory/>,"highway-noa":LaneChange,"urban-noa":Braking,takeover:Takeover};

export function SignalIllustration({id}:{id:keyof typeof illustrations}) {
  const Illustration=illustrations[id];
  return <Illustration/>;
}
