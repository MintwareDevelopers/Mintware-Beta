import { generateKeyPairSync, sign } from 'node:crypto'
import { sha256 } from '@/lib/agentic/sources'
import { labels, navSource, reportBody, reviewFingerprint, type NavReport } from '@/lib/agentic/nav/report'
import { snapshot } from '../appraisal/fixtures'
import type { NavPolicy } from '@/lib/agentic/nav/policy'
import { policy as appraisalPolicy } from '@/lib/agentic/appraisal/policy'
import type { Backing } from '@/lib/agentic/nav/check'
const { privateKey: key, publicKey } = generateKeyPairSync('ed25519')
/** Fictional administrator; reviewed market policy, not a report-controlled tolerance. */
export const fixturePolicy: NavPolicy = {
  assetId: appraisalPolicy.assetId, currency: appraisalPolicy.currency,
  administrator: 'Fixture administrator', signer: 'Fixture administrator signer', publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  cadenceSecs: 604800, deviationBps: 500, wrapper: '0x1111111111111111111111111111111111111140',
}

export const signNavFixture = (input: NavReport) => sign(null, Buffer.from(reportBody(input)), key).toString('hex')
export async function navFixture(changes: Partial<NavReport> = {}) {
  const s = snapshot()
  const values = { assetId: fixturePolicy.assetId, asOf: s.timestamp, navPerUnit: '100000000', totalNav: '1000000000', units: '10000000000000000000', currency: 'USDC', administrator: fixturePolicy.administrator, signer: fixturePolicy.signer, methodNotes: 'Synthetic NAV only', ...changes }
  const bytes = Buffer.from(labels.map(label => `${label},${values[label]}`).join('\n'))
  const input: NavReport = { ...values, sourceHash: sha256(bytes), signature: '0'.repeat(128) }
  input.signature = sign(null, Buffer.from(reportBody(input)), key).toString('hex')
  const meta = { sourceId: 'nav-fixture', url: 'https://evidence.invalid/nav.csv', fetchedAt: new Date(s.timestamp * 1000).toISOString() }
  const source = await navSource(bytes, 'csv', meta)
  const approval = { fingerprint: reviewFingerprint(input, source), reviewer: 'Fixture human reviewer', approvedAt: s.timestamp }
  const backing: Backing = { wrapper: fixturePolicy.wrapper, asset: fixturePolicy.wrapper, block: s.block, blockHash: s.blockHash, decimals: 18, supply: values.units, backing: values.units }
  return { submission: { input, bytes, kind: 'csv' as const, meta, approval }, s, backing }
}
/** Minimal ruled-table PDF fixture; offsets computed from bytes, no generator dependency. */
export async function navPdfFixture() {
  const f = await navFixture()
  const commands = ['0.5 w']
  for (let i = 0; i <= labels.length; i++) commands.push(`40 ${750 - i * 30} m 560 ${750 - i * 30} l S`)
  for (const x of [40, 190, 560]) commands.push(`${x} 750 m ${x} ${750 - labels.length * 30} l S`)
  labels.forEach((label, i) => {
    const value = String(f.submission.input[label]).replace(/([\\()])/g, '\\$1')
    commands.push(`BT /F1 10 Tf 45 ${730 - i * 30} Td (${label}) Tj ET`, `BT /F1 10 Tf 195 ${730 - i * 30} Td (${value}) Tj ET`)
  })
  const stream = commands.join('\n')
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`]
  let pdf = '%PDF-1.4\n', offsets = [0]
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const bytes = Buffer.from(pdf)
  const input = { ...f.submission.input, sourceHash: sha256(bytes) }
  input.signature = sign(null, Buffer.from(reportBody(input)), key).toString('hex')
  const meta = { ...f.submission.meta, url: 'https://evidence.invalid/nav.pdf' }
  const source = await navSource(bytes, 'pdf', meta)
  const approval = { ...f.submission.approval, fingerprint: reviewFingerprint(input, source) }
  return { ...f, submission: { input, bytes, meta, approval, kind: 'pdf' as const } }
}
