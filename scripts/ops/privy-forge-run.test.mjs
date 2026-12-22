import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, getContractAddress, parseAbi, zeroAddress } from 'viem'

const mock = vi.hoisted(() => ({ files: new Map(), pub: {}, sign: vi.fn(), account: vi.fn(), spawn: vi.fn(), recover: vi.fn() }))
vi.mock('node:fs', () => ({
  mkdirSync: vi.fn(), closeSync: vi.fn(),
  openSync: (p) => { if (mock.files.has(p)) throw Error('exists'); mock.files.set(p, ''); return 1 },
  writeFileSync: (p, data) => mock.files.set(p, data),
  readFileSync: p => { if (!mock.files.has(p)) throw Error(`missing ${p}`); return mock.files.get(p) },
  renameSync: (a, b) => { mock.files.set(b, mock.files.get(a)); mock.files.delete(a) },
  unlinkSync: p => mock.files.delete(p),
}))
vi.mock('node:child_process', () => ({ spawnSync: (...args) => mock.spawn(...args) }))
vi.mock('viem', async original => ({ ...await original(), createPublicClient: () => mock.pub, recoverTransactionAddress: (...args) => mock.recover(...args) }))
vi.mock('@privy-io/server-auth', () => ({ PrivyClient: class {} }))
vi.mock('@privy-io/server-auth/viem', () => ({ createViemAccount: (...args) => mock.account(...args) }))
import { checkPreRunFunding, createForgeRun } from './privy-forge-run.mjs'

const owner = '0x1111111111111111111111111111111111111111'
let latest, pending, transactions
beforeEach(() => {
  vi.restoreAllMocks(); vi.clearAllMocks(); mock.files.clear(); latest = 7; pending = 7
  process.env.GATEWAY_ORACLE_PRIVY_ADDRESS = owner
  process.env.GATEWAY_ORACLE_PRIVY_WALLET_ID = 'test-id'
  process.env.PRIVY_APP_ID = 'test-id'; process.env.PRIVY_APP_SECRET = 'test-secret'
  delete process.env.LAUNCH_REHEARSAL_RPC
  const predicted = getContractAddress({ from: owner, nonce: 7n })
  transactions = [{ transactionType: 'CREATE', contractName: 'Engine', contractAddress: predicted,
    transaction: { from: owner, chainId: 84532, nonce: 7, gas: '100000', input: '0x6000', value: '0x0' } }]
  mock.pub = {
    getChainId: vi.fn(async () => 84532),
    getTransactionCount: vi.fn(async ({ blockTag }) => blockTag === 'pending' ? pending : latest),
    estimateFeesPerGas: vi.fn(async () => ({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n })),
    getBalance: vi.fn(async () => 10n ** 18n), estimateGas: vi.fn(async () => 100000n),
    sendRawTransaction: vi.fn(async () => '0xhash'),
    waitForTransactionReceipt: vi.fn(async () => { latest++; pending++; return { status: 'success', blockNumber: 123n, contractAddress: predicted } }),
    getCode: vi.fn(async () => '0x6000'),
  }
  mock.recover.mockResolvedValue(owner)
  mock.sign.mockResolvedValue('0x1234'); mock.account.mockResolvedValue({ address: owner, signTransaction: mock.sign })
  mock.spawn.mockImplementation((_, args) => {
    mock.files.set('/tmp/path with spaces/dry-run/run.json', JSON.stringify({ transactions }))
    mock.files.set(args[3], `  engine ${predicted}\n  LAUNCH_OK\nTransactions saved to: /tmp/path with spaces/dry-run/run.json\n`)
    return { status: 0 }
  })
})
const start = broadcast => createForgeRun({ chainId: 84532, prefix: 'GATEWAY_ORACLE', label: 'test', broadcast })
const plan = r => r.simulate('contracts-v4/script/RedeployCurrentEngine.s.sol:RedeployCurrentEngine', { MARKET_KEYLESS: 'true' })
const state = r => JSON.parse(mock.files.get(r.log))
const mintAbi = parseAbi(['function mint(address to, uint256 amount)', 'event Transfer(address indexed from, address indexed to, uint256 value)'])
const required = 50n * 10n ** 18n + 1n
const fixtureFunding = [{ label: 'new RWA fixture', createdByPlan: 'property', requiredRaw: required }]
function addMint(amount = required, recipient = owner) {
  const token = transactions[0].contractAddress
  transactions.push({ transactionType: 'CALL', contractName: 'OwnedIssuerToken', function: 'mint(address,uint256)',
    transaction: { from: owner, chainId: 84532, nonce: 8, gas: '80000', to: token, value: '0x0',
      input: encodeFunctionData({ abi: mintAbi, functionName: 'mint', args: [recipient, amount] }) } })
  return token
}
async function fixturePlan(r) {
  const p = await plan(r)
  p.said.property = transactions[0].contractAddress
  return p
}
describe('redeploy funding checks', () => {
  it('stops a pre-existing token shortfall before simulation', async () => {
    const r = await start(false)
    await expect(r.guard(async () => {
      checkPreRunFunding([{ label: 'test USDC', requiredRaw: 500000n, balanceRaw: 0n, shortfallRaw: 500000n }, ...fixtureFunding])
      await plan(r)
    })).rejects.toThrow(/token shortfall/)
    expect(mock.spawn).not.toHaveBeenCalled()
    expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('preserves the existing open-faucet exception', () => {
    expect(() => checkPreRunFunding([{ shortfallRaw: 100n, openFaucetInScript: true }])).not.toThrow()
  })
  it('does not count a plan-created token as a pre-run shortfall and accepts its simulated covering mint', async () => {
    const r = await start(false)
    addMint()
    await r.guard(async () => {
      checkPreRunFunding(fixtureFunding)
      await r.execute(await fixturePlan(r), undefined, fixtureFunding)
    })
    expect(state(r).dryRun).toBe(true)
    expect(state(r).createdFunding[0].token).toBe(transactions[0].contractAddress)
    expect(mock.pub.readContract).toBeUndefined()
    expect(mock.account).not.toHaveBeenCalled()
  })
  it.each(['missing mint', 'short mint', 'wrong recipient', 'wrong token', 'missing CREATE', 'mint before CREATE'])('stops a plan-created token with %s', async fault => {
    const r = await start(false)
    if (fault !== 'missing mint') addMint(fault === 'short mint' ? required - 1n : required, fault === 'wrong recipient' ? zeroAddress : owner)
    const p = await fixturePlan(r)
    if (fault === 'wrong token') p.steps[1].to = owner
    if (fault === 'missing CREATE') p.said.property = owner
    if (fault === 'mint before CREATE') p.steps.reverse()
    await expect(r.guard(() => r.execute(p, undefined, fixtureFunding))).rejects.toThrow(/missing CREATE or covering mint/)
    expect(mock.account).not.toHaveBeenCalled()
    expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('checks generated uint256 funding boundaries without Number rounding', async () => {
    const r = await start(false)
    addMint()
    const p = await fixturePlan(r)
    let amount = 123456789n
    for (let i = 0; i < 64; i++) {
      amount = (amount * 6364136223846793005n + 1442695040888963407n) % (2n ** 256n - 1n) + 1n
      const funding = [{ ...fixtureFunding[0], requiredRaw: amount }]
      for (const delta of [-1n, 0n, 1n]) {
        if (amount + delta >= 2n ** 256n) continue
        p.steps[1].input = encodeFunctionData({ abi: mintAbi, functionName: 'mint', args: [owner, amount + delta] })
        if (delta < 0n) await expect(r.execute(p, undefined, funding)).rejects.toThrow(/covering mint/)
        else await r.execute(p, undefined, funding)
      }
    }
    await r.guard(async () => {})
  })
  it.each(['valid', 'missing event', 'short event', 'wrong emitter', 'wrong recipient', 'short balance'])('verifies the on-chain mint before further steps: %s', async outcome => {
    const r = await start(true)
    const token = addMint()
    transactions.push({ transactionType: 'CALL', contractName: 'Engine', function: 'activate()',
      transaction: { from: owner, chainId: 84532, nonce: 9, gas: '80000', to: owner, input: '0x12345678', value: '0x0' } })
    mock.pub.readContract = vi.fn(async () => outcome === 'short balance' ? required - 1n : required)
    mock.pub.waitForTransactionReceipt.mockImplementation(async () => {
      latest++; pending++
      return { status: 'success', blockNumber: 123n, contractAddress: token,
        logs: outcome === 'missing event' ? [] : [{
          address: outcome === 'wrong emitter' ? owner : token,
          topics: encodeEventTopics({ abi: mintAbi, eventName: 'Transfer', args: { from: zeroAddress, to: outcome === 'wrong recipient' ? zeroAddress : owner } }),
          data: encodeAbiParameters([{ type: 'uint256' }], [outcome === 'short event' ? required - 1n : required]),
        }] }
    })
    const work = r.guard(async () => r.execute(await fixturePlan(r), undefined, fixtureFunding))
    if (outcome === 'valid') {
      await work
      expect(state(r).steps[1].funding.mintedRaw).toBe(String(required))
      expect(mock.pub.sendRawTransaction).toHaveBeenCalledTimes(3)
    } else {
      await expect(work).rejects.toThrow(/confirmed mint or seat balance/)
      expect(mock.pub.sendRawTransaction).toHaveBeenCalledTimes(2)
      await expect(start(true)).rejects.toThrow(/runner lock/)
    }
    expect(mock.pub.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: token, args: [owner], blockNumber: 123n }))
  })
})
describe('Privy Forge execution boundaries', () => {
  it('dry run simulates with --sender, passes no credentials/key/broadcast, and never signs', async () => {
    const r = await start(false)
    await r.guard(async () => r.execute(await plan(r)))
    const [command, args, options] = mock.spawn.mock.calls[0]
    expect(command).toBe('bash'); expect(args).toContain('--sender'); expect(args).toContain(owner)
    expect(args).not.toContain('--broadcast'); expect(args).not.toContain('--private-key')
    expect(options.env.PRIVY_APP_SECRET).toBeUndefined(); expect(options.env.DEPLOYER_PRIVATE_KEY).toBeUndefined()
    expect(mock.account).not.toHaveBeenCalled(); expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
    expect(state(r).dryRun).toBe(true)
  })
  it('estimates before signing, persists hash before sending, waits two confirmations and verifies', async () => {
    const r = await start(true)
    mock.pub.sendRawTransaction.mockImplementation(async () => {
      expect(state(r).steps[0].status).toBe('signed'); expect(state(r).steps[0].hash).toMatch(/^0x/)
    })
    const verify = vi.fn(async () => ({ right: true }))
    await r.guard(async () => r.execute(await plan(r), verify))
    expect(mock.pub.estimateGas.mock.invocationCallOrder[0]).toBeLessThan(mock.sign.mock.invocationCallOrder[0])
    expect(mock.pub.waitForTransactionReceipt).toHaveBeenCalledWith(expect.objectContaining({ confirmations: 2 }))
    expect(verify).toHaveBeenCalledOnce(); expect(state(r).verified.right).toBe(true)
  })
  it('sends consecutive steps serially and logs each receipt', async () => {
    transactions.push({ transactionType: 'CALL', contractName: 'Engine', function: 'activate()',
      transaction: { from: owner, chainId: 84532, nonce: 8, gas: '80000', input: '0x12345678',
        to: transactions[0].contractAddress, value: '0x0' } })
    const r = await start(true)
    await r.guard(async () => r.execute(await plan(r)))
    expect(mock.sign.mock.calls.map(([tx]) => tx.nonce)).toEqual([7, 8])
    expect(mock.pub.waitForTransactionReceipt).toHaveBeenCalledTimes(2)
    expect(state(r).steps.map(s => s.status)).toEqual(['success', 'success'])
  })
  it('rejects a successful CREATE receipt with no deployed code', async () => {
    mock.pub.getCode.mockResolvedValue('0x')
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/CREATE has no code/)
  })
  it('retains two confirmations on a local fork', async () => {
    process.env.LAUNCH_REHEARSAL_RPC = 'http://127.0.0.1:8545'
    const r = await start(true); await r.guard(async () => r.execute(await plan(r)))
    expect(mock.pub.waitForTransactionReceipt).toHaveBeenCalledWith(expect.objectContaining({ confirmations: 2 }))
  })
  it('refuses a mismatched Privy wallet ID before sending its signed transaction', async () => {
    mock.recover.mockResolvedValue('0x2222222222222222222222222222222222222222')
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/different address/)
    expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
    expect(state(r).steps[0].hash).toMatch(/^0x/)
  })
  it('requires the seat wallet ID and app credentials even in a dry run', async () => {
    delete process.env.PRIVY_APP_SECRET
    await expect(start(false)).rejects.toThrow(/Privy credentials missing for GATEWAY_ORACLE/)
    expect(mock.pub.getChainId).not.toHaveBeenCalled()
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('rejects a wrong RPC chain before simulation', async () => {
    mock.pub.getChainId.mockResolvedValue(1)
    await expect(start(true)).rejects.toThrow(/RPC chain.*Don't run it again/s)
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('rejects an in-flight seat before simulation', async () => {
    pending = 8; await expect(start(true)).rejects.toThrow(/in flight/)
    expect(mock.spawn).not.toHaveBeenCalled()
  })
  it('rejects insufficient aggregate fees before Privy', async () => {
    mock.pub.getBalance.mockResolvedValue(1n)
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/gas shortfall/)
    expect(mock.account).not.toHaveBeenCalled()
  })
  it('rejects a stale nonce after simulation', async () => {
    const r = await start(true)
    await expect(r.guard(async () => { const p = await plan(r); latest++; pending++; await r.execute(p) })).rejects.toThrow(/nonce changed/)
    expect(mock.sign).not.toHaveBeenCalled()
  })
  it('checks the seat again after a slow signing request, before sending', async () => {
    mock.sign.mockImplementationOnce(async () => { pending++; return '0x1234' })
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/in flight/)
    expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('stops after a reverted receipt, saves failure and retains the seat lock', async () => {
    mock.pub.waitForTransactionReceipt.mockResolvedValue({ status: 'reverted', blockNumber: 123n })
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/reverted.*Don't run it again/s)
    expect(state(r).steps[0].status).toBe('reverted')
    await expect(start(true)).rejects.toThrow(/runner lock/)
  })
  it('does not overwrite an earlier step log when a second run starts in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234)
    mock.pub.sendRawTransaction.mockRejectedValue(Error('uncertain send'))
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/uncertain send/)
    await expect(start(true)).rejects.toThrow(/runner lock/)
    expect(state(r).steps[0].hash).toMatch(/^0x/)
    expect(state(r).error).toBe('uncertain send')
  })
  it('does not retry an uncertain send and retains its signed hash', async () => {
    mock.pub.sendRawTransaction.mockRejectedValue(Error('transport lost'))
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/transport lost.*Don't run it again/s)
    expect(mock.pub.sendRawTransaction).toHaveBeenCalledOnce()
    expect(state(r).steps[0]).toMatchObject({ status: 'signed', hash: expect.any(String) })
  })
  it('stops on receipt CREATE mismatch', async () => {
    mock.pub.waitForTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 123n, contractAddress: owner })
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/CREATE address mismatch/)
    expect(state(r).stopped).toBe(true)
  })
  it('includes the log path for read-back failure after successful sends', async () => {
    const r = await start(true)
    await expect(r.guard(async () => r.execute(await plan(r), async () => { throw Error('wrong guardian') }))).rejects.toThrow(r.log)
    expect(state(r).error).toBe('wrong guardian')
  })
})

describe('two-seat stock install', () => {
  const market = '0x2222222222222222222222222222222222222222'
  const startTwo = broadcast => createForgeRun({ chainId: 84532, prefix: 'GATEWAY_ORACLE', additionalPrefixes: ['RWA_ORACLE'], label: 'stock', broadcast })
  function twoSeats() {
    process.env.RWA_ORACLE_PRIVY_ADDRESS = market
    process.env.RWA_ORACLE_PRIVY_WALLET_ID = 'market-id'
    const counts = { [owner]: 7, [market]: 12 }
    mock.pub.getTransactionCount.mockImplementation(async ({ address }) => counts[address])
    transactions.splice(0, transactions.length,
      { transactionType:'CALL', transaction:{from:market,to:owner,nonce:12,chainId:84532,value:0,gas:80000,input:'0x12345678'} },
      { transactionType:'CALL', transaction:{from:owner,to:market,nonce:7,chainId:84532,value:0,gas:80000,input:'0x12345678'} },
      { transactionType:'CALL', transaction:{from:market,to:owner,nonce:13,chainId:84532,value:0,gas:80000,input:'0x12345678'} })
    let sender
    mock.account.mockImplementation(async ({address}) => ({signTransaction: async tx => {
      sender = address; mock.sign(tx); return '0x1234'
    }}))
    mock.recover.mockImplementation(async () => sender)
    mock.pub.waitForTransactionReceipt.mockImplementation(async () => {
      counts[sender]++; return {status:'success',blockNumber:123n}
    })
    return counts
  }
  it('validates independent nonces and signs the global simulation order with the right seats', async () => {
    twoSeats()
    const r = await startTwo(true)
    await r.guard(async () => r.execute(await plan(r)))
    expect(mock.sign.mock.calls.map(([tx])=>tx.nonce)).toEqual([12,7,13])
    expect(state(r).steps.map(s=>s.from)).toEqual([market,owner,market])
    expect(mock.account.mock.calls.map(([a])=>a.address)).toEqual([market,owner])
  })
  it('dry run checks both seats and never loads a signing account', async () => {
    twoSeats(); const r = await startTwo(false)
    await r.guard(async () => r.execute(await plan(r)))
    expect(state(r).plan.gasFunding).toHaveLength(2)
    expect(mock.account).not.toHaveBeenCalled()
    expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
  })
  it.each(['nonce','sender','gas'])('rejects second-seat %s failure before any signature', async fault => {
    twoSeats()
    if (fault === 'nonce') transactions[2].transaction.nonce++
    if (fault === 'sender') transactions[2].transaction.from = '0x3333333333333333333333333333333333333333'
    if (fault === 'gas') mock.pub.getBalance.mockImplementation(async ({address})=>address === market ? 1n : 10n**18n)
    const r = await startTwo(true)
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/nonce|sender|gas shortfall/)
    expect(mock.account).not.toHaveBeenCalled(); expect(mock.pub.sendRawTransaction).not.toHaveBeenCalled()
  })
  it('checks both nonces again before beginning sends', async () => {
    const counts = twoSeats(); const r = await startTwo(true)
    await expect(r.guard(async () => { const p=await plan(r); counts[market]++; await r.execute(p) })).rejects.toThrow(/nonce changed/)
    expect(mock.sign).not.toHaveBeenCalled()
  })
  it('rechecks the other seat gas funding before the first signature', async () => {
    twoSeats(); const r = await startTwo(true)
    await expect(r.guard(async () => {
      const p = await plan(r)
      mock.pub.getBalance.mockImplementation(async ({address}) => address === market ? 1n : 10n**18n)
      await r.execute(p)
    })).rejects.toThrow(/gas shortfall before first send/)
    expect(mock.sign).not.toHaveBeenCalled()
  })
  it('retains both locks after an uncertain send', async () => {
    twoSeats(); const r = await startTwo(true)
    mock.pub.sendRawTransaction.mockRejectedValue(Error('uncertain send'))
    await expect(r.guard(async () => r.execute(await plan(r)))).rejects.toThrow(/uncertain send/)
    await expect(startTwo(true)).rejects.toThrow(/runner lock/)
    await expect(createForgeRun({chainId:84532,prefix:'RWA_ORACLE',label:'other'})).rejects.toThrow(/runner lock/)
  })
  it('does not remove somebody else’s lock when the second seat is already locked', async () => {
    twoSeats(); const r = await createForgeRun({chainId:84532,prefix:'RWA_ORACLE',label:'other'})
    await expect(startTwo(false)).rejects.toThrow(/runner lock/)
    const single = await start(false); await single.guard(async()=>{})
    await expect(createForgeRun({chainId:84532,prefix:'RWA_ORACLE',label:'another'})).rejects.toThrow(/runner lock/)
    await r.guard(async()=>{})
  })
})
