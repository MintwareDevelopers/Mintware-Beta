import { readLaunchFacts } from '../../../lib/agentic/launch/facts'
import { chainIds } from '../../../lib/agentic/chains'
// Read-only; prints every configured token/feed observation at one RPC block.
void readLaunchFacts(chainIds.base).then(facts=>console.log(JSON.stringify(facts,null,2)))
