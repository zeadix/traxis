import { parseGlb, type GltfMesh } from "../scene/glbParser";

// These formats are static link visuals, without skinning, textures or animation.
// Bound both the source and expansion of malformed indexed faces.
const MAX_VERTICES = 1_500_000;
const MAX_BYTES = 32 * 1024 * 1024;

function mesh(positions: Float32Array): GltfMesh {
  const n = positions.length / 3;
  if (!n || n % 3 || n > MAX_VERTICES || !positions.every(Number.isFinite)) throw new Error("Invalid triangle data");
  return {
    positions, vertexCount: n, indices: new Uint32Array(), triangleCount: n / 3,
    color: [0.68, 0.70, 0.74, 1], zUp: true,
  };
}

function stl(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const faces = bytes.length >= 84 ? view.getUint32(80, true) : 0;
  if (faces && bytes.length === 84 + 50 * faces) {
    if (faces * 3 > MAX_VERTICES) throw new Error("STL too large");
    const out = new Float32Array(faces * 9);
    for (let f = 0; f < faces; f++) {
      for (let j = 0; j < 9; j++) out[f*9+j] = view.getFloat32(96 + f*50 + j*4, true);
    }
    return mesh(out);
  }
  const points: number[] = [];
  const text = new TextDecoder().decode(bytes);
  if (!/^\s*solid\b/i.test(text)) throw new Error("Invalid STL");
  for (const hit of text.matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/ig)) {
    points.push(Number(hit[1]),Number(hit[2]),Number(hit[3]));
    if (points.length > MAX_VERTICES * 3) throw new Error("STL too large");
  }
  return mesh(Float32Array.from(points));
}

function collada(bytes: Uint8Array) {
  const xml = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE/i.test(xml)) throw new Error("Invalid COLLADA document");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.documentElement.localName !== "COLLADA") throw new Error("Invalid COLLADA document");
  const read = (el?: Element | null) => el?.textContent?.trim().split(/\s+/).map(Number) ?? [];
  const up = doc.querySelector("asset > up_axis")?.textContent?.trim() ?? "Y_UP";
  const unit = Number(doc.querySelector("asset > unit")?.getAttribute("meter") ?? 1);
  if (!Number.isFinite(unit) || unit <= 0) throw new Error("Invalid mesh units");
  const points: number[] = [];
  const basis = new DOMMatrix().scale3d(unit);
  if (up === "Y_UP") basis.rotateSelf(90, 0, 0);
  else if (up === "X_UP") basis.rotateSelf(0, -90, 0);
  const byId = new Map([...doc.querySelectorAll("[id]")].map(el => [el.id, el]));
  const referenced = (ref: string | null) => ref?.startsWith("#") ? byId.get(ref.slice(1)) : undefined;

  function draw(geometry: Element, transform: DOMMatrix) {
    for (const faces of geometry.querySelectorAll("mesh > triangles, mesh > polylist")) {
      const inputs = [...faces.querySelectorAll("input")];
      const input = inputs.find(i => i.getAttribute("semantic") === "VERTEX");
      const vertices = referenced(input?.getAttribute("source") ?? null);
      const positions = referenced(vertices?.querySelector('input[semantic="POSITION"]')?.getAttribute("source") ?? null);
      const xyz = read(positions?.querySelector("float_array"));
      const accessor = positions?.querySelector("accessor");
      const stride = Number(accessor?.getAttribute("stride") ?? 3);
      const start = Number(accessor?.getAttribute("offset") ?? 0);
      const step = Math.max(...inputs.map(i => Number(i.getAttribute("offset")))) + 1;
      const offset = Number(input?.getAttribute("offset"));
      const indices = read(faces.querySelector("p"));
      if (!xyz.length || !Number.isSafeInteger(step) || step < 1 || indices.length % step || stride < 3)
        throw new Error("Invalid COLLADA vertices");
      function emit(i: number) {
        const at = indices[step*i+offset] * stride + start;
        if (points.length >= MAX_VERTICES * 3 || !Number.isSafeInteger(at) || at < 0 || at+2 >= xyz.length)
          throw new Error("Invalid COLLADA index");
        const p = transform.transformPoint({x:xyz[at],y:xyz[at+1],z:xyz[at+2]});
        points.push(p.x,p.y,p.z);
      }
      const counts = read(faces.querySelector("vcount"));
      if (!counts.length) {
        if (indices.length % (step * 3)) throw new Error("Invalid triangles");
        for (let i = 0; i < indices.length / step; i++) emit(i);
      } else {
        let first = 0;
        for (const n of counts) {
          if (!Number.isSafeInteger(n) || n < 3 || first + n > indices.length / step) throw new Error("Invalid polylist");
          for (let i=1; i+1<n; i++) { emit(first); emit(first+i); emit(first+i+1); }
          first += n;
        }
      }
    }
  }

  const scene = referenced(doc.querySelector("instance_visual_scene")?.getAttribute("url") ?? null)
    ?? doc.querySelector("visual_scene");
  function visit(el: Element, parent: DOMMatrix, depth: number) {
    if (depth > 128) throw new Error("COLLADA nesting");
    const m = DOMMatrix.fromMatrix(parent);
    for (const node of el.children) {
      switch (node.localName) {
        case "matrix": {
          // COLLADA serializes rows. DOMMatrix expects columns.
          const a = read(node);
          if (a.length !== 16) throw new Error("Invalid COLLADA transform");
          m.multiplySelf(new DOMMatrix(a.map((_, i) => a[(i%4)*4+Math.floor(i/4)])));
          break;
        }
        case "translate": m.translateSelf(...read(node)); break;
        case "rotate": m.rotateAxisAngleSelf(...read(node)); break;
        case "scale": m.scaleSelf(...read(node)); break;
        case "node": visit(node,m,depth+1); break;
        case "instance_geometry": {
          const geom = referenced(node.getAttribute("url"));
          if (geom) draw(geom,m);
          break;
        }
      }
    }
  }
  if (scene) visit(scene,basis,0);
  else for (const geometry of doc.querySelectorAll("library_geometries > geometry")) draw(geometry, basis);
  return mesh(Float32Array.from(points));
}

export function parseMesh(name: string, bytes: Uint8Array): GltfMesh {
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error("Empty or oversized mesh");
  if (/\.stl$/i.test(name)) return stl(bytes);
  if (/\.dae$/i.test(name)) return collada(bytes);
  if (/\.glb$/i.test(name)) {
    const glb = parseGlb(bytes);
    if (glb && glb.vertexCount <= MAX_VERTICES && glb.triangleCount <= MAX_VERTICES / 3 &&
        glb.indices.every(i => i < glb.vertexCount) && glb.positions.every(Number.isFinite)) {
      // Convert Y-up to ROS Z-up before applying URDF's link-local scale.
      for (let i=0; i<glb.positions.length; i+=3) {
        const y=glb.positions[i+1];
        glb.positions[i+1]=-glb.positions[i+2];
        glb.positions[i+2]=y;
      }
      return { ...glb, zUp: true };
    }
  }
  throw new Error("Unsupported mesh");
}

/** Never let an untrusted recording select arbitrary local files or external URLs. */
export function meshPath(url: string, prefix = "") {
  const path = [prefix, url.replace(/^package:\/\//, "")].filter(Boolean).join("/").replace(/^\.\//,"");
  if (!/\.(stl|dae|glb)$/i.test(path) || /[\\:#?%\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part === "." || part === ".."))
    throw new Error("Unsafe mesh path");
  return path;
}
