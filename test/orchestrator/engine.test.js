'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OrchestrationEngine } = require('../../orchestrator/engine');

test('distributes the complete plan across compatible fake workers without external calls', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-engine-'));
  const bin = path.join(root, 'bin');
  const workspace = path.join(root, 'project');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'sample-project', scripts: { test: 'node test.js' } }));
  for (const name of ['codex', 'opencode', 'agy']) {
    const fakeProvider = path.join(bin, name);
    fs.writeFileSync(fakeProvider, `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('${name} fake 1.0'); process.exit(0); }\nconsole.log('fake worker completed');\n`);
    fs.chmodSync(fakeProvider, 0o755);
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const engine = new OrchestrationEngine(workspace, {
    env: { ...process.env, PATH: bin, HOME: root },
    fetchImpl: async () => { throw new Error('no planner network call expected'); }
  });
  t.mock.method(console, 'log', () => {});
  const result = await engine.runPipeline('Add a harmless sample feature', { dashboard: false, concurrency: 3 });
  assert.equal(result.success, true);
  assert.equal(result.tasks.length, 5);
  assert.ok(result.tasks.every(task => task.status === 'SUCCEEDED'));
  assert.ok(result.tasks.every(task => task.attempts?.length === 1));
  assert.deepEqual(new Set(result.tasks.map(task => task.agent)), new Set(['codex', 'opencode', 'agy']));
  const counts = Object.values(result.tasks.reduce((out, task) => ({ ...out, [task.agent]: (out[task.agent] || 0) + 1 }), {}));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
});

test('does not report success when no real worker adapter is available', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-no-provider-'));
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const engine = new OrchestrationEngine(workspace, {
    env: { ...process.env, PATH: '', HOME: root },
    fetchImpl: async () => { throw new Error('no planner network call expected'); }
  });
  t.mock.method(console, 'log', () => {});
  const result = await engine.runPipeline('Review a project', { dashboard: false });
  assert.equal(result.success, false);
  assert.ok(result.tasks.some(task => task.status === 'FAILED'));
  assert.ok(result.tasks.some(task => task.status === 'BLOCKED'));
});
