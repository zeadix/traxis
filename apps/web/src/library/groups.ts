// Private user preferences live outside Entry, so spreading a catalog entry
// into a download or a PUT can never carry a project or a favorite flag.
type Group = {project:string; favorite:boolean};
export type Groups = Map<string,Group>;
export const groupKey="traxis-library-local-v1";
export const groupEvent="traxis:library-local";

export function parseGroups(text:string):Groups {
  const map:Groups=new Map();
  const rows:unknown=JSON.parse(text);
  if (!Array.isArray(rows)) throw Error("Invalid local groups");
  for (const row of rows) {
    if (!Array.isArray(row) || row.length!==2) continue;
    const [key,value]=row;
    if (typeof key!=="string" || typeof value?.project!=="string" || value.project.length>96 ||
        typeof value.favorite!=="boolean") continue;
    map.set(key,{project:value.project.trim(),favorite:value.favorite});
  }
  return map;
}

export function updateGroups(groups:Groups, urls:Iterable<string>, change:Partial<Group>):Groups {
  const next=new Map(groups);
  for (const url of urls) {
    const row={project:"",favorite:false,...groups.get(url),...change};
    row.project=row.project.trim();
    if (!row.project && !row.favorite) next.delete(url);
    else next.set(url,row);
  }
  return next;
}

export function inGroup(groups:Groups,url:string,project:string,stars:boolean) {
  const row=groups.get(url);
  return (!stars || row?.favorite===true) && (project==="" || (project==="none" ? !row?.project :
    row?.project!=null && "project:"+row.project===project));
}

export function readGroups():Groups {
  try {return parseGroups(localStorage.getItem(groupKey)??"[]");}
  catch {return new Map();}
}

export function saveGroups(urls:Iterable<string>, change:Partial<Group>) {
  // Re-read before writing so another panel's recent edits are retained.
  const groups=parseGroups(localStorage.getItem(groupKey)??"[]");
  const next=updateGroups(groups,urls,change);
  localStorage.setItem(groupKey,JSON.stringify([...next]));
  window.dispatchEvent(new Event(groupEvent));
}
