import type { DataSource } from "../../datasource";
import type { ExtDataSource } from "../../extensions/extDataSource";

// A 150 rpm shaft, 8 rolling elements and diameter ratio 1:5 give a
// cage rate of 1 Hz and eight outer-race contacts per second.
const tau = 2*Math.PI, rate=16000, width=640, height=360;
const topic="/bearing/image", mic="/motor/microphone";
const period=40_000_000;
const hit = (t:number) => t>=12 && t<19 ? Math.exp(-(t%0.125)*58) : 0;
export function condition(t:number) {
  const impact=t>=12 && t<19 ? 1 : 0;
  return {
    rpm:150,impact,
    vibration_mm_s:+(.58+.12*Math.cos(t*tau)+impact*(3.7+2.6*hit(t))).toFixed(3),
    current_a:+(2.2+.18*Math.sin(t*tau)+impact*(1.3+.8*hit(t))).toFixed(3),
  };
}

// Single browser-decodable WAV at t=0 so seeking always addresses the same
// sample clock, even in reverse. No audio output until the user unmutes.
export async function bearingAudio(signal:AbortSignal) {
  const samples=30*rate;
  const data=new Uint8Array(44+samples*2), header=new DataView(data.buffer);
  const tag=(offset:number,s:string)=>data.set(new TextEncoder().encode(s),offset);
  tag(0,"RIFF"); header.setUint32(4,data.length-8,true);
  tag(8,"WAVEfmt "); header.setUint32(16,16,true);
  header.setUint16(20,1,true); header.setUint16(22,1,true);
  header.setUint32(24,rate,true); header.setUint32(28,rate*2,true);
  header.setUint16(32,2,true); header.setUint16(34,16,true);
  tag(36,"data"); header.setUint32(40,samples*2,true);
  let noise=17;
  for(let i=0;i<samples;i++) {
    if(i%(rate*6)===0) {
      if(i) await new Promise(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
    }
    noise=(Math.imul(noise,1664525)+1013904223)>>>0;
    const t=i/rate,rattle=noise/2147483648-1;
    const hum=(.078*Math.sin(tau*60*t)+.033*Math.sin(tau*180*t))*(.9+.1*Math.sin(tau*2.5*t));
    const shock=hit(t)*(.30*Math.sin(tau*1160*t)+.23*rattle+.12*Math.sin(tau*1976*t));
    const fade=Math.min(1,t*40,(30-t)*40);
    header.setInt16(44+i*2,Math.round(32767*fade*(hum+.017*rattle+shock)),true);
  }
  return data;
}

// A generated inspection camera. Its colour and exposure belong to the
// recording and remain identical across workspace themes.
function draw(ctx:CanvasRenderingContext2D, t:number) {
  const state=condition(t);
  const accent=state.impact ? "#ffad54" : "#60e3eb";
  function circle(x:number,y:number,r:number,paint:string|CanvasGradient) {
    ctx.beginPath(); ctx.arc(x,y,r,0,tau);
    ctx.fillStyle=paint; ctx.fill();
  }
  const steel=ctx.createLinearGradient(-125,-115,110,100);
  ["#f6fbff","#7791a5","#cee1ef","#57708a","#b3cad9"].forEach((c,i)=>steel.addColorStop(i/4,c));
  const base=ctx.createRadialGradient(170,100,0,235,150,435);
  base.addColorStop(0,"#52708b"); base.addColorStop(1,"#102237");
  ctx.fillStyle=base; ctx.fillRect(0,0,width,height);
  ctx.fillStyle="#aec9dc";
  ctx.font="13px monospace";
  ctx.fillText("CAM 01   /   BRG-08",430,45);
  for(let i=0;i<3;i++) {
    ctx.fillStyle="#42627b"; ctx.fillRect(430,82+80*i,158,1);
    ctx.font="bold 27px monospace";
    ctx.fillStyle=i===1 ? accent : "#f0f7ff";
    ctx.fillText([state.rpm,state.vibration_mm_s.toFixed(2),state.current_a.toFixed(2)][i].toString(),430,122+80*i);
    ctx.font="15px monospace"; ctx.fillStyle="#c1d5e5";
    ctx.fillText(["rpm","mm/s","A"][i],540,122+80*i);
  }
  ctx.save();
  ctx.translate(199+Math.sin(73*t)*hit(t)*2,180);
  circle(0,0,166,"#0c1e32");
  circle(0,0,162,steel);
  circle(0,0,156,"#37495c");
  circle(0,0,136,steel);
  circle(0,0,121,"#324359");
  circle(0,0,117,"#0b1927");
  for(let i=0;i<12;i++) {
    ctx.rotate(tau/12);
    circle(146,0,7,"#102339"); circle(146,0,5,steel);
    ctx.fillStyle="#384b60"; ctx.fillRect(143,-1,6,2);
  }
  circle(0,0,80,steel);
  circle(0,0,66,"#364659");
  circle(0,0,62,steel);
  ctx.save(); ctx.rotate(2.5*tau*t);
  circle(0,0,50,"#163955");
  ctx.fillStyle="#60e3eb"; ctx.fillRect(23,-3,39,6);
  circle(0,0,19,steel); circle(0,0,15,"#26394e");
  ctx.restore();
  for (let i=0;i<8;i++) {
    const a=tau*(t+i/8);
    const x=100*Math.cos(a),y=100*Math.sin(a);
    const ball=ctx.createRadialGradient(x-6,y-8,1,x,y,20);
    ball.addColorStop(0,"#ffffff"); ball.addColorStop(.3,"#d4deea");
    ball.addColorStop(.78,"#45637e"); ball.addColorStop(1,"#98b7cf");
    circle(x,y,20,ball);
  }
  ctx.fillStyle="#12334c"; ctx.fillRect(151,-15,38,30);
  ctx.fillStyle=accent; ctx.fillRect(157,-9,27,18);
  ctx.fillRect(185,-1,31,2);
  if (state.impact) {
    ctx.lineWidth=3+6*hit(t);
    ctx.beginPath(); ctx.arc(0,0,121,-.07,.07);
    ctx.strokeStyle=accent; ctx.stroke();
  }
  ctx.restore();
}

export async function addAcoustics(ds: ExtDataSource & DataSource, signal:AbortSignal) {
  const wav=await bearingAudio(signal);
  ds.ingestDecoded({topic:mic,schemaName:"audio.wav",encoding:"wav",logTimeNs:0},
    wav,{rate_hz:rate,channels:1,duration_s:30});
  for(let i=0;i<=3000;i++) {
    const stamp=i*10_000_000;
    ds.ingestJson("/motor/condition","traxis.demo.Condition",stamp,condition(i/100));
    if (i%4===0) ds.ingestJson(topic,"traxis.demo.CameraImage",stamp,
      {format:"jpeg",width,height,frame:i/4,synthetic:true});
  }
  const camera=ds.channelIdOf(topic);
  ds.samplePeriodNs=period;
  let canvas:HTMLCanvasElement|undefined;
  let cached:{t:number;image:string}|undefined;
  signal.addEventListener("abort",()=>{
    if(canvas)canvas.width=canvas.height=0;
    cached=canvas=undefined;
  },{once:true});
  // Generate only the exposure requested by the image panel. Holding one
  // scratch surface avoids building hundreds of JPEGs on open.
  ds.image_message=(channel,ns)=>{
    if (signal.aborted || channel!==camera || !Number.isFinite(ns) || ns<0) return "";
    const t=ds.latest_log_time(channel,ns);
    if (cached?.t===t) return cached.image;
    if (!canvas) {
      canvas=document.createElement("canvas");
      canvas.width=width; canvas.height=height;
    }
    const ctx=canvas.getContext("2d",{alpha:false});
    if (!ctx) return "";
    draw(ctx,t/1e9);
    const base64=canvas.toDataURL("image/jpeg",.91).split(",")[1];
    const size=base64.length*3/4-(base64.endsWith("==")?2:base64.endsWith("=")?1:0);
    const image=JSON.stringify({channel,topic,t,width,height,frameId:"bearing",format:"jpeg",size,base64});
    cached={t,image};
    return image;
  };
}
