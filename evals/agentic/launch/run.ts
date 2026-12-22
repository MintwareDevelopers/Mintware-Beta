import {landGoldenCases,landFacts,landRationale} from './land-note'
import {writeFile} from 'node:fs/promises'
import {goldenCases,facts,now,rationale} from './fixtures'
import {proposeLaunch} from '../../../lib/agentic/launch/propose'
import {launchFixtureProvider} from '../../../lib/agentic/modelGateway'
import {openingGoldenCases,openingRationale} from './opening'
async function main(){
 const cases=[]
 for(const c of [...goldenCases,...landGoldenCases]){const result=await proposeLaunch(c.dossier as typeof goldenCases[0]['dossier'],c.package.engineKind === 'owned_pool'?landFacts:facts,launchFixtureProvider({package:c.package,rationale:c.package.engineKind === 'owned_pool'?landRationale:rationale}),now);cases.push({name:c.name,passed:result.ok===(c.expected.length===0)&&c.expected.every(r=>result.reasons.includes(r)),reasons:result.reasons})}
 for(const c of openingGoldenCases){const result=await proposeLaunch(c.dossier as typeof goldenCases[0]['dossier'],c.facts,launchFixtureProvider({package:c.package,rationale:openingRationale}),now,'published','opening');cases.push({name:c.name,passed:result.ok===(c.expected.length===0)&&c.expected.every(r=>result.reasons.includes(r)),reasons:result.reasons})}
 const report={provider:'deterministic',costMicrousd:0,cases}
 console.log(JSON.stringify(report,null,2));if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(report,null,2)+'\n')
 if(cases.some(c=>!c.passed))process.exitCode=1
}
void main()
