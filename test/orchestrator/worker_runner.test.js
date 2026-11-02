'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runWorker } = require('../../orchestrator/worker_runner');

function fakeCli(t, source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-runner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const executable = path.join(root, 'fake-agent');
  fs.writeFileSync(executable, `#!${process.execPath}\n${source}\n`);
  fs.chmodSync(executable, 0o755);
  return { root, executable };
}

test('parses structured worker output for the live dashboard', async t => {
  const { root, executable } = fakeCli(t, [
    `process.stdout.write(JSON.stringify({type:'text',part:{type:'text',text:'analysis update'}})+'\\n');`,
    `process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',content:[{type:'output_text',text:'change complete'}]}})+'\\n');`
  ].join('\n'));
  const events = [];
  const result = await runWorker(
    { prompt: 'fake', mode: 'plan', readOnly: true },
    { id: 'codex', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, emit: (type, event) => events.push({ type, ...event }), timeoutMs: 2000 }
  );

  assert.equal(result.success, true);
  assert.match(result.output, /analysis update/);
  assert.match(events.map(event => event.text).join(' '), /analysis update/);
  assert.match(events.map(event => event.text).join(' '), /change complete/);
});

test('terminates a worker that exceeds its timeout and reports failure', async t => {
  const { root, executable } = fakeCli(t, 'setInterval(() => {}, 1000);');
  const result = await runWorker(
    { prompt: 'fake', mode: 'edit' },
    { id: 'codex', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, timeoutMs: 35 }
  );
  assert.equal(result.success, false);
  assert.match(result.error, /exceeded its timeout/);
});
