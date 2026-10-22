#!/usr/bin/env node
/**
 * Back up (or restore) the licence-signing private key, encrypted with a passphrase.
 *
 * Proprietary, like the rest of pro/. Losing the signing key means rotating
 * keys and reissuing every customer licence (docs/PRO.md §4), so keep an
 * encrypted copy somewhere safe: a password manager attachment, or offline storage.
 *
 *   node pro/scripts/backup-signing-key.mjs --out D:\safe\browserzap-signing-k1.bzkey
 *   node pro/scripts/backup-signing-key.mjs --restore D:\safe\browserzap-signing-k1.bzkey
 *
 * Passphrase: typed at the prompt (not echoed), or BROWSERZAP_BACKUP_PASSPHRASE
 * for scripted use. At least 12 characters. scrypt (N=2^15) + AES-256-GCM.
 * The key is never printed. A backup is verified by decrypting it again and
 * checking it matches the public key BrowserZap trusts (kid k1).
 * --restore never overwrites an existing key.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { verifyLicense } = require('../../bridge-server/entitlements.js');

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    restore: { type: 'string' },
    key: { type: 'string', default: path.join(os.homedir(), '.browserzap-licensing', 'signing-key-k1.pem') },
    kid: { type: 'string', default: 'k1' },
  },
});

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function fail(message) {
  process.stderr.write(`backup-signing-key: ${message}\n`);
  process.exit(2);
}

async function passphrase(confirm) {
  if (process.env.BROWSERZAP_BACKUP_PASSPHRASE) return process.env.BROWSERZAP_BACKUP_PASSPHRASE;
  if (!process.stdin.isTTY) fail('no terminal for the passphrase prompt; set BROWSERZAP_BACKUP_PASSPHRASE.');
  const ask = (prompt) => new Promise((resolve) => {
    process.stdout.write(prompt);
    let text = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(text);
          return;
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
        else text += ch;
      }
    };
    process.stdin.on('data', onData);
  });
  const first = await ask('Passphrase (not shown): ');
  if (confirm && (await ask('Repeat passphrase: ')) !== first) fail('the passphrases do not match.');
  return first;
}

/** True when this private key signs tokens BrowserZap accepts for `kid`. */
function matchesTrustedKey(privateKey, kid) {
  const now = Math.floor(Date.now() / 1000);
  const body = `browserzap-lic-1.${Buffer.from(JSON.stringify({ v: 1, kid, lid: 'backup-check', plan: 'pro', iat: now, exp: now + 60 })).toString('base64url')}`;
  const token = `${body}.${crypto.sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
  return verifyLicense(token).status === 'valid';
}

function decrypt(file, pass) {
  let box;
  try {
    box = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`cannot read ${file}: ${err.message}`);
  }
  if (box.v !== 1 || box.kdf !== 'scrypt' || box.cipher !== 'aes-256-gcm') fail('not a BrowserZap key backup.');
  const k = crypto.scryptSync(pass, Buffer.from(box.salt, 'base64'), 32, SCRYPT);
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  try {
    return { pem: Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8'), kid: box.kid };
  } catch {
    fail('wrong passphrase, or the backup is damaged.');
  }
  return null;
}

if (Boolean(values.out) === Boolean(values.restore)) fail('give exactly one of --out <file> or --restore <file>.');

if (values.out) {
  let pem;
  try {
    pem = fs.readFileSync(values.key, 'utf8');
  } catch (err) {
    fail(`cannot read the signing key ${values.key}: ${err.message}`);
  }
  if (!matchesTrustedKey(crypto.createPrivateKey(pem), values.kid)) fail(`${values.key} is not the key BrowserZap trusts for "${values.kid}".`);
  if (fs.existsSync(values.out)) fail(`${values.out} already exists; choose a new file name.`);
  const pass = await passphrase(true);
  if (pass.length < 12) fail('use a passphrase of at least 12 characters.');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(pass, salt, 32, SCRYPT), iv);
  const data = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()]);
  const box = {
    v: 1, kdf: 'scrypt', cipher: 'aes-256-gcm', kid: values.kid, created: new Date().toISOString(),
    salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  };
  fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
  fs.writeFileSync(values.out, `${JSON.stringify(box, null, 2)}\n`, { mode: 0o600 });
  // Prove the backup restores to the same key before calling it done.
  const back = decrypt(values.out, pass);
  if (back.pem !== pem) fail('verification failed: the backup does not decrypt to the same key. Delete it and try again.');
  process.stdout.write(`Encrypted backup written and verified: ${values.out}\nStore it off this machine. The passphrase is not stored anywhere.\n`);
} else {
  if (fs.existsSync(values.key)) fail(`${values.key} already exists; restore never overwrites a key. Move it away first.`);
  const { pem, kid } = decrypt(values.restore, await passphrase(false));
  if (!matchesTrustedKey(crypto.createPrivateKey(pem), kid)) fail(`the restored key is not the one BrowserZap trusts for "${kid}".`);
  fs.mkdirSync(path.dirname(values.key), { recursive: true });
  fs.writeFileSync(values.key, pem, { mode: 0o600 });
  process.stdout.write(`Signing key restored to ${values.key} (kid ${kid}).\n`);
}
