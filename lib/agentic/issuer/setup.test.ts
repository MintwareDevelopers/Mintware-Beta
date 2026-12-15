import { expect, it, vi } from 'vitest'
import { encodeAbiParameters, type Address, type PublicClient } from 'viem'
import { checkIssuerAsset, issuerDeployment } from './setup'
import { issuerAdmissions } from './admissions'
import { admissionFixture } from './fixtures'
const issuer = `0x${'1'.repeat(40)}` as Address

const boolean = (value: boolean) => encodeAbiParameters([{type:'bool'}],[value])
async function setup() {
  const {admission} = await admissionFixture()
  const client = {
    getChainId:vi.fn(async()=>84532), getBlockNumber:vi.fn(async()=>10n), getCode:vi.fn(async()=> '0x1234'),
    readContract:vi.fn(async ({functionName}:{functionName:string})=> functionName === 'decimals' ? 6 : 'Token'),
    call:vi.fn(async ({data}:{data:string})=>({data:data === admission.adminSelector ? encodeAbiParameters([{type:'address'}],[issuer]) : boolean([admission.constructor[5].verifiedSelector,admission.constructor[5].transferSelector].includes(data.slice(0,10)))})),
  }
  const read = () => checkIssuerAsset(client as unknown as PublicClient, admission.underlying, issuer, admission)
  return {admission, client, read}
}
it('passes every reviewed check, pins reads, and builds async constructor arguments and policy notice', async () => {
  const {admission, client, read} = await setup(); const report = await read()
  expect(report.passed).toBe(true)
  expect(report.checks.map(c=>c.id).sort()).toEqual(['code','powers','admin','metadata','rebase','pause','freeze','verified','transfer'].sort())
  for (const spy of [client.getCode,client.call,client.readContract]) for (const [args] of spy.mock.calls) expect(args).toMatchObject({blockNumber:10n})
  const tx = issuerDeployment(admission, report, issuer, {noticeHours:'72',feeSink:`0x${'5'.repeat(40)}`})
  expect(tx.args).toEqual([admission.underlying,issuer,admission.constructor[2],admission.constructor[3],false,{...admission.constructor[5],feeSink:`0x${'5'.repeat(40)}`},1])
  expect(tx.noticeSeconds).toBe(259200); expect(tx.chainId).toBe(84532); expect(tx.data.length).toBeGreaterThan(1000)
})
it.each(['code','powers','admin','metadata','rebase','pause','freeze','verified','transfer'])('refuses a failing %s check', async id => {
  const {admission, client, read} = await setup()
  if(id==='code') client.getCode.mockResolvedValue('0x')
  else if(id==='powers') client.getCode.mockResolvedValue('0x9999')
  else if(id==='metadata') client.readContract.mockRejectedValue(Error('offline'))
  else {
    const selector = ({admin:admission.adminSelector,rebase:admission.constructor[5].rebaseSelector,pause:admission.constructor[2],freeze:admission.constructor[3],verified:admission.constructor[5].verifiedSelector,transfer:admission.constructor[5].transferSelector} as Record<string,string>)[id]
    const original = client.call.getMockImplementation()!
    client.call.mockImplementation(async args => args.data.startsWith(selector) ? {data:id === 'admin' ? encodeAbiParameters([{type:'address'}],[`0x${'2'.repeat(40)}`]) : boolean(!['verified','transfer'].includes(id))} : original(args))
  }
  const report = await read()
  expect(report.passed).toBe(false); expect(report.checks.find(c=>c.id===id)?.pass).toBe(false)
  expect(()=>issuerDeployment(admission,report,issuer,{noticeHours:'48',feeSink:issuer})).toThrow()
})
it('refuses unknown admissions, wrong chains, unavailable reads and malformed booleans', async () => {
  const {admission, client, read} = await setup()
  expect((await checkIssuerAsset(client as unknown as PublicClient,admission.underlying,issuer)).passed).toBe(false)
  client.getChainId.mockResolvedValueOnce(1); await expect(read()).rejects.toThrow('Base Sepolia')
  client.call.mockRejectedValueOnce(Error('offline')); expect((await read()).passed).toBe(false)
  client.call.mockResolvedValue({data:encodeAbiParameters([{type:'uint256'}],[2n])}); expect((await read()).passed).toBe(false)
})
it('refuses wallet changes, invalid terms and unsuitable Template C evidence', async () => {
  const {admission, read} = await setup(); const report = await read()
  for (const noticeHours of ['0','-1','1.5','Infinity','999999999999999999999']) expect(()=>issuerDeployment(admission,report,issuer,{noticeHours,feeSink:issuer})).toThrow('Notice')
  expect(()=>issuerDeployment(admission,report,issuer,{noticeHours:'48',feeSink:'0x'+'0'.repeat(40)})).toThrow('fee sink')
  expect(()=>issuerDeployment(admission,report,`0x${'2'.repeat(40)}`,{noticeHours:'48',feeSink:issuer})).toThrow('wallet')
  for(const field of ['expectedNonRebasing','issuerCommitment','holdingRestricted'] as const) {
    const {fixture} = await admissionFixture(); fixture.evidence.wrapper![field].value = field === 'holdingRestricted'
    expect(()=>issuerAdmissions([{runtimeCodeHash:admission.runtimeCodeHash,adminSelector:admission.adminSelector,reviewedNonUpgradeable:true,evidence:fixture.evidence.wrapper,sources:fixture.evidence.sources}])).toThrow()
  }
  expect(issuerAdmissions()).toEqual([])
})
