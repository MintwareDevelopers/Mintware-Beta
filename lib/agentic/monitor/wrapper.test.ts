import { it, expect, vi } from 'vitest'
import { encodeAbiParameters, type Address, type PublicClient } from 'viem'
import { readWrapperState, wrapperChanges, type WrapperWatch } from './wrapper'
import { check } from './checks'
const address = (c:string) => `0x${c.repeat(40)}` as Address
export const watch: WrapperWatch = {wrapper:address('1'), underlying:address('2'), accounts:[address('3')], fromBlock:'5', assetId:'claim'}
export function mockWrapperClient() {
  const state: Record<string, unknown> = {underlying:watch.underlying,issuer:address('4'),totalSupply:100n,balanceOf:110n,pauseSelector:'0x5c975abb',freezeSelector:'0x12345678',verifiedSelector:'0x00000000',rebaseSelector:'0x00000000',freezeEnabled:false,pendingIssuer:address('0'),pendingIssuerEta:0n,approved:true,frozen:false}
  let paused = false
  const client = {
    readContract:vi.fn(async (args:{functionName:string}) => state[args.functionName]),
    call:vi.fn(async (args:{data:string}) => ({data:encodeAbiParameters([{type:'uint256'}],[args.data === state.pauseSelector && paused ? 1n : 0n])})),
    getContractEvents:vi.fn(async (_args: {fromBlock:bigint;toBlock:bigint}) => [] as {eventName:string}[]),
  }
  return {client:client as unknown as PublicClient, mocks:client, state, pause:() => {paused = true}}
}
it('pins backing, controls and every list-event page; reports surplus without claiming yield', async () => {
  const {client,mocks} = mockWrapperClient()
  const state = await readWrapperState(client,watch,10005n)
  expect(state.surplus).toBe('10'); expect(wrapperChanges(state)).toEqual([])
  for (const [args] of mocks.readContract.mock.calls) expect([4n,10005n]).toContain((args as {blockNumber?:bigint}).blockNumber)
  expect(mocks.getContractEvents.mock.calls.map(c => c[0]).filter(c => !('eventName' in c))).toMatchObject([{fromBlock:5n,toBlock:5004n},{fromBlock:5005n,toBlock:10004n},{fromBlock:10005n,toBlock:10005n}])
})
it('deficit, pause and issuer changes route to issuer/operator and investor notice', async () => {
  const {client,mocks,state,pause} = mockWrapperClient()
  state.balanceOf = 99n; pause(); state.approved = false
  mocks.getContractEvents.mockResolvedValue([{eventName:'ApprovalSet'},{eventName:'IssuerChanged'}])
  const wrapper = await readWrapperState(client,watch,10n)
  expect(wrapperChanges(wrapper)).toEqual(expect.arrayContaining(['wrapper_backing_deficit','underlying_paused','wrapper_operator_not_approved','wrapper_issuer_list_changed']))
  const findings = check({kind:'market_state',chainId:84532,blockNumber:'10',observedAt:10,subject:{type:'asset',id:watch.wrapper},values:{paused:wrapper.paused,activated:true,changes:wrapperChanges(wrapper),wrapper}})
  expect(findings[0].route).toEqual(['issuer','operator','investor_notice'])
})
it('unknown controls or missing event history are errors, never healthy snapshots', async () => {
  const {client,mocks,state} = mockWrapperClient()
  mocks.call.mockRejectedValueOnce(Error('control unavailable'))
  await expect(readWrapperState(client,watch,10n)).rejects.toThrow('control unavailable')
  mocks.getContractEvents.mockRejectedValueOnce(Error('missing logs'))
  await expect(readWrapperState(client,watch,10n)).rejects.toThrow('missing logs')
  state.underlying = address('9')
  await expect(readWrapperState(client,watch,10n)).rejects.toThrow('mismatch')
  await expect(readWrapperState(client,watch,1n)).rejects.toThrow('window')
})
it('monitor integrates wrapper findings and excludes a failed wrapper read from checked keys', async () => {
  const {readMonitor} = await import('./read')
  const {client,mocks,state} = mockWrapperClient()
  Object.assign(client,{getChainId:async () => 84532,getBlockNumber:async () => 10n,getBlock:async () => ({number:10n,timestamp:100n})})
  state.balanceOf = 99n
  const context = {assets:[],plans:[],findings:[],previous:{}}
  const result = await readMonitor(84532,context,{wrappers:[watch]},client)
  const finding = result.findings.find(f => f.subject.id === watch.wrapper)
  expect(finding?.values.changes).toContain('wrapper_backing_deficit')
  expect(finding?.route).toContain('issuer')
  mocks.getContractEvents.mockRejectedValue(Error('missing history'))
  const failed = await readMonitor(84532,context,{wrappers:[watch]},client)
  expect(failed.checked.some(k => k.includes(watch.wrapper))).toBe(false)
  expect(failed.errors.some(e => e.check.includes(watch.wrapper))).toBe(true)
})

it('wrapper custody freeze, delisting and silent rebases are critical', async () => {
  const {client,mocks,state} = mockWrapperClient()
  state.verifiedSelector = '0x11111111'
  mocks.call.mockImplementation(async args => ({data:encodeAbiParameters([{type:'uint256'}],[args.data.startsWith('0x12345678') ? 1n : 0n])}))
  mocks.readContract.mockImplementation(async (args) => args.functionName === 'balanceOf' && (args as {blockNumber?:bigint}).blockNumber === 4n ? 100n : state[args.functionName])
  const wrapper = await readWrapperState(client,watch,10n)
  expect(wrapper.backingRatioBps).toBe('11000')
  expect(wrapperChanges(wrapper)).toEqual(expect.arrayContaining(['underlying_frozen','wrapper_custody_delisted','underlying_rebase_detected']))
  expect(check({kind:'market_state',chainId:84532,blockNumber:'10',observedAt:10,subject:{type:'asset',id:watch.wrapper},values:{paused:false,activated:true,changes:wrapperChanges(wrapper),wrapper}})[0].severity).toBe('critical')
})
