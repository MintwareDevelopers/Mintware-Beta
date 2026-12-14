#!/usr/bin/env node
// Strip secrets before importing any child-running legacy code. No dotenv or wallet provider.
delete process.env.DEPLOYER_PRIVATE_KEY
delete process.env.ANTHROPIC_API_KEY
process.env.AGENTIC_MONITOR_TENANT_ID=''
process.env.BASE_SEPOLIA_RPC_URL='https://base-sepolia-rpc.publicnode.com'
process.env.BASE_RPC_URL='https://base-rpc.publicnode.com'
process.env.ROBINHOOD_TESTNET_RPC_URL='https://rpc.testnet.chain.robinhood.com'
const args=process.argv.slice(2)
if(args.length===0 || args.length===2&&args[0]==='--report') {
  const {preflight,savePack}=await import('./golive-preflight')
  const pack=await preflight(args[1]);console.log(await savePack(pack))
  if(pack.errors.length)process.exitCode=1
} else if(args.length===1&&args[0]==='--rehearse') {
  const {rehearse}=await import('./golive-rehearse');const result=await rehearse();console.log(result.file)
  if(result.status!=='passed')process.exitCode=1
} else if(args.length===2&&args[0]==='--verify') {
  const {verify}=await import('./golive-verify');await verify(args[1])
} else throw Error('Usage: pnpm agentic:golive [--report signed-report.json | --rehearse | --verify receipts.json]; no broadcast option')
