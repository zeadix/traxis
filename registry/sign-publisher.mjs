// Sign one registry entry with a P-256 private key held outside the repository.
import { readFileSync } from "node:fs";
import { createHash, createPrivateKey, webcrypto } from "node:crypto";
import { publisherMessage, signingAlgorithm } from "../apps/web/src/extensions/publisherTrust.ts";

const [packagePath, entryPath, keyPath] = process.argv.slice(2);
if (!packagePath || !entryPath || !keyPath) {
  console.error("Usage: node --experimental-strip-types registry/sign-publisher.mjs PACKAGE.xvext ENTRY.json PRIVATE.pem");
  process.exit(2);
}
const entry = JSON.parse(readFileSync(entryPath, "utf8"));
const sha256 = createHash("sha256").update(readFileSync(packagePath)).digest("hex");
if (entry.sha256 && entry.sha256 !== sha256) throw Error("Registry entry digest does not match the archive");
const jwk = createPrivateKey(readFileSync(keyPath)).export({ format: "jwk" });
if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) throw Error("Expected a private P-256 key");
const key = await webcrypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
const claim = { ...entry, sha256 };
const signature = await webcrypto.subtle.sign(signingAlgorithm, key, publisherMessage(claim));
const publicKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
process.stdout.write(JSON.stringify({ entry: { ...claim, signature: Buffer.from(signature).toString("base64url") }, publicKey }, null, 2) + "\n");
