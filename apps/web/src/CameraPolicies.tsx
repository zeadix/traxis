import {useState} from "react";
import {getLang,localWords} from "./i18n";
import words from "./header/cameraWords.json";
import {Button} from "./ui/Button";
import type {RecorderTopic} from "./recorderBudget";
import {compatibleEncoders, presets, applyCameraPreset, type Policy, type Codec, type Policies, type Estimate} from "./cameraPolicy";

interface Props{
  topics:RecorderTopic[]; policies:Policies; change:(policies:Policies)=>void;
  encoders:string[]; codecs:string[]; disabled:boolean; result?:Estimate;
  check:()=>void; invalid:string|null;
}

export default function CameraPolicies({topics,policies,change,encoders,codecs,disabled,result,check,invalid}:Props){
  const w=localWords(words[getLang()]);
  const [preset,setPreset]=useState<keyof typeof presets>("raw");
  const available=(codec:Codec)=>codec==="raw" ||
    codecs.includes(codec) && compatibleEncoders(codec,encoders).length>0;
  const inputs=topics.filter(t=>!!t.image);
  const editable=inputs.some(t=>t.image!.transcodable);
  const formats:Record<Codec,string>={raw:w.raw,jpeg:"JPEG",h264:"H.264",hevc:"H.265 / HEVC"};
  return <section className="xv-camera-policy">
    <div className="xv-device-line">
      <label>{w.preset} <select className="xv-select" value={preset}
        disabled={disabled||!editable} onChange={e=>setPreset(e.target.value as keyof typeof presets)}>
        {(Object.keys(presets) as (keyof typeof presets)[]).map(id=>
          <option key={id} value={id} disabled={!available(presets[id].codec)}>{w[id]}</option>)}
      </select></label>
      <Button disabled={disabled||!editable||!available(presets[preset].codec)}
        onClick={()=>change(applyCameraPreset(inputs,policies,presets[preset]))}>{w.apply}</Button>
      <Button disabled={disabled||!Object.keys(policies).length} onClick={()=>{change({});setPreset("raw");}}>{w.resetAll}</Button>
    </div>
    {!inputs.length?<p>{w.noCamera}</p>:editable && !encoders.length?<p>{w.missing}</p>:<p>{w.zero}</p>}
    {inputs.map(t=>{
      const p=Object.hasOwn(policies,t.name)?policies[t.name]:presets.raw;
      const video=p.codec==="h264"||p.codec==="hevc";
      const software=p.codec==="h264"?"libx264":"libx265";
      const estimate=result?.cameras[t.name];
      const set=(q:Policy)=>{
        const next={...policies,[t.name]:q};
        if(q.codec==="raw")delete next[t.name];
        change(next);
      };
      function number(label:string,key:"width"|"height"|"fps"|"crf"|"quality"|"bitrate"|"gop",min:number,max:number,step=1){
        const value=p[key]??0;
        return <label>{label}<input type="number" className="xv-input" min={min} max={max} step={step}
          value={Number.isFinite(value)?value:""}
          onChange={e=>set({...p,[key]:e.target.valueAsNumber})}/></label>;
      }
      return <details key={t.name}>
        <summary>
          <strong>{t.name}</strong> · {t.image!.width}×{t.image!.height} {t.image!.format} · {t.hz} Hz
          <b>{t.image!.transcodable?formats[p.codec]:w.protected}</b>
        </summary>
        <fieldset disabled={disabled||!t.image!.transcodable}>
          <label>{w.codec}
            <select className="xv-select" value={p.codec} onChange={e=>{
              const codec=e.target.value as Codec;
              set(codec==="raw"?presets.raw:{...(codec==="jpeg"?presets.frame:presets.hd),codec,keepOriginal:p.keepOriginal});
            }}>
              {(Object.keys(formats) as Codec[]).map(id=><option key={id} value={id} disabled={!available(id)}>{formats[id]}</option>)}
            </select>
          </label>
          {p.codec!=="raw"&&<>
            {number(w.maxWidth,"width",0,16384)}
            {number(w.maxHeight,"height",0,16384)}
            {number(w.maxFps,"fps",0,240,0.1)}
            {video&&<>
              <label>{w.encoder}
                <select className="xv-select" value={p.encoder??"auto"} disabled={p.crf!=null}
                  onChange={e=>set({...p,encoder:e.target.value})}>
                  <option value="auto">{w.auto}</option>
                  {compatibleEncoders(p.codec,encoders).map(e=><option key={e} value={e}>{e}</option>)}
                </select>
              </label>
              {number(w.keyframe,"gop",0.1,10,0.1)}
              {p.crf!=null?number("CRF","crf",0,51):number(w.bitrate,"bitrate",1,500000)}
              <label><input type="checkbox" checked={p.crf!=null} disabled={!encoders.includes(software)}
                onChange={e=>set(e.target.checked?{...p,bitrate:undefined,crf:24,encoder:software}:
                  {...p,crf:undefined,bitrate:4000,encoder:"auto"})}/> CRF · {software}</label>
            </>}
            {p.codec==="jpeg"&&number(w.quality,"quality",1,100)}
            <label><input type="checkbox" checked={!!p.keepOriginal}
              onChange={e=>set({...p,keepOriginal:e.target.checked})}/>{w.original}</label>
          </>}
        </fieldset>
        {estimate&&<p>{estimate.width}×{estimate.height} · {estimate.fps??"—"} Hz · {estimate.encoder}</p>}
        {t.encoded!=null&&<p>{w.encodeStats}　{t.encoded} / {t.skipped??0} / {t.dropped??0}</p>}
      </details>;
    })}
    {invalid && <p data-error="true">{invalid} · {w.validation}</p>}
    {Object.keys(policies).length>0&&<p>{w.loss}</p>}
    <div className="xv-device-line">
      <Button disabled={disabled||!!invalid||!inputs.length} onClick={check}>{w.validation}</Button>
      {result && <output>{result.rate==null?w.variable:((result.storageRate??result.rate)*3600/1e9).toFixed(2)+" GB/h"}
        {result.remainingSeconds!=null && " · "+(result.remainingSeconds/3600).toFixed(2)+" h"}</output>}
    </div>
  </section>;
}
