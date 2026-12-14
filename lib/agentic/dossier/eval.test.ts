import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect, vi } from 'vitest'
import { evaluate } from '../../../evals/agentic/dossier/evaluate'
it('runs the golden fixture eval with network forbidden',async()=>{
  const fetch=vi.fn(()=>{throw Error('Network forbidden')});vi.stubGlobal('fetch',fetch)
  try {
    const report=await evaluate('fixture')
    expect(report.cases).toBe(12);expect(report.passed).toBe(12)
    expect(report.assets.find(a=>a.id==='rh-gold-lookalike')).toMatchObject({ pass:true, issues:expect.arrayContaining([expect.objectContaining({code:'token_identity_mismatch',blocking:true})]) })
    expect(report.statedWrong).toBe(0);expect(report.costMicrousd).toBe(0)
    expect(report.secondRunCacheHit).toBeNull();expect(fetch).not.toHaveBeenCalled()
  }finally{vi.unstubAllGlobals()}
})
it('rejects unapproved live eval before network',async()=>{await expect(evaluate('live')).rejects.toThrow('live_approval_required')})
it('replays recorded extractions offline with live expectations and identity blocking',async()=>{
  const fetch=vi.fn(()=>{throw Error('Network forbidden')});vi.stubGlobal('fetch',fetch)
  try {
    const report=await evaluate('recorded',false,'evals/agentic/dossier/recorded/2026-12-10-claude-opus-5-5-subscription')
    expect(report).toMatchObject({cases:11,passed:11,statedWrong:0,rejectedQuotes:0,costMicrousd:0,secondRunCacheHit:null})
    expect(report.assets.find(a=>a.id==='paxg-injection')?.scores?.redemption).toBe(true)
    expect(report.assets.find(a=>a.id==='usdy')?.scores?.jurisdiction).toBe(true)
    expect(report.assets.find(a=>a.id==='usdy')?.output?.jurisdiction.citations).toContainEqual(expect.objectContaining({quote:'Issuer Domicile\nUnited States',validationRule:'complete_row'}))
    expect(report.assets.find(a=>a.id==='rh-gold-lookalike')?.issues).toHaveLength(3)
    expect(fetch).not.toHaveBeenCalled()
  }finally{vi.unstubAllGlobals()}
})
it('fails recorded cases for missing or malformed files without fixture fallback',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os');const {join}=await import('node:path')
  const dir=await mkdtemp(join(tmpdir(),'dossier-recorded-'))
  try {
    await writeFile(join(dir,'paxg.json'),'{}')
    const report=await evaluate('recorded',false,dir)
    expect(report.passed).toBe(0);expect(report.assets).toHaveLength(11)
    expect(report.assets.every(a=>'error' in a)).toBe(true)
    await expect(evaluate('recorded')).rejects.toThrow('recorded_directory_required')
  }finally{await rm(dir,{recursive:true,force:true})}
})
