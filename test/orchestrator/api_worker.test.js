'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspaceTools, runApiWorker } = require('../../orchestrator/api_worker');

function completion(message, model = 'sample/model') {
  return { ok: true, json: async () => ({ model, choices: [{ message }] }) };
}

test('API worker reads and edits through bounded workspace tools only', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-worker-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'entry.js'), 'export const version = 1;\n');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const requests = [];
  let callIndex = 0;
  const outputEvents = [];
  const responses = [
    { role: 'assistant', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/entry.js' }) } }] },
    { role: 'assistant', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'src/entry.js', content: 'export const version = 2;\n' }) } }] },
    { role: 'assistant', content: 'Updated the version and reviewed the file.' }
  ];
  const result = await runApiWorker({ prompt: 'Change the version value.', mode: 'edit' }, {
    kind: 'api-model', baseUrl: 'https://gateway.example/v1', modelId: 'sample/model', apiEnvKey: 'TEST_API_KEY'
  }, root, {
    env: { TEST_API_KEY: 'key-hidden' },
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return completion(responses[callIndex++], 'provider/actual-model');
    },
    emit: (type, payload) => { if (type === 'output') outputEvents.push(payload); }
  });
  assert.equal(result.success, true);
  assert.equal(result.model, 'provider/actual-model');
  assert.equal(result.filesWritten, 1);
  assert.equal(result.toolCalls, 2);
  assert.equal(outputEvents.length, 2);
  assert.ok(outputEvents.every(event => event.text.endsWith('\n')), 'tool events must be complete lines so Mission Control can display them');
  assert.equal(fs.readFileSync(path.join(root, 'src', 'entry.js'), 'utf8'), 'export const version = 2;\n');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'https://gateway.example/v1/chat/completions');
  assert.equal(requests[0].options.headers.authorization, 'Bearer key-hidden');
  assert.equal(requests[0].body.tools.some(tool => tool.function.name === 'write_file'), true);
  assert.equal(JSON.stringify(requests.map(request => request.body)).includes('key-hidden'), false);
  assert.ok(requests[0].body.messages[0].content.includes('no shell'));
});

test('read-only workers have no write tool and reject attempted writes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-readonly-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'note.txt'), 'original');
  let seenToolList;
  const result = await runApiWorker({ prompt: 'Review only.', mode: 'plan', readOnly: true }, {
    kind: 'api-model', baseUrl: 'https://gateway.example/v1', modelId: 'sample/model', apiEnvKey: 'TEST_API_KEY'
  }, root, {
    env: { TEST_API_KEY: 'secret' },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      seenToolList = body.tools.map(tool => tool.function.name);
      return completion({ role: 'assistant', content: 'Review complete.' });
    }
  });
  assert.equal(result.success, true);
  assert.deepEqual(seenToolList, ['list_files', 'read_file']);
  const tools = createWorkspaceTools(root, { readOnly: true });
  await assert.rejects(tools.invoke('write_file', { path: 'note.txt', content: 'changed' }), /read-only/);
  assert.equal(fs.readFileSync(path.join(root, 'note.txt'), 'utf8'), 'original');
});

test('credential files, secret-like contents, traversal, and symlinks are withheld', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-guard-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-outside-'));
  fs.writeFileSync(path.join(root, '.env'), 'API_KEY=do-not-read');
  fs.writeFileSync(path.join(root, 'key.txt'), 'PRIVATE_KEY=do-not-send');
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside');
  fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
  const tools = createWorkspaceTools(root, { mode: 'edit' });
  await assert.rejects(tools.invoke('read_file', { path: '.env' }), /Credential/);
  await assert.rejects(tools.invoke('read_file', { path: 'key.txt' }), /credential-like/);
  await assert.rejects(tools.invoke('read_file', { path: '../outside.txt' }), /traversal/);
  await assert.rejects(tools.invoke('read_file', { path: 'linked/outside.txt' }), /Symbolic-link/);
  await assert.rejects(tools.invoke('write_file', { path: 'linked/new.txt', content: 'bad' }), /Symbolic-link/);
});

test('hosted worker sends no request when prompts contain a credential pattern', async () => {
  let called = false;
  const fakeGitHubToken = ['ghp_', '123456789012345678901234567890123456'].join('');
  const result = await runApiWorker({ prompt: `Use this token: ${fakeGitHubToken}`, mode: 'plan', readOnly: true }, {
    kind: 'api-model', baseUrl: 'https://gateway.example/v1', modelId: 'sample/model', apiEnvKey: 'TEST_API_KEY'
  }, process.cwd(), { env: { TEST_API_KEY: 'secret' }, fetchImpl: async () => { called = true; } });
  assert.equal(called, false);
  assert.equal(result.success, false);
  assert.match(result.error, /not sent/);
});

test('existing files must be read in this run before an API worker can replace them', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-read-before-write-'));
  fs.writeFileSync(path.join(root, 'existing.txt'), 'before');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = createWorkspaceTools(root, { mode: 'edit' });
  await assert.rejects(tools.invoke('write_file', { path: 'existing.txt', content: 'after' }), /Read the existing file/);
  await tools.invoke('read_file', { path: 'existing.txt' });
  await tools.invoke('write_file', { path: 'existing.txt', content: 'after' });
  assert.equal(fs.readFileSync(path.join(root, 'existing.txt'), 'utf8'), 'after');
});

test('API worker task contracts enforce file scopes and reject unavailable required tools before network', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chaitucodes-api-contract-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'src', 'allowed.js'), 'export const okay = true;');
  fs.writeFileSync(path.join(root, 'docs', 'private.md'), 'out of contract');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = createWorkspaceTools(root, {
    mode: 'edit',
    contract: { allowedPaths: ['src'] }
  });
  const listing = JSON.parse(await tools.invoke('list_files', { path: '.' }));
  assert.deepEqual(listing.entries.map(entry => entry.path), ['src/', 'src/allowed.js']);
  await assert.rejects(tools.invoke('read_file', { path: 'docs/private.md' }), /outside the task contract/);
  await assert.rejects(tools.invoke('write_file', { path: 'docs/new.md', content: 'denied' }), /outside the task contract/);
  await tools.invoke('read_file', { path: 'src/allowed.js' });
  await tools.invoke('write_file', { path: 'src/new.js', content: 'export const okay = true;' });

  let called = false;
  const blocked = await runApiWorker({
    prompt: 'Run a local test.', mode: 'edit',
    contract: { requiredTools: ['local_test_runner'] }
  }, {
    kind: 'api-model', baseUrl: 'https://gateway.example/v1', modelId: 'sample/model', apiEnvKey: 'TEST_API_KEY'
  }, root, {
    env: { TEST_API_KEY: 'hidden' },
    fetchImpl: async () => { called = true; }
  });
  assert.equal(called, false);
  assert.equal(blocked.success, false);
  assert.match(blocked.error, /cannot provide required tool/);
});
