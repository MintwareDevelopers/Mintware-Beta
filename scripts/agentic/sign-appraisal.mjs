#!/usr/bin/env node
// Appraiser signing tool for the RWA appraisal skill (lib/agentic/appraisal/report.ts).
//
//   node scripts/agentic/sign-appraisal.mjs keygen [--key ~/.mintware/appraiser.key]
//       Creates an Ed25519 key (mode 600, outside the repo) and prints ONLY the public key PEM,
//       which goes into config/agentic/appraisal-policy.json `appraisers[]`.
//   node scripts/agentic/sign-appraisal.mjs sign --doc valuation.html --value 100000000 \
//       --valuer "Name" --method "Method" --asset wcp7-fixture --currency USDC [--date <unix secs>] \
//       [--key ~/.mintware/appraiser.key] [--out report.json]
//       Signs `${JSON(fields)}\n${sha256(doc)}` exactly as intake() verifies it. `--value` is quote
//       atomic units per whole asset unit (USDC has 6 decimals: 100000000 = 100 USDC).
//
// The private key never leaves the key file and is never printed.
import { generateKeyPairSync, createPrivateKey, createPublicKey, createHash, sign } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs'
import { dirname, resolve, basename } from 'node:path'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'

const [cmd, ...rest] = process.argv.slice(2)
const { values: v } = parseArgs({ args: rest, options: {
  key: { type: 'string' }, doc: { type: 'string' }, value: { type: 'string' }, valuer: { type: 'string' },
  method: { type: 'string' }, asset: { type: 'string' }, currency: { type: 'string' }, date: { type: 'string' },
  out: { type: 'string' } } })
const keyPath = resolve((v.key ?? '~/.mintware/appraiser.key').replace(/^~(?=\/)/, homedir()))
const die = (m) => { console.error(`✗ ${m}`); process.exit(1) }

if (cmd === 'keygen') {
  if (existsSync(keyPath)) die(`${keyPath} already exists; refusing to overwrite`)
  if (keyPath.startsWith(process.cwd() + '/')) die('keep the key outside the repository')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 })
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  chmodSync(keyPath, 0o600)
  console.log(`Private key written to ${keyPath} (mode 600). Public key for appraisers[]:`)
  process.stdout.write(publicKey.export({ type: 'spki', format: 'pem' }).toString())
} else if (cmd === 'sign') {
  for (const k of ['doc', 'value', 'valuer', 'method', 'asset', 'currency']) if (!v[k]) die(`--${k} required`)
  if (!/^[1-9][0-9]{0,77}$/.test(v.value)) die('--value must be a positive integer in quote atomic units')
  const key = createPrivateKey(readFileSync(keyPath))
  if (key.asymmetricKeyType !== 'ed25519') die('key must be Ed25519')
  const doc = resolve(v.doc), file = readFileSync(doc)
  // Field order must match the schema in lib/agentic/appraisal/report.ts.
  const fields = { assetId: v.asset, valuePerUnit: v.value, currency: v.currency,
    valuationDate: Number(v.date ?? Math.floor(Date.now() / 1000)), valuer: v.valuer, method: v.method,
    documentRef: basename(doc) }
  const sha256 = `0x${createHash('sha256').update(file).digest('hex')}`
  const signature = sign(null, Buffer.from(`${JSON.stringify(fields)}\n${sha256}`), key).toString('hex')
  const out = resolve(v.out ?? resolve(dirname(doc), 'report.json'))
  if (dirname(out) !== dirname(doc)) die('report.json must sit next to the document (documentRef is resolved from it)')
  writeFileSync(out, JSON.stringify({ ...fields, sha256, signature }, null, 2) + '\n')
  console.log(`Signed report written to ${out}`)
  console.log(`Public key (must match appraisers[]):\n${createPublicKey(key).export({ type: 'spki', format: 'pem' })}`)
} else {
  die('usage: sign-appraisal.mjs keygen [--key path] | sign --doc … --value … --valuer … --method … --asset … --currency … [--date] [--key] [--out]')
}
