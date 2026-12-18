// Offline claim checks. Loads only the explicitly named source/manifest files.
// No Vite/Next startup, dotenv, RPC, production service, or source mutation.
// Exit 1 means an expected truthful presentation assertion failed.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname, '../../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
function sourceModule(file, imports) {
  const js = ts.transpileModule(read(file), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const m = { exports: {} };
  const scopedRequire = (id) => {
    if (Object.hasOwn(imports, id)) return imports[id];
    if (id === 'react/jsx-runtime') return require(id);
    throw Error(`Unapproved import: ${id}`);
  };
  new Function('require', 'module', 'exports', js)(scopedRequire, m, m.exports);
  return m.exports;
}
const deployments = JSON.parse(read('config/deployments.json'));
let lending = 'unknown';
const { ProofMarkets } = sourceModule('components/site/ProofMarkets.tsx', {
  'next/link': ({ children, href, ...rest }) => React.createElement('a', { href, ...rest }, children),
  '@/components/earn/useEarn': {
    useMarkets: () => ({ state: 'ok', data: [{
      engineAddress: '0x0000000000000000000000000000000000000001',
      poolAddress: 'fixture', pairLabel: 'WBTC/USDC', chainId: 84532,
      navQuote: 100, lending,
    }] }),
    dollars: (x) => `$${x}`, marketHref: () => '/fixture',
  },
  '@/components/earn/ui': { TokenDot: () => null },
  '@/lib/chains/marketChains': { marketChain: () => null },
  '@/lib/earn/labels': { pairSymbols: () => ['WBTC', 'USDC'], tokenName: (x) => x },
});
const { CONTRACT_GROUPS } = sourceModule('components/docs/deployments.ts', {
  '@/config/deployments.json': deployments,
  '@/lib/chains/marketChains': { MARKET_CHAINS: {} },
  '@/lib/rwa/units': { RWA_STACK_CONTRACTS: [] },
});
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); }
}
check('Known Aave source is rendered', () => {
  lending = { venue: 'Aave', lentQuote: 100, ratePct: 1 };
  assert.match(renderToStaticMarkup(React.createElement(ProofMarkets)), /Fees and lending \(Aave\)/);
});
check('Unknown source is disclosed as unknown', () => {
  lending = 'unknown';
  const html = renderToStaticMarkup(React.createElement(ProofMarkets));
  assert.ok(/unknown|unavailable|could not|couldn.t/i.test(html), 'actual source label: Trading fees');
});
for (const name of ['MintwareMarketEngine', 'MintwareMarketEngine_Lending', 'ChainlinkUsdRatioMarketMark']) {
  check(`Current Base Sepolia reference includes ${name}`, () => {
    const record = deployments.testnet['base-sepolia'][name];
    assert.ok(record.address && record.status.startsWith('testnet'), 'fixture must be a recorded testnet deployment');
    const listed = CONTRACT_GROUPS.find((g) => g.chain === 'base-sepolia').contracts;
    assert.ok(listed.some((x) => x.name === name), 'record exists but actual documentation selector omits it');
  });
}
check('Pending deployment is not listed as installed', () => {
  assert.ok(!CONTRACT_GROUPS.some((g) => g.contracts.some((x) => x.name === 'MintwareWrappedMarket')));
});
check('Chainlink absence sentence agrees with manifest', () => {
  const prose = read('components/docs/ContractsDocs.tsx');
  assert.ok(!(deployments.testnet['base-sepolia'].ChainlinkUsdRatioMarketMark.address &&
    prose.includes('There is no current deployment entry for <code>ChainlinkUsdRatioMarketMark</code>')),
  'public prose says no entry; manifest contains an addressed, dated entry');
});
console.log(`Result: ${failed} failed truthful-presentation assertions (expected on audited commit).`);
process.exitCode = failed ? 1 : 0;
