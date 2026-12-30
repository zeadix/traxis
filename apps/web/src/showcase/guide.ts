import events from "./events.json" with {type:"json"};

export function words(text:string,locale:string) {
  const translations=text.split("|");
  return translations[["zh","en","de","fr","ja"].indexOf(locale)] ?? translations[1] ?? text;
}
export function moments(id:string|undefined,locale:string) {
  if (!id || !Object.hasOwn(events,id)) return;
  return events[id as keyof typeof events].map(([at,label])=>({at:Number(at),label:words(String(label),locale)}));
}

/** Only the opening request can claim its time. A later file or card starts on its own clock. */
export function sampleTime(param:string|null, duration:number, initial:number) {
  const value=Number(param);
  return param?.trim() && Number.isFinite(value) && value>=0 && value<=duration ? value : initial;
}
