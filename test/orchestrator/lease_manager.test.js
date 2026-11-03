'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { LeaseManager } = require('../../orchestrator/lease_manager');

function runChild(args) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let errorOutput = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errorOutput += chunk; });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve({ code, output, errorOutput }));
  });
  return { child, done };
}

test('mission lease prevents duplicate execution and becomes available after release', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-mission-lease-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const missionId = randomUUID();
  const modulePath = require.resolve('../../orchestrator/lease_manager');
  const ready = path.join(root, 'ready');
  const script = [
    'const fs=require("node:fs");',
    'const {LeaseManager}=require(' + JSON.stringify(modulePath) + ');',
    'const manager=new LeaseManager({stateDir:process.argv[1],globalConcurrency:1});',
    '(async()=>{const lease=await manager.acquireMission(process.argv[2]);fs.writeFileSync(process.argv[3],"ready");await new Promise(r=>setTimeout(r,250));await lease.release();})().catch(e=>{console.error(e);process.exitCode=1;});'
  ].join('');
  const child = runChild(['-e', script, root, missionId, ready]);
  t.after(() => { if (child.child.exitCode === null) child.child.kill('SIGKILL'); });
  const deadline = Date.now() + 3000;
  while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(ready), true, child.done);
  const second = new LeaseManager({ stateDir: root, globalConcurrency: 1 });
  await assert.rejects(second.acquireMission(missionId), /already active/);
  const childResult = await child.done;
  assert.equal(childResult.code, 0, childResult.errorOutput);
  const next = await second.acquireMission(missionId);
  await next.release();
});

test('worker leases serialize independent Node processes at the shared global limit', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-global-leases-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const eventFile = path.join(root, 'events.jsonl');
  const modulePath = require.resolve('../../orchestrator/lease_manager');
  const script = [
    'const fs=require("node:fs");',
    'const {LeaseManager}=require(' + JSON.stringify(modulePath) + ');',
    'const manager=new LeaseManager({stateDir:process.argv[1],globalConcurrency:1,pollMs:10,leaseMs:10000});',
    '(async()=>{const lease=await manager.acquireWorker();const start=Date.now();fs.appendFileSync(process.argv[2],JSON.stringify({event:"start",pid:process.pid,time:start})+"\\n");await new Promise(r=>setTimeout(r,140));const end=Date.now();fs.appendFileSync(process.argv[2],JSON.stringify({event:"end",pid:process.pid,time:end})+"\\n");await lease.release();})().catch(e=>{console.error(e);process.exitCode=1;});'
  ].join('');
  const children = [
    runChild(['-e', script, root, eventFile]),
    runChild(['-e', script, root, eventFile])
  ];
  const results = await Promise.all(children.map(child => child.done));
  assert.ok(results.every(result => result.code === 0), results.map(result => result.errorOutput).join('\n'));
  const events = fs.readFileSync(eventFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).sort((a, b) => a.time - b.time || (a.event === 'end' ? -1 : 1));
  let active = 0;
  let maxActive = 0;
  for (const event of events) {
    active += event.event === 'start' ? 1 : -1;
    maxActive = Math.max(maxActive, active);
  }
  assert.equal(maxActive, 1);
  assert.equal(events.length, 4);
});

test('provider worker leases enforce one shared cap across independent processes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-provider-leases-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const eventFile = path.join(root, 'provider-events.jsonl');
  const modulePath = require.resolve('../../orchestrator/lease_manager');
  const script = [
    'const fs=require("node:fs");',
    'const {LeaseManager}=require(' + JSON.stringify(modulePath) + ');',
    'const manager=new LeaseManager({stateDir:process.argv[1],globalConcurrency:3,pollMs:10,leaseMs:10000});',
    '(async()=>{const lease=await manager.acquireWorker(undefined,{providerId:"gateway-x",providerConcurrency:1});const start=Date.now();fs.appendFileSync(process.argv[2],JSON.stringify({event:"start",pid:process.pid,time:start})+"\\n");await new Promise(r=>setTimeout(r,100));const end=Date.now();fs.appendFileSync(process.argv[2],JSON.stringify({event:"end",pid:process.pid,time:end})+"\\n");await lease.release();})().catch(e=>{console.error(e);process.exitCode=1;});'
  ].join('');
  const children = [1, 2, 3].map(() => runChild(['-e', script, root, eventFile]));
  const results = await Promise.all(children.map(child => child.done));
  assert.ok(results.every(result => result.code === 0), results.map(result => result.errorOutput).join('\n'));
  const events = fs.readFileSync(eventFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const active = new Set();
  let maximum = 0;
  for (const event of events.sort((a, b) => a.time - b.time || (a.event === 'end' ? -1 : 1))) {
    if (event.event === 'start') active.add(event.pid);
    else active.delete(event.pid);
    maximum = Math.max(maximum, active.size);
  }
  assert.equal(maximum, 1);
  assert.equal(events.length, 6);
});

test('a provider cap cannot be changed while that provider has active workers', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-provider-limit-change-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const firstManager = new LeaseManager({ stateDir: root, globalConcurrency: 2, pollMs: 10 });
  const secondManager = new LeaseManager({ stateDir: root, globalConcurrency: 2, pollMs: 10 });
  const active = await firstManager.acquireWorker(undefined, { providerId: 'gateway-y', providerConcurrency: 1 });
  try {
    await assert.rejects(
      secondManager.acquireWorker(undefined, { providerId: 'gateway-y', providerConcurrency: 2 }),
      /active workers; wait for them to finish/
    );
  } finally {
    await active.release();
  }
  const changed = await secondManager.acquireWorker(undefined, { providerId: 'gateway-y', providerConcurrency: 2 });
  await changed.release();
});

test('live capacity snapshot includes shared provider slots without returning lease credentials', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-capacity-snapshot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new LeaseManager({ stateDir: root, globalConcurrency: 4 });
  const lease = await manager.acquireWorker(undefined, { providerId: 'gateway-test', providerConcurrency: 2 });
  try {
    const snapshot = await manager.snapshot();
    assert.equal(snapshot.globalConcurrency, 4);
    assert.equal(snapshot.activeWorkers, 1);
    assert.deepEqual(snapshot.providerSlots['gateway-test'], { active: 1, limit: 2 });
    assert.equal(snapshot.providerLimits['gateway-test'], 2);
    assert.doesNotMatch(JSON.stringify(snapshot), /token|secret|leaseId|pid/);
  } finally {
    await lease.release();
  }
});

test('shared project write leases serialize writers even when global worker slots allow overlap', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-workspace-leases-'));
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const eventFile = path.join(root, 'writers.jsonl');
  const modulePath = require.resolve('../../orchestrator/lease_manager');
  const script = [
    'const fs=require("node:fs");const path=require("node:path");',
    'const {LeaseManager}=require(' + JSON.stringify(modulePath) + ');',
    'const root=process.argv[1],workspace=process.argv[2],events=process.argv[3],id=process.argv[4];',
    'const manager=new LeaseManager({stateDir:root,globalConcurrency:2,pollMs:10,leaseMs:10000});',
    '(async()=>{const worker=await manager.acquireWorker();fs.writeFileSync(path.join(root,"ready-"+id),"");while(!fs.existsSync(path.join(root,"ready-a"))||!fs.existsSync(path.join(root,"ready-b")))await new Promise(r=>setTimeout(r,5));const write=await manager.acquireWorkspaceWrite(workspace);const start=Date.now();fs.appendFileSync(events,JSON.stringify({event:"start",time:start})+"\\n");await new Promise(r=>setTimeout(r,100));const end=Date.now();fs.appendFileSync(events,JSON.stringify({event:"end",time:end})+"\\n");await write.release();await worker.release();})().catch(e=>{console.error(e);process.exitCode=1;});'
  ].join('');
  const children = [
    runChild(['-e', script, root, workspace, eventFile, 'a']),
    runChild(['-e', script, root, workspace, eventFile, 'b'])
  ];
  const results = await Promise.all(children.map(child => child.done));
  assert.ok(results.every(result => result.code === 0), results.map(result => result.errorOutput).join('\n'));
  const events = fs.readFileSync(eventFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).sort((a, b) => a.time - b.time || (a.event === 'end' ? -1 : 1));
  let activeWriters = 0;
  let maxWriters = 0;
  for (const event of events) {
    activeWriters += event.event === 'start' ? 1 : -1;
    maxWriters = Math.max(maxWriters, activeWriters);
  }
  assert.equal(maxWriters, 1);
  assert.equal(events.length, 4);
});

test('a dead coordinator does not release its slot while an orphan worker child remains alive', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-orphan-worker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new LeaseManager({ stateDir: root, globalConcurrency: 1 });
  const leasePath = path.join(manager.root, 'worker-dead-orphan.json');
  fs.writeFileSync(leasePath, JSON.stringify({
    pid: 2147483647, host: os.hostname(), childPids: [process.pid], token: 'orphan'
  }));
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(leasePath, old, old);
  assert.equal(manager.leaseIsStale('worker-dead-orphan.json'), false);
  fs.writeFileSync(leasePath, JSON.stringify({
    pid: 2147483647, host: os.hostname(), childPids: [], token: 'orphan'
  }));
  fs.utimesSync(leasePath, old, old);
  assert.equal(manager.leaseIsStale('worker-dead-orphan.json'), true);
});

test('stale dead-process worker leases are reclaimed', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-stale-lease-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new LeaseManager({ stateDir: root, globalConcurrency: 1 });
  const stale = path.join(manager.root, 'worker-dead-old.json');
  fs.writeFileSync(stale, JSON.stringify({ pid: 2147483647, host: os.hostname(), token: 'stale' }));
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(stale, old, old);
  const lease = await manager.acquireWorker();
  assert.equal(fs.existsSync(stale), false);
  await lease.release();
});
