"""Offline, locations-only scan; never persists source blobs or scanner match values.

Excludes env/key paths before reading blobs. Scans unique historical text blobs
from locally available refs using default Gitleaks rules, not repo allowlists.
"""
import bisect
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess

ROOT = Path.cwd()
OUT = ROOT / 'docs/developers/audits/2026-12-self-audit/platform-secret-locations.json'
ENV = {k: os.environ[k] for k in ('PATH', 'HOME', 'TMPDIR') if k in os.environ}

def git(*args, data=None):
    return subprocess.check_output(['git', *args], input=data, env=ENV, stderr=subprocess.DEVNULL)

def excluded(path):
    p = PurePosixPath(path)
    return (any(x.startswith('.env') for x in p.parts)
            or p.suffix.lower() in {'.pem', '.key', '.p12', '.pfx', '.keystore'}
            or bool(re.search(r'(?:keypair|private[-_]?key|id_rsa|id_ed25519)', p.name, re.I)))

objects = {}
excluded_paths = set()
for row in git('rev-list', '--objects', '--all').decode().splitlines():
    oid, sep, path = row.partition(' ')
    if not sep:
        continue
    if excluded(path):
        excluded_paths.add(path)
    else:
        objects[oid] = path

metadata = git('cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)',
               data=('\n'.join(objects) + '\n').encode()).decode().splitlines()
findings = []
stats = {'commits': int(git('rev-list', '--count', '--all')), 'text_blobs_scanned': 0,
         'binary_blobs_skipped': 0, 'oversize_blobs_skipped': 0, 'bytes_scanned': 0}
chunks, starts, refs, lines, size = [], [], [], 1, 0

def flush():
    global chunks, starts, refs, lines, size
    if not chunks:
        return
    result = subprocess.run([shutil.which('gitleaks'), 'stdin', '--redact=100',
        '--no-banner', '--ignore-gitleaks-allow', '--gitleaks-ignore-path=/dev/null',
        '--report-format=json', '--report-path=-'], input=b''.join(chunks),
        env=ENV, cwd='/private/tmp', stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode not in (0, 1):
        raise RuntimeError('Gitleaks failed; raw output suppressed')
    for hit in json.loads(result.stdout or b'[]'):
        index = bisect.bisect_right(starts, hit['StartLine']) - 1
        oid, path = refs[index]
        findings.append({'path': path, 'line': hit['StartLine'] - starts[index] + 1,
                         'rule': hit['RuleID'], '_oid': oid})
    chunks, starts, refs, lines, size = [], [], [], 1, 0

batch = subprocess.Popen(['git', 'cat-file', '--batch'], stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ENV)
for entry in metadata:
    oid, kind, length = entry.split()
    if kind != 'blob':
        continue
    if int(length) > 5_000_000:
        stats['oversize_blobs_skipped'] += 1
        continue
    batch.stdin.write((oid + '\n').encode()); batch.stdin.flush()
    header = batch.stdout.readline().split()
    blob = batch.stdout.read(int(header[2])); batch.stdout.read(1)
    if b'\0' in blob:
        stats['binary_blobs_skipped'] += 1
        continue
    starts.append(lines); refs.append((oid, objects[oid]))
    chunk = blob + b'\n\n'
    chunks.append(chunk); lines += chunk.count(b'\n'); size += len(chunk)
    stats['text_blobs_scanned'] += 1; stats['bytes_scanned'] += len(blob)
    if size >= 8_000_000:
        flush()
batch.stdin.close(); batch.wait()
flush()
commits = {}
for hit in findings:
    oid = hit.pop('_oid')
    if oid not in commits:
        commits[oid] = git('log', '--all', '--format=%H', '-1', '--find-object=' + oid).decode().strip()
    hit['commit_touching_blob'] = commits[oid]
report = {'scope': 'unique text blobs reachable from all local refs; representative object paths',
          'excluded_sensitive_paths': sorted(excluded_paths), 'stats': stats,
          'candidate_locations': findings}
OUT.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({'stats': stats, 'candidate_locations': len(findings),
                  'excluded_sensitive_paths': len(excluded_paths)}))
