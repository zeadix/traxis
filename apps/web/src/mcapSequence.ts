// File/Blob parts are immutable. Keep a virtual byte space so index windows,
// TF context and prefetch can span a boundary without reading either file whole.
const sequences = new WeakMap<File, readonly File[]>();

export function xvpSelection(files:File[]) {
  const parts=files.slice().sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.size-b.size||a.lastModified-b.lastModified);
  const file=new File([],parts[0].name.slice(0,-4)+" (×"+parts.length+").xvp");
  sequences.set(file,parts);
  return file;
}

export function mcapSequence(files: File[]): File {
  // Canonicalize the composite identity for saved annotations and layouts.
  // Chunk playback order still comes exclusively from MCAP recording times.
  const parts = files.slice().sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.size-b.size || a.lastModified-b.lastModified);
  const file = new File(parts, parts[0].name.replace(/\.mcap$/i, "") + " (×" + files.length + ").mcap", {
    lastModified: parts.reduce((last,f)=>Math.max(last,f.lastModified),0),
  });
  sequences.set(file, parts);
  return file;
}

export function mcapParts(file: File) {
  return sequences.get(file);
}

export class SequenceError extends Error {
  readonly code: "incompatible" | "overlap" | "index" | "budget";
  constructor(code: SequenceError["code"]) {
    super("MCAP sequence: " + code);
    this.code = code;
  }
}
