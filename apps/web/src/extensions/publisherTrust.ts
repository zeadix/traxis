const storageKey = "traxis.extension-publishers.v1";
export const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
const keyAlgorithm = { name: "ECDSA", namedCurve: "P-256" };
const base64Url = /^[A-Za-z0-9_-]+$/;
const packageName = /^[a-z0-9][a-z0-9-]{0,127}$/;

export interface PublisherPin {
  registry: string;
  name: string;
  author: string;
  key: JsonWebKey;
  fingerprint: string;
}

type Claim = { name: string; version?: string; author?: string; sha256?: string; signature?: string };

function decode(input: string, size: number): Uint8Array<ArrayBuffer> {
  if (!base64Url.test(input) || input.length !== Math.ceil(size * 4 / 3)) throw Error("Malformed base64url");
  const binary = atob(input.replaceAll("-", "+").replaceAll("_", "/"));
  if (binary.length !== size) throw Error("Unexpected byte length");
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

export function registryScope(input: string): string {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw Error("Expected a stable HTTPS registry URL");
  }
  return url.href;
}

export function publisherMessage(claim: Claim) {
  if (!packageName.test(claim.name) || !claim.version || !claim.author || !/^[a-f0-9]{64}$/.test(claim.sha256 ?? "")) {
    throw Error("Incomplete publisher claim");
  }
  return new TextEncoder().encode(JSON.stringify([
    "traxis.xvext.publisher.v1", claim.name, claim.version, claim.author, claim.sha256,
  ]));
}

function shape(value: unknown): Omit<PublisherPin, "fingerprint"> {
  if (typeof value !== "object" || !value) throw Error("Invalid public key pin");
  const { name, registry, author, key } = value as Partial<PublisherPin>;
  if (typeof name !== "string" || !packageName.test(name) || typeof registry !== "string" || registry.length > 2048 ||
      typeof author !== "string" || !author.trim() || author.length > 128 ||
      !key || key.kty !== "EC" || key.crv !== "P-256" || typeof key.x !== "string" || typeof key.y !== "string" ||
      Object.hasOwn(key, "d")) throw Error("Invalid public key pin");
  decode(key.x, 32);
  decode(key.y, 32);
  return { name, registry: registryScope(registry), author, key: { kty: "EC", crv: "P-256", x: key.x, y: key.y } };
}

export async function verifyPublisherClaim(pin: PublisherPin, registry: string, claim: Claim) {
  if (pin.registry !== registryScope(registry) || pin.name !== claim.name || pin.author !== claim.author || !claim.signature) {
    throw Error("Publisher claim outside pinned scope");
  }
  const key = await crypto.subtle.importKey("jwk", pin.key, keyAlgorithm, false, ["verify"]);
  if (!await crypto.subtle.verify(signingAlgorithm, key, decode(claim.signature, 64), publisherMessage(claim))) {
    throw Error("Publisher signature failed verification");
  }
}

async function parsedPin(value: unknown): Promise<PublisherPin> {
  const pin = shape(value);
  const key = await crypto.subtle.importKey("jwk", pin.key, keyAlgorithm, true, ["verify"]);
  const raw = await crypto.subtle.exportKey("raw", key);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  const fingerprint = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return { ...pin, fingerprint };
}

export function publisherPins(): PublisherPin[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(value) || value.length > 128) return [];
    return value.map(pin => ({ ...shape(pin), fingerprint: String(pin.fingerprint) }));
  } catch {
    return [];
  }
}

export function publisherPin(name: string) {
  return publisherPins().find(pin => pin.name === name);
}

export async function previewPublisherPin(text: string) {
  if (text.length > 4096) throw Error("Public key pin is too large");
  return parsedPin(JSON.parse(text));
}

export function savePublisherPin(pin: PublisherPin) {
  const others = publisherPins().filter(prior => prior.name !== pin.name);
  if (others.length >= 128) throw Error("Too many locally pinned publishers");
  localStorage.setItem(storageKey, JSON.stringify([...others, pin]));
}

export function removePublisherPin(name: string) {
  localStorage.setItem(storageKey, JSON.stringify(publisherPins().filter(pin => pin.name !== name)));
}
