// Checks that every update bundle in target/release/bundle has a signature made with the private key of the public key
// in tauri.conf.json (plugins.updater.pubkey). The updater accepts only those, so this finds a wrong key or a missing
// signature before a release. The signatures are minisign signatures, as Tauri makes them.
// Usage: node scripts/verify-signatures.mjs [folder [public key file]], by default target/release/bundle and the key
// in tauri.conf.json.

import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const [folder, keyFile] = process.argv.slice(2);
const bundles = folder ?? path.join(root, "target", "release", "bundle");
const config = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));

/** The second line of a minisign file, whose base64 text Tauri stores again in base64. */
const minisignLines = text => Buffer.from(text.trim(), "base64").toString("utf8").split(/\r?\n/);

const publicKey = (() => {
    const text = keyFile ? readFileSync(keyFile, "utf8") : (config.plugins?.updater?.pubkey ?? "");
    assert.ok(text !== "", "plugins.updater.pubkey in tauri.conf.json");
    const raw = Buffer.from(minisignLines(text)[1], "base64");
    assert.equal(raw.subarray(0, 2).toString("latin1"), "Ed", "an Ed25519 public key");
    // The DER prefix of an Ed25519 SubjectPublicKeyInfo.
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw.subarray(10, 42)]);
    return { id: raw.subarray(2, 10), key: createPublicKey({ key: der, format: "der", type: "spki" }) };
})();

const verifyFile = (file, signatureFile) => {
    const lines = minisignLines(readFileSync(signatureFile, "utf8"));
    const signature = Buffer.from(lines[1], "base64");
    const algorithm = signature.subarray(0, 2).toString("latin1");
    assert.ok(signature.subarray(2, 10).equals(publicKey.id), `${signatureFile}: signed with another key`);
    const data = readFileSync(file);
    // "ED" signs the BLAKE2b-512 hash of the file, "Ed" the file itself.
    const message = algorithm === "ED" ? createHash("blake2b512").update(data).digest() : data;
    assert.ok(verify(null, message, publicKey.key, signature.subarray(10, 74)), `${signatureFile}: wrong signature`);
    // The trusted comment is signed too.
    const comment = Buffer.from(lines[2].replace(/^trusted comment: /, ""), "utf8");
    const global = Buffer.from(lines[3], "base64");
    assert.ok(verify(null, Buffer.concat([signature.subarray(10, 74), comment]), publicKey.key, global), `${signatureFile}: wrong comment`);
};

const signatures = readdirSync(bundles, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".sig"));
assert.ok(signatures.length > 0, `signatures in ${bundles}`);
for (const name of signatures) {
    verifyFile(path.join(bundles, name.slice(0, -4)), path.join(bundles, name));
    console.log(`  ${name}: valid`);
}
console.log(`${signatures.length} signatures are valid.`);
