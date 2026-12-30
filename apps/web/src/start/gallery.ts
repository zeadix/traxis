import categories from "./categories.json";
import {words} from "../showcase/guide";

// Use the same reviewed IDs for card art, guide access and website filters.
export const features=categories.map(([id,label,items])=>({id,label,ids:items.split(" ")}));
export const galleryIds=new Set(features.flatMap(row=>row.ids));
export const featureLabel=(id:string,locale:string)=>{
  const row=features.find(f=>f.id!=="featured" && f.ids.includes(id));
  return row ? words(row.label,locale):"";
};
