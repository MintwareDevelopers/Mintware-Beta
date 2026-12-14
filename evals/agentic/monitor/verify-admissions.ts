// Read-only reproduction of T5.1's private immutable verification. Build artifacts locally first.
import { readFile, writeFile } from 'node:fs/promises'
import { createPublicClient, http, keccak256, parseAbi, encodeAbiParameters, type Hex } from 'viem'
import { agenticChains, chainIds } from '../../../lib/agentic/chains'
const artifact = JSON.parse(await readFile('contracts-v4/out/MintwareMarketEngine.sol/MintwareMarketEngine.json', 'utf8'))
const core = JSON.parse(await readFile('contracts-v4/out/MintwareMarketEngineCore.sol/MintwareMarketEngineCore.json', 'utf8'))
const bandId = core.ast.nodes.find((n: { name: string }) => n.name === 'MintwareMarketEngineCore').nodes.find((n: { name: string }) => n.name === 'maxSpotMarkDeviationBps').id
const refs = artifact.deployedBytecode.immutableReferences as Record<string, { start: number; length: number }[]>
const mask = (code: string) => { const bytes = code.slice(2).split(''); for (const r of Object.values(refs).flat()) bytes.fill('0', r.start * 2, (r.start + r.length) * 2); return bytes.join('') }
const evidence = []
for (const chainId of [chainIds.baseSepolia, chainIds.robinhoodTestnet]) {
  const chain = agenticChains[chainId], client = createPublicClient({ transport: http(process.env[chain.rpcEnvVar] || chain.rpcUrl, { retryCount: 0, timeout: 15000 }) })
  if (await client.getChainId() !== chainId) throw Error('chain_mismatch')
  const blockNumber = await client.getBlockNumber(), engine = chain.marketTrust!.engine
  const code = (await client.getCode({ address: engine, blockNumber }))!
  if (!chain.marketTrust!.codeHashes.includes(keccak256(code))) throw Error('runtime_not_admitted')
  const template = artifact.deployedBytecode.object as Hex
  let executable = code
  if (code.length > template.length) {
    const metadataBytes = Number.parseInt(code.slice(-4), 16) + 2
    if (code.length - metadataBytes * 2 !== template.length || code.slice(template.length, template.length + 2) !== 'a2') throw Error('metadata_mismatch')
    executable = code.slice(0, template.length) as Hex
  }
  if (mask(executable) !== mask(template)) throw Error('executable_mismatch')
  const values = refs[bandId].map(r => BigInt('0x' + code.slice(2 + r.start * 2, 2 + (r.start + r.length) * 2)))
  if (new Set(values).size !== 1 || values[0] <= 0n || values[0] > 10000n) throw Error('band_mismatch')
  const abi = parseAbi(['function poolKey() view returns (address,address,uint24,int24,address)', 'function poolManager() view returns (address)'])
  const key = await client.readContract({ address: engine, abi, functionName: 'poolKey', blockNumber })
  const manager = await client.readContract({ address: engine, abi, functionName: 'poolManager', blockNumber })
  evidence.push({ chainId, blockNumber: String(blockNumber), engine, codeHash: keccak256(code), bandBps: Number(values[0]), poolKey: key, tokens: [key[0].toLowerCase(), key[1].toLowerCase()], manager: manager.toLowerCase(),
    poolId: keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key)),
    verification: 'Admitted full runtime hash; executable matches compiler template after masking AST immutable offsets; all band offsets agree. Pool binding read at the same block.' })
}
await writeFile('evals/agentic/monitor/admission-verification.json', JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify(evidence, null, 2))
