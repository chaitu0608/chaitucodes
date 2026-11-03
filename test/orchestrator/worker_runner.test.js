'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { providerEnvironment, runWorker } = require('../../orchestrator/worker_runner');

test('keeps hosted gateway credentials out of spawned CLI worker environments', () => {
  const child = providerEnvironment({
    HOME: '/tmp/chaitucodes-home', PATH: '/usr/bin',
    OPENROUTER_API_KEY: 'gateway-secret', GEMINI_API_KEY: 'gemini-secret', CLOUDFLARE_ACCOUNT_ID: 'account-id',
    OPENAI_API_KEY: 'cli-auth-secret', CUSTOM_VALUE: 'preserved'
  });
  assert.equal(child.OPENROUTER_API_KEY, undefined);
  assert.equal(child.GEMINI_API_KEY, undefined);
  assert.equal(child.CLOUDFLARE_ACCOUNT_ID, undefined);
  assert.equal(child.OPENAI_API_KEY, 'cli-auth-secret');
  assert.equal(child.CUSTOM_VALUE, 'preserved');
  assert.ok(child.PATH.includes('/tmp/chaitucodes-home/.local/bin'));
});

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

test('OpenCode adapter scopes the run through the task workspace working directory', async t => {
  const { root, executable } = fakeCli(t, `
    process.stdout.write(JSON.stringify({type:'text',part:{text:process.cwd()}})+'\\n');
  `);
  let workerPid = null;
  const result = await runWorker(
    { prompt: 'inspect workspace', mode: 'plan', readOnly: true },
    { id: 'opencode', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, timeoutMs: 2000, onChildProcess: pid => { workerPid = pid; } }
  );
  assert.equal(result.success, true);
  assert.ok(Number.isInteger(workerPid) && workerPid > 0);
  assert.ok(result.output.includes(root));
  assert.doesNotMatch(result.output, /--dir/);
});

test('Codex adapter modifies only its supplied workspace and returns a reviewable result', async t => {
  const { root, executable } = fakeCli(t, `
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    if (!args.includes('exec') || !args.includes('--json') || !args.includes('--sandbox') || !args.includes('workspace-write')) process.exit(3);
    fs.writeFileSync(path.join(process.cwd(), 'approved-output.txt'), 'generated in isolated workspace\\n');
    process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',content:[{type:'output_text',text:'created approved-output.txt'}]}})+'\\n');
  `);
  const result = await runWorker(
    { prompt: 'create approved-output.txt', mode: 'edit' },
    { id: 'codex', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, timeoutMs: 2000 }
  );
  assert.equal(result.success, true);
  assert.match(result.output, /approved-output\.txt/);
  assert.equal(fs.readFileSync(path.join(root, 'approved-output.txt'), 'utf8'), 'generated in isolated workspace\n');
});

test('Antigravity success envelopes expose the final response, model, and usage', async t => {
  const { root, executable } = fakeCli(t, [
    `process.stdout.write(JSON.stringify({event:'step_update',step_update:{text_delta:'writing fixture'}})+'\\n');`,
    `process.stdout.write(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'fixture complete',model:'gemini-fixture',usage:{input_tokens:12,output_tokens:4,total_tokens:16}}})+'\\n');`
  ].join('\n'));
  const events = [];
  const result = await runWorker(
    { prompt: 'write fixture', mode: 'edit' },
    { id: 'agy', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, emit: (type, event) => events.push({ type, ...event }), timeoutMs: 2000 }
  );
  assert.equal(result.success, true);
  assert.equal(result.output, 'fixture complete');
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.model, 'gemini-fixture');
  assert.equal(result.usage.total_tokens, 16);
  assert.match(events.map(event => event.text).join(' '), /fixture complete/);
});

test('Antigravity terminal ERROR is failure even when the CLI exits zero', async t => {
  const { root, executable } = fakeCli(t, `
    process.stdout.write(JSON.stringify({event:'result',result:{status:'ERROR',response:'',error:'authentication required'}})+'\\n');
  `);
  const result = await runWorker(
    { prompt: 'fixture', mode: 'edit' },
    { id: 'agy', executable },
    root,
    { env: { ...process.env, HOME: root, PATH: root }, timeoutMs: 2000 }
  );
  assert.equal(result.success, false);
  assert.equal(result.status, 'ERROR');
  assert.equal(result.error, 'authentication required');
});
