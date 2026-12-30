import test from "node:test";
import assert from "node:assert/strict";
import { publisherMessage, previewPublisherPin, signingAlgorithm, verifyPublisherClaim } from "./publisherTrust.ts";

test("a signed package must match the pinned author, registry and exact release digest", async () => {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const claim = { name: "signal-review", author: "Example team", version: "1.2.0", sha256: "a".repeat(64) };
  const scope = "https://example.org/releases/registry.json";
  const publicKey = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const descriptor = { name: claim.name, author: claim.author, registry: scope, key: publicKey };
  const pin = await previewPublisherPin(JSON.stringify(descriptor));
  assert.match(pin.fingerprint, /^[a-f0-9]{64}$/);
  const signed = await crypto.subtle.sign(signingAlgorithm, keys.privateKey, publisherMessage(claim));
  const signature = Buffer.from(signed).toString("base64url");
  await verifyPublisherClaim(pin, scope, { ...claim, signature });
  for (const tampered of [
    { name: "other-package" }, { version: "1.2.1" }, { sha256: "b".repeat(64) },
    { author: "Other author" }, { signature: undefined }, { signature: "a".repeat(86) },
  ]) await assert.rejects(verifyPublisherClaim(pin, scope, { ...claim, signature, ...tampered }));
  await assert.rejects(verifyPublisherClaim(pin, "https://example.org/other.json", { ...claim, signature }));
  await assert.rejects(previewPublisherPin(JSON.stringify({ ...descriptor, registry: "http://example.org/registry.json" })));
  const privateKey = await crypto.subtle.exportKey("jwk", keys.privateKey);
  await assert.rejects(previewPublisherPin(JSON.stringify({ ...descriptor, key: privateKey })));
});
