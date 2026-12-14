#!/usr/bin/env python3
"""Optional Gitleaks history scan. Excludes .env* paths BEFORE blob reads.

Scans source/config extensions only; output is file/line/rule/commit, never values.
Requires an already installed official Gitleaks with the `dir` subcommand.
"""
import json, os, pathlib, shutil, subprocess, tempfile
root=pathlib.Path(__file__).resolve().parents[3]
os.chdir(root)
out=root/'docs/agentic/audit/evidence/app/gitleaks.json'
out.parent.mkdir(parents=True,exist_ok=True)
binary=shutil.which('gitleaks')
if not binary:
    out.write_text(json.dumps({'status':'not run','reason':'gitleaks absent PATH; no dependency installation permitted'})+'\n')
    raise SystemExit('Gitleaks not run: absent PATH')
# No environment credentials passed to scanner or git.
env={k:os.environ[k] for k in ('PATH','HOME','TMPDIR') if k in os.environ}
allowed={'.ts','.tsx','.js','.jsx','.mjs','.cjs','.sol','.json','.yaml','.yml','.toml','.sql','.py','.sh','.rs','.md'}
ref=os.environ.get('T32_AUDIT_REF','agentic-internal-audit-1')
resolved=subprocess.check_output(['git','rev-parse','--verify',ref+'^{commit}'],env=env,text=True).strip()
commits=subprocess.check_output(['git','rev-list',resolved],env=env,text=True).splitlines()
findings=[]; scanned=0; skipped=0; references={}
with tempfile.TemporaryDirectory(prefix='t32-gitleaks-') as temp:
    base=pathlib.Path(temp)
    source=base/'source';source.mkdir()
    for commit in commits:
        tree=subprocess.check_output(['git','ls-tree','-rz','--full-tree',commit],env=env)
        for entry in tree.split(b'\0'):
            if not entry:continue
            metadata,path_bytes=entry.split(b'\t',1)
            mode,kind,oid=metadata.split()
            path=pathlib.PurePosixPath(path_bytes.decode('utf-8','surrogateescape'))
            # Reject env components, symlinks and submodules without opening their content.
            if kind!=b'blob' or mode not in (b'100644',b'100755') or any(p.startswith('.env') for p in path.parts) or path.suffix not in allowed:
                skipped+=1;continue
            key=oid.decode()+path.suffix
            if key not in references:
                # Flatten paths and deduplicate blobs; no historical config is executed.
                (source/key).write_bytes(subprocess.check_output(['git','cat-file','blob',oid.decode()],env=env))
                references[key]=[]
                scanned+=1
            references[key].append((str(path),commit))
    raw=base/'raw.json'
    result=subprocess.run([binary,'dir',str(source),'--redact=100','--report-format=json','--report-path',str(raw),'--exit-code=2','--no-banner'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    if result.returncode not in (0,2):
        raise SystemExit('Gitleaks execution failed; no raw output published')
    for hit in json.loads(raw.read_text()) if raw.exists() else []:
        key=pathlib.Path(hit['File']).name
        for path,commit in references[key]:
            findings.append({'file':path,'line':hit['StartLine'],'rule':hit['RuleID'],'commit':commit})
out.write_text(json.dumps({'status':'ran','ref':resolved,'scope':'ref reachable history, allowlisted source/config extensions; .env* excluded before blob reads','commits':len(commits),'blobs_scanned':scanned,'paths_skipped':skipped,'findings':findings},indent=2)+'\n')
print(json.dumps({'status':'ran','commits':len(commits),'findings':len(findings)}))
raise SystemExit(1 if findings else 0)
