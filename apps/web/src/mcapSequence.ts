// File/Blob parts are immutable. Keep a virtual byte space so index windows,
// TF context and prefetch can span a boundary without reading either file whole.
const sequences = new WeakMap<File, readonly File[]>();

export function mcapSequence(files: File[]): File {
  const file = new File(files, files[0].name.replace(/\.mcap$/i, "") + " (×" + files.length + ").mcap", {
    lastModified: Math.max(...files.map(f => f.lastModified)),
  });
  sequences.set(file, files.slice());
  return file;
}

export function mcapParts(file: File) {
  return sequences.get(file);
}

export class SequenceError extends Error {
  readonly code: "incompatible" | "overlap" | "index";
  constructor(code: SequenceError["code"]) {
    super("MCAP sequence: " + code);
    this.code = code;
  }
}
