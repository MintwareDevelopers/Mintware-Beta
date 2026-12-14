import {it,expect,afterEach,vi} from 'vitest'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {storeLaunchArtifact,readLaunchArtifact,dossierDigest} from './artifact'
import {launchPackage,dossier,rationale} from '../../../evals/agentic/launch/fixtures'
let directory:string|undefined
afterEach(async()=>{vi.unstubAllEnvs();if(directory)await rm(directory,{recursive:true,force:true});directory=undefined})
it('stores/reloads an immutable package and rejects tampering',async()=>{
 directory=await mkdtemp(path.join(tmpdir(),'t3-launch-'));vi.stubEnv('AGENTIC_LAUNCH_ARTIFACT_DIR',directory)
 const artifact={tenantId:dossier.tenantId,assetId:dossier.assetId,assetVersion:1,dossierDigest:dossierDigest(dossier),proposal:{package:launchPackage,rationale}}
 const hash=await storeLaunchArtifact(artifact);expect(await readLaunchArtifact(hash)).toEqual(artifact)
 await writeFile(path.join(directory,`${hash}.json`),JSON.stringify({...artifact,proposal:{...artifact.proposal,rationale:'tampered'}}))
 await expect(readLaunchArtifact(hash)).rejects.toThrow('artifact_digest_mismatch')
})
it('rejects path traversal and unconfigured private storage',async()=>{
 await expect(readLaunchArtifact('../other')).rejects.toThrow('invalid_digest')
 vi.stubEnv('AGENTIC_LAUNCH_ARTIFACT_DIR','');await expect(readLaunchArtifact('a'.repeat(64))).rejects.toThrow('private_artifact_directory_required')
})
