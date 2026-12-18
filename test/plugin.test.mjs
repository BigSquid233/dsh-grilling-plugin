import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  API_PREFIX,
  COMMAND_NAME,
  DEFAULT_ANSWER_TIMEOUT_SECONDS,
  DISPLAY_NAME,
  MAX_ANSWER_TIMEOUT_SECONDS,
  MIN_ANSWER_TIMEOUT_SECONDS,
  PLAN_TOOL_NAME,
  PRESEARCH_QUESTION_ID,
  PROMPT_SECTION_NAME,
  QUESTION_TOOL_NAME,
  STATE_VERSION,
  apply,
  createGrillingController,
  isValidAnswerTimeout,
  isMutatingTool,
  loadBundledSkill,
  parseOverrideArgs,
  resolveLanguage,
  resolveOptionsLanguage,
  timeoutMsForSeconds,
} from '../lib/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX_FILE = path.join(ROOT, 'lib', 'index.js');
const CLIENT_FILE = path.join(ROOT, 'lib', 'client.js');
const BUNDLED_SKILL_FILE = path.join(ROOT, 'skills', 'grilling', 'SKILL.md');

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-grilling-test-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 50 });
  }
}

function makeProviderSkill(name) {
  return {
    name,
    description: `${name} description`,
    content: `# ${name} body`,
    source: 'user-dsh',
    provider: 'filesystem',
    invocation: { modelInvocable: true, userInvocable: true },
  };
}

function createFakeContext(baseDir, options = {}) {
  const routes = new Map();
  const cleanups = [];
  const sections = new Map();
  const tools = new Map();
  const existingTools = options.existingTools ?? new Map();
  const commands = new Map();
  const hooks = new Map();
  const logs = { warn: [], error: [] };
  const sessions = options.sessions ?? new Map();
  const agents = options.agents ?? new Map();
  const userQuestions = options.userQuestions ?? { ask: async () => ({ answers: [] }) };
  const web = options.web;
  let seqCounter = 0;
  const ctx = {
    logger: {
      warn: (...args) => logs.warn.push(args.join(' ')),
      error: (...args) => logs.error.push(args.join(' ')),
    },
    systemPrompt: {
      section(definition) {
        sections.set(definition.name, definition);
        return () => sections.delete(definition.name);
      },
    },
    tools: {
      layers: { global: { tools: { data: existingTools } } },
      register(definition) {
        if (existingTools.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered`);
        existingTools.set(definition.name, definition);
        tools.set(definition.name, definition);
        return () => { existingTools.delete(definition.name); tools.delete(definition.name); };
      },
    },
    commands: {
      register(definition) {
        commands.set(definition.name, definition);
        return () => commands.delete(definition.name);
      },
      async execute(agent, line, attachments, signal) {
        assert.ok(signal && typeof signal.aborted === 'boolean', 'a real AbortSignal is required');
        const match = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(line.trim());
        assert.ok(match, `bad command line: ${line}`);
        const definition = commands.get(match[1]);
        if (!definition) return undefined;
        const rawInput = (match[2] ?? '').trim();
        agent.session.events.push({ seq: ++seqCounter, type: 'command/run', data: { name: match[1], args: rawInput, source: { kind: 'user' } } });
        const result = await definition.handler({ agent, rawInput, signal });
        agent.session.events.push({ seq: ++seqCounter, type: 'command/done', data: { name: match[1], kind: result.kind, text: result.text } });
        return { commandId: `cmd-${seqCounter}`, result };
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    on(event, listener) {
      if (!hooks.has(event)) hooks.set(event, []);
      hooks.get(event).push(listener);
      return () => hooks.get(event)?.splice(hooks.get(event).indexOf(listener), 1);
    },
    effect(callback) {
      const cleanup = callback();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return cleanup;
    },
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(id) };
      if (name === 'agents') return { get: (id) => agents.get(id) };
      if (name === 'userQuestions') return userQuestions;
      if (name === 'web') return web;
      if (name === 'workingDirectory') return { defaultDirectory: baseDir };
      return undefined;
    },
  };
  return {
    ctx, routes, sections, tools, commands, hooks, logs, sessions, agents,
    dispose() { while (cleanups.length > 0) cleanups.pop()(); },
  };
}

function makeSession(id, events = [], origin = undefined) {
  const session = {
    id,
    header: origin ? { origin } : {},
    events,
    snapshotEvents() { return session.events; },
  };
  return session;
}

function appendUserMessage(session, text) {
  const seq = session.events.reduce((m, e) => Math.max(m, e.seq ?? 0), 0) + 1;
  session.events.push({ seq, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } } });
  return seq;
}

function appendPlanResult(session, approved, planId = 'plan-1') {
  const seq = session.events.reduce((m, e) => Math.max(m, e.seq ?? 0), 0) + 1;
  session.events.push({
    seq, type: 'tool/result',
    data: { message: { role: 'tool', isError: false, content: [{ type: 'text', text: JSON.stringify({ grilling_plan_result: true, planId, approved }) }] } },
  });
  return seq;
}

function promptText(fake, session) {
  const section = fake.sections.get(PROMPT_SECTION_NAME);
  assert.ok(section, 'prompt section registered');
  return section.text({ session });
}

async function startServer(routes) {
  const unexpected = [];
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const route = routes.get(pathname);
    if (!route) { res.statusCode = 404; res.end('not found'); return; }
    try { await route.handler(req, res); } catch (error) { unexpected.push(error); if (!res.headersSent) res.statusCode = 500; res.end('handler error'); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    unexpected,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

const postJson = (baseUrl, pathname, body) => fetch(`${baseUrl}${API_PREFIX}${pathname}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('bundled grilling skill ships with the plugin and language helpers behave', () => {
  assert.equal(resolveOptionsLanguage('en'), 'en');
  assert.equal(resolveOptionsLanguage('zh'), 'zh');
  assert.equal(resolveOptionsLanguage('auto'), 'auto');
  assert.equal(resolveOptionsLanguage('bogus'), 'auto');
  assert.ok(['zh', 'en'].includes(resolveLanguage('auto')));
  assert.equal(resolveLanguage('en'), 'en');
  assert.ok(existsSync(BUNDLED_SKILL_FILE), 'skills/grilling/SKILL.md must exist');
  const doc = readFileSync(BUNDLED_SKILL_FILE, 'utf8');
  assert.match(doc, /^name: grilling$/m);
  assert.match(doc, /Interview core/);
  assert.match(doc, /research_query/);
  assert.match(doc, /grill_round/);
  const loaded = loadBundledSkill(BUNDLED_SKILL_FILE, { warn() {} });
  assert.equal(loaded.available, true);
  assert.match(loaded.content, /Interview core/);
  const missing = loadBundledSkill(path.join(ROOT, 'skills', 'missing.md'), { warn() {} });
  assert.equal(missing.available, false);
  const source = readFileSync(INDEX_FILE, 'utf8');
  assert.doesNotMatch(source, /ctx\.skills\b|service\('skills'\)|\.skills\.get\(/);
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '4.0.0');
  assert.ok(manifest.files.includes('skills'));
});

test('override parser only accepts on/off/follow and mutating-tool classification is unchanged', () => {
  assert.deepEqual(parseOverrideArgs('on'), { mode: 'on' });
  assert.deepEqual(parseOverrideArgs('off'), { mode: 'off' });
  assert.deepEqual(parseOverrideArgs('follow'), { mode: 'follow' });
  assert.equal(parseOverrideArgs('skill dsh-doc'), null);
  assert.equal(parseOverrideArgs('nonsense'), null);
  for (const safe of ['read', 'glob', 'grep', 'web_search', 'grill_round', 'grilling_round', PLAN_TOOL_NAME, 'ask_user_question']) assert.equal(isMutatingTool(safe), false, safe);
  for (const mutating of ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'job_kill']) assert.equal(isMutatingTool(mutating), true, mutating);
});

test('controller migrates old state and persists v5 defaults including timeout and pre-search', async () => {
  await withTempDir(async (dir) => {
    const legacy = createGrillingController({ dataDir: dir });
    await legacy.update({ defaultEnabled: true });
    const onDisk = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(onDisk.version, STATE_VERSION);
    const reopened = createGrillingController({ dataDir: dir });
    assert.equal(reopened.snapshot().defaultEnabled, true);
    assert.equal(reopened.snapshot().answerTimeoutSeconds, DEFAULT_ANSWER_TIMEOUT_SECONDS);
    assert.equal(reopened.snapshot().presearchEnabled, true);
    assert.equal(reopened.snapshot().optionsLanguage, 'auto');
    assert.equal('defaultSkill' in reopened.snapshot(), false);
    assert.equal('gateScope' in reopened.snapshot(), false);
    await reopened.update({ answerTimeoutSeconds: 900, presearchEnabled: false, optionsLanguage: 'en' });
    const again = createGrillingController({ dataDir: dir });
    assert.equal(again.snapshot().answerTimeoutSeconds, 900);
    assert.equal(again.snapshot().presearchEnabled, false);
    assert.equal(again.snapshot().optionsLanguage, 'en');
    for (const bad of [-1, 1, 4, 2147484, 1.5, '600', null]) assert.equal(isValidAnswerTimeout(bad), false, String(bad));
    for (const good of [0, 5, 600, MAX_ANSWER_TIMEOUT_SECONDS]) assert.equal(isValidAnswerTimeout(good), true, String(good));
    assert.equal(MIN_ANSWER_TIMEOUT_SECONDS, 5);
    assert.equal(timeoutMsForSeconds(0), undefined);
    assert.equal(timeoutMsForSeconds(600), 600000);
    await assert.rejects(() => again.update({ answerTimeoutSeconds: 3 }), TypeError);
  });
});

test('global defaults inject the bundled skill with no external skill provider, isolate subagents, and persist over HTTP', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const child = makeSession('s-sub', [], 'subagent');
    const sessions = new Map([[normal.id, normal], [child.id, child]]);
    const fake = createFakeContext(dir, { sessions });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      assert.equal(promptText(fake, normal), '');
      let res = await fetch(`${server.baseUrl}${API_PREFIX}/state?sessionId=s-normal`);
      let state = await res.json();
      assert.equal(state.displayName, DISPLAY_NAME);
      assert.equal(state.defaultEnabled, false);
      assert.equal(state.answerTimeoutSeconds, DEFAULT_ANSWER_TIMEOUT_SECONDS);
      assert.equal(state.presearchEnabled, true);
      assert.equal(state.active.name, 'grilling');
      assert.equal(state.active.available, true);
      assert.equal(state.session.enabled, false);
      assert.equal(state.session.gateActive, false);
      // Old skill/scope fields are gone.
      assert.equal('defaultSkill' in state, false);
      assert.equal('gateScope' in state, false);
      assert.equal((await fetch(`${server.baseUrl}${API_PREFIX}/skills`)).status, 404);
      // Invalid values rejected.
      assert.equal((await postJson(server.baseUrl, '/defaults', { defaultSkill: 'office' })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { gateScope: 'all' })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { answerTimeoutSeconds: 3 })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { answerTimeoutSeconds: '600' })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { presearchEnabled: 'yes' })).status, 400);
      // Enable globally.
      res = await postJson(server.baseUrl, '/defaults', { defaultEnabled: true });
      assert.equal(res.status, 200);
      state = await res.json();
      assert.equal(state.defaultEnabled, true);
      const prompt = promptText(fake, normal);
      assert.match(prompt, /Persistent mode: grilling/);
      assert.match(prompt, /Interview core/);
      assert.match(prompt, /research_query/);
      assert.match(prompt, /先问后做 · 硬门禁/);
      assert.equal(promptText(fake, child), '', 'subagent never inherits the mode');
      const fresh = makeSession('s-fresh');
      fake.sessions.set(fresh.id, fresh);
      assert.match(promptText(fake, fresh), /Persistent mode: grilling/);
      fake.dispose();
      const reloaded = createGrillingController({ dataDir: dir });
      assert.equal(reloaded.snapshot().defaultEnabled, true);
      assert.equal(reloaded.snapshot().answerTimeoutSeconds, DEFAULT_ANSWER_TIMEOUT_SECONDS);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('per-session overrides stay in the session log, forks inherit, subagents and offline sessions are isolated', async () => {
  await withTempDir(async (dir) => {
    const a = makeSession('s-a');
    const b = makeSession('s-b');
    const sessions = new Map([[a.id, a], [b.id, b]]);
    const agents = new Map([[a.id, { session: a }], [b.id, { session: b }]]);
    const fake = createFakeContext(dir, { sessions, agents });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      await postJson(server.baseUrl, '/defaults', { defaultEnabled: true });
      let res = await postJson(server.baseUrl, '/session', { sessionId: 's-a', action: 'off' });
      assert.equal(res.status, 200);
      let body = await res.json();
      assert.equal(body.session.override.mode, 'off');
      assert.equal(body.session.enabled, false);
      assert.ok(a.events.some((e) => e.type === 'command/run' && e.data.name === COMMAND_NAME && e.data.args === 'off'));
      assert.equal(promptText(fake, a), '');
      assert.match(promptText(fake, b), /Persistent mode: grilling/);
      // Skill switching is gone from the HTTP API.
      assert.equal((await postJson(server.baseUrl, '/session', { sessionId: 's-a', action: 'skill', skill: 'office' })).status, 400);
      res = await postJson(server.baseUrl, '/session', { sessionId: 's-a', action: 'on' });
      assert.equal((await res.json()).session.override.mode, 'on');
      assert.match(promptText(fake, a), /Persistent mode: grilling/);
      // Fork copies events up to the fork point and inherits the effective override.
      const forked = makeSession('s-fork', a.events.map((e) => ({ ...e })));
      fake.sessions.set(forked.id, forked);
      assert.match(promptText(fake, forked), /Persistent mode: grilling/);
      res = await postJson(server.baseUrl, '/session', { sessionId: 's-a', action: 'follow' });
      assert.equal((await res.json()).session.override.mode, 'follow');
      // Parent follows global; fork keeps its inherited override until changed.
      assert.match(promptText(fake, a), /Persistent mode: grilling/);
      assert.match(promptText(fake, forked), /Persistent mode: grilling/);
      // Global off: parent (following) turns off, fork keeps its inherited on.
      await postJson(server.baseUrl, '/defaults', { defaultEnabled: false });
      assert.equal(promptText(fake, a), '');
      assert.match(promptText(fake, forked), /Persistent mode: grilling/);
      const sub = makeSession('s-sub', [], 'subagent');
      fake.sessions.set(sub.id, sub);
      fake.agents.set(sub.id, { session: sub });
      assert.equal((await postJson(server.baseUrl, '/session', { sessionId: 's-sub', action: 'on' })).status, 409);
      assert.equal(promptText(fake, sub), '');
      assert.equal((await postJson(server.baseUrl, '/session', { sessionId: 's-offline', action: 'on' })).status, 409);
      // /askfirst only accepts on|off|follow.
      const cmdAgent = { session: b };
      const out = await fake.ctx.commands.execute(cmdAgent, '/askfirst skill office', [], new AbortController().signal);
      assert.equal(out.result.kind, 'error');
      const out2 = await fake.ctx.commands.execute(cmdAgent, '/askfirst off', [], new AbortController().signal);
      assert.equal(out2.result.kind, 'success');
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('summaryConfirm, floatingBall, language, presearch and timeout defaults persist and affect prompts', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sub = makeSession('s-sub', [], 'subagent');
    const fake = createFakeContext(dir, { sessions: new Map([[normal.id, normal], [sub.id, sub]]) });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      let res = await postJson(server.baseUrl, '/defaults', { defaultEnabled: true, summaryConfirm: false, floatingBallEnabled: false, optionsLanguage: 'en', answerTimeoutSeconds: 0, presearchEnabled: false });
      assert.equal(res.status, 200);
      let state = await res.json();
      assert.equal(state.summaryConfirm, false);
      assert.equal(state.floatingBallEnabled, false);
      assert.equal(state.optionsLanguage, 'en');
      assert.equal(state.answerTimeoutSeconds, 0);
      assert.equal(state.presearchEnabled, false);
      let prompt = promptText(fake, normal);
      assert.match(prompt, /Final summary confirmation is OFF/i);
      assert.match(prompt, /grilling_submit_plan/);
      assert.equal(promptText(fake, sub), '');
      const onDisk = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
      assert.equal(onDisk.version, STATE_VERSION);
      assert.equal(onDisk.summaryConfirm, false);
      assert.equal(onDisk.floatingBallEnabled, false);
      assert.equal(onDisk.answerTimeoutSeconds, 0);
      assert.equal(onDisk.presearchEnabled, false);
      res = await postJson(server.baseUrl, '/defaults', { summaryConfirm: true, floatingBallEnabled: true, answerTimeoutSeconds: 900, presearchEnabled: true });
      assert.equal(res.status, 200);
      state = await res.json();
      assert.equal(state.summaryConfirm, true);
      assert.equal(state.answerTimeoutSeconds, 900);
      prompt = promptText(fake, normal);
      assert.doesNotMatch(prompt, /Final summary confirmation is OFF/i);
      assert.equal((await postJson(server.baseUrl, '/defaults', { summaryConfirm: 'off' })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { floatingBallEnabled: 0 })).status, 400);
      assert.equal((await postJson(server.baseUrl, '/defaults', { optionsLanguage: 'fr' })).status, 400);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('answer timeout is forwarded to native userQuestions.ask for both question and plan cards; 0 means no timeout', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sessions = new Map([[normal.id, normal]]);
    const agents = new Map([[normal.id, { session: normal }]]);
    const requests = [];
    const userQuestions = {
      async ask(request) {
        requests.push(request);
        if (request.questions[0].options && request.questions[0].options.length > 0 && request.questions[0].id === 'plan') return { answers: [{ id: 'plan', selected: ['批准执行'] }] };
        return { answers: [{ id: request.questions[0].id, selected: [request.questions[0].options?.[0]?.label ?? 'A'] }] };
      },
    };
    const fake = createFakeContext(dir, { sessions, agents, userQuestions });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      await postJson(server.baseUrl, '/defaults', { defaultEnabled: true, answerTimeoutSeconds: 900 });
      const questionTool = fake.tools.get(QUESTION_TOOL_NAME);
      const planTool = fake.tools.get(PLAN_TOOL_NAME);
      await questionTool.execute({ questions: [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }] }, { agent: { session: normal }, signal: new AbortController().signal });
      await planTool.execute({ title: 'Plan', plan: 'Do it' }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(requests.length, 2);
      assert.equal(requests[0].timeoutMs, 900000);
      assert.equal(requests[1].timeoutMs, 900000);
      // 0 = never time out: the optional timeoutMs field is omitted.
      await postJson(server.baseUrl, '/defaults', { answerTimeoutSeconds: 0 });
      await questionTool.execute({ questions: [{ question: 'Again', options: [{ label: 'A' }] }] }, { agent: { session: normal }, signal: new AbortController().signal });
      await planTool.execute({ title: 'Plan 2', plan: 'Do it again' }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(requests[2].timeoutMs, undefined);
      assert.equal('timeoutMs' in requests[2], false);
      assert.equal('timeoutMs' in requests[3], false);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('pre-search runs independently before the card, appends completed findings as its own question, and leaves original questions/options untouched', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sessions = new Map([[normal.id, normal]]);
    const agents = new Map([[normal.id, { session: normal }]]);
    const searches = [];
    const web = {
      async search(request, signal) {
        assert.ok(signal, 'search receives an abort signal');
        searches.push(request);
        return {
          content: 'Existing project Foo does this.',
          sources: [
            { url: 'https://example.com/foo', title: 'Foo project', summary: 'Open-source Foo' },
            { url: 'https://example.com/bar', title: 'Bar tool', snippet: 'Commercial Bar' },
            { url: 'https://example.com/foo', title: 'duplicate' },
          ],
        };
      },
    };
    const asks = [];
    const userQuestions = {
      async ask(request) {
        asks.push(request);
        return {
          answers: request.questions.map((q) => ({ id: q.id, selected: [q.options?.[0]?.label ?? 'ok'] })),
        };
      },
    };
    const fake = createFakeContext(dir, { sessions, agents, web, userQuestions });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      await postJson(server.baseUrl, '/defaults', { defaultEnabled: true, optionsLanguage: 'zh' });
      const tool = fake.tools.get(QUESTION_TOOL_NAME);
      const original = {
        questions: [
          { id: 'q1', question: 'Which database?', detail: 'Keep it simple', options: [{ label: 'SQLite (Recommended)', description: 'Local file' }, { label: 'Postgres' }] },
          { id: 'q2', question: 'Need auth?', options: [{ label: 'Yes' }, { label: 'No' }] },
        ],
        research_query: 'open-source local note taking app with plugin system',
      };
      const snapshot = JSON.parse(JSON.stringify(original));
      const result = await tool.execute(original, { agent: { session: normal }, signal: new AbortController().signal });
      // Original tool arguments were not mutated.
      assert.deepEqual(original, snapshot);
      assert.equal(searches.length, 1);
      assert.equal(searches[0].query, 'open-source local note taking app with plugin system');
      assert.equal(searches[0].maxResults, 5);
      // The card was called after the search completed, with original questions plus one appended question.
      assert.equal(asks.length, 1);
      const asked = asks[0].questions;
      assert.equal(asked.length, 3);
      assert.deepEqual(asked.slice(0, 2), [
        { id: 'q1', question: 'Which database?', detail: 'Keep it simple', options: [{ label: 'SQLite (Recommended)', description: 'Local file' }, { label: 'Postgres' }] },
        { id: 'q2', question: 'Need auth?', options: [{ label: 'Yes' }, { label: 'No' }] },
      ]);
      const extra = asked[2];
      assert.equal(extra.id, PRESEARCH_QUESTION_ID);
      assert.match(extra.question, /弹卡前已独立联网搜索/);
      assert.match(extra.detail, /Foo project/);
      assert.match(extra.detail, /https:\/\/example\.com\/foo/);
      assert.match(extra.detail, /Bar tool/);
      assert.match(extra.detail, /Existing project Foo does this\./);
      assert.doesNotMatch(extra.detail, /duplicate/);
      assert.equal(extra.options.length, 3);
      assert.ok(extra.options.some((o) => /直接采用/.test(o.label)));
      assert.ok(extra.options.some((o) => /基于现成方案改进/.test(o.label)));
      assert.ok(extra.options.some((o) => /从零做/.test(o.label)));
      // Result returns all answers (including pre-search) and the pre-search findings.
      assert.equal(result.answers.length, 3);
      assert.equal(result.presearch.status, 'ok');
      assert.equal(result.presearch.sources.length, 2);
      assert.equal(result.presearch.sources[0].url, 'https://example.com/foo');
      // Disabled pre-search: no search, no extra question, no presearch field.
      await postJson(server.baseUrl, '/defaults', { presearchEnabled: false });
      const result2 = await tool.execute({ questions: original.questions, research_query: 'anything' }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(searches.length, 1);
      assert.equal(asks[1].questions.length, 2);
      assert.equal('presearch' in result2, false);
      // No research_query: no search.
      await postJson(server.baseUrl, '/defaults', { presearchEnabled: true });
      await tool.execute({ questions: original.questions }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(searches.length, 1);
      assert.equal(asks[2].questions.length, 2);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('pre-search reports no-results and unavailable honestly as completed findings, never fabricated sources', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sessions = new Map([[normal.id, normal]]);
    const agents = new Map([[normal.id, { session: normal }]]);
    let mode = 'empty';
    const web = { async search() { if (mode === 'empty') return { sources: [], content: '' }; throw new Error('search backend down'); } };
    const asks = [];
    const userQuestions = { async ask(request) { asks.push(request); return { answers: request.questions.map((q) => ({ id: q.id, selected: [q.options?.[0]?.label ?? 'ok'] })) }; } };
    const fake = createFakeContext(dir, { sessions, agents, web, userQuestions });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      await postJson(server.baseUrl, '/defaults', { defaultEnabled: true, optionsLanguage: 'en' });
      const tool = fake.tools.get(QUESTION_TOOL_NAME);
      const exec = { agent: { session: normal }, signal: new AbortController().signal };
      let result = await tool.execute({ questions: [{ question: 'Q1', options: [{ label: 'A' }] }], research_query: 'some idea' }, exec);
      assert.equal(result.presearch.status, 'no_results');
      assert.deepEqual(result.presearch.sources, []);
      let extra = asks[0].questions[1];
      assert.match(extra.detail, /did not finish|returned no relevant/i);
      assert.match(extra.detail, /no relevant existing tools/i);
      assert.match(extra.options[0].label, /No existing solution found/i);
      mode = 'throw';
      result = await tool.execute({ questions: [{ question: 'Q1', options: [{ label: 'A' }] }], research_query: 'some idea' }, exec);
      assert.equal(result.presearch.status, 'unavailable');
      extra = asks[1].questions[1];
      assert.match(extra.detail, /unavailable or failed/i);
      assert.match(extra.options[0].label, /Pre-search unavailable/i);
      // Missing web service altogether: still appends an honest unavailable finding.
      fake.dispose();
      const bare = createFakeContext(dir, { sessions, agents, userQuestions });
      apply(bare.ctx, { dataDir: dir });
      await bare.tools.get(QUESTION_TOOL_NAME).execute({ questions: [{ question: 'Q1' }], research_query: 'x' }, exec);
      const last = asks[2].questions[1];
      assert.match(last.detail, /unavailable or failed/i);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('hard gate denies mutating tools until grilling_submit_plan is approved, then re-locks on the next user message', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sub = makeSession('s-sub', [], 'subagent');
    const sessions = new Map([[normal.id, normal], [sub.id, sub]]);
    const agents = new Map([[normal.id, { session: normal }], [sub.id, { session: sub }]]);
    let approve = true;
    let lastAsk = null;
    const userQuestions = {
      async ask(request) { lastAsk = request; return { answers: [{ id: request.questions[0].id, selected: [approve ? request.questions[0].options[0].label : request.questions[0].options[1].label] }] }; },
    };
    const fake = createFakeContext(dir, { sessions, agents, userQuestions });
    apply(fake.ctx, { dataDir: dir });
    const pre = fake.hooks.get('tools/pre-execute');
    assert.equal(pre.length, 1);
    const next = async () => ({ kind: 'allow' });
    const exec = (name, session) => ({ name, agent: { session }, arguments: {}, signal: new AbortController().signal });
    try {
      assert.deepEqual(await pre[0](exec('write', normal), next), { kind: 'allow' }, 'gate off by default');
      const server = await startServer(fake.routes);
      try {
        await postJson(server.baseUrl, '/defaults', { defaultEnabled: true });
      } finally { await server.close(); }
      const denied = await pre[0](exec('write', normal), next);
      assert.equal(denied.kind, 'deny');
      assert.match(denied.reason, /Hard gate|硬门禁/);
      assert.deepEqual(await pre[0](exec('read', normal), next), { kind: 'allow' });
      assert.deepEqual(await pre[0](exec('write', sub), next), { kind: 'allow' }, 'subagents bypass the gate');
      const planTool = fake.tools.get(PLAN_TOOL_NAME);
      const approved = await planTool.execute({ title: 'Upgrade', plan: 'Do the work', files: ['a.js'] }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(approved.grilling_plan_result, true);
      assert.equal(approved.approved, true);
      assert.equal(lastAsk.questions[0].options[0].label, '批准执行');
      assert.equal(lastAsk.timeoutMs, DEFAULT_ANSWER_TIMEOUT_SECONDS * 1000);
      appendPlanResult(normal, true, approved.planId);
      assert.deepEqual(await pre[0](exec('edit', normal), next), { kind: 'allow' }, 'approved plan unlocks mutating tools');
      appendUserMessage(normal, 'now do something else');
      const reDenied = await pre[0](exec('edit', normal), next);
      assert.equal(reDenied.kind, 'deny', 'a new user request requires a fresh plan approval');
      approve = false;
      const rejected = await planTool.execute({ title: 'Rework', plan: 'Try again' }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(rejected.approved, false);
      assert.equal(rejected.grilling_plan_result, true);
      assert.equal((await pre[0](exec('pwsh', normal), next)).kind, 'deny');
      // grill_round passes through to native userQuestions.ask and returns its answers.
      const questionTool = fake.tools.get(QUESTION_TOOL_NAME);
      approve = true;
      const asked = await questionTool.execute({ questions: [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }] }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(asked.answers.length, 1);
      assert.equal(asked.answers[0].selected[0], 'A');
      assert.equal('presearch' in asked, false);
    } finally {
      fake.dispose();
    }
  });
});

test('question tool falls back to grilling_round when DSH native grilling already owns grill_round', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-fallback');
    const sessions = new Map([[normal.id, normal]]);
    const native = { name: 'grill_round', description: 'Present the current round of a grilling interview as an interactive answer form.' };
    const existingTools = new Map([['grill_round', native]]);
    const fake = createFakeContext(dir, { sessions, existingTools });
    apply(fake.ctx, { dataDir: dir });
    try {
      assert.equal(existingTools.get('grill_round'), native, 'foreign tool must stay untouched');
      assert.ok(fake.tools.has('grilling_round'), 'fallback passthrough tool is registered');
      assert.ok(!fake.tools.has('grill_round'), 'our plugin must not claim the occupied name');
      const server = await startServer(fake.routes);
      try {
        const res = await postJson(server.baseUrl, '/defaults', { defaultEnabled: true });
        assert.equal(res.status, 200);
      } finally {
        await server.close();
      }
      const prompt = promptText(fake, normal);
      assert.match(prompt, /`grilling_round`/);
      assert.doesNotMatch(prompt, /`grill_round`/);
      assert.equal(isMutatingTool('grilling_round'), false);
      fake.dispose();
      assert.ok(existingTools.has('grill_round'), 'native tool survives our unload');
      assert.ok(!fake.tools.has('grilling_round'), 'fallback tool is cleaned up on unload');
    } finally {
      fake.dispose();
    }
  });
});

test('client registers sidebar, settings, floating ball, plan view and answered bubbles; switching UI is removed; new settings exist', () => {
  const code = readFileSync(CLIENT_FILE, 'utf8');
  let definition = null;
  const styleTags = new Map();
  const document = {
    documentElement: { lang: 'zh-CN', appendChild() {} },
    head: { appendChild() {} },
    getElementById(id) { return styleTags.get(id) ?? null; },
    createElement() { const el = { id: '', textContent: '', setAttribute() {} }; return el; },
    querySelectorAll() { return []; },
  };
  const window = { __ModuleLoader__: { load(def) { definition = def; } }, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  const storage = new Map();
  const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const React = { createElement: (type, props, ...children) => ({ type, props, children }), useState: (v) => [v, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }), Fragment: 'Fragment' };
  const ReactDOM = { createPortal: (node) => node };
  const module = { exports: {} };
  vm.runInNewContext(code, { window, document, localStorage, navigator: { language: 'zh-CN' }, module, exports: module.exports, require: (id) => (id === 'react' ? React : id === 'react-dom' ? ReactDOM : null), setTimeout, clearTimeout, console, Intl, fetch: async () => ({ ok: false, status: 500 }) });
  assert.equal(definition.id, '@local/dsh-grilling');
  const plugin = definition.factory((id) => (id === 'react' ? React : id === 'react-dom' ? ReactDOM : null));
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'shortcuts']);
  const registered = [];
  const fakeCtx = {
    slots: {
      inject(name, factory) { return factory(); },
      register(options, component) { registered.push({ options, component }); return () => {}; },
    },
    inject(deps, callback) {
      const scope = {
        uiConversation: { events: { register(def) { registered.push({ options: { name: 'uiConversation.events', key: def.kind }, component: def }); return () => {}; } } },
        slots: fakeCtx.slots,
        effect(cb) { const cleanup = cb(); if (typeof cleanup === 'function') cleanup(); },
      };
      callback(scope);
    },
  };
  plugin.apply(fakeCtx);
  const names = registered.map((r) => `${r.options.name}:${r.options.id ?? r.options.key}`);
  for (const expected of ['conversation.input.dock:grilling-mode', 'settings.section:grilling', 'settings.section.icon:grilling', 'sidebar.panellist:grilling', 'main:grilling', `tool.call.toolview:${PLAN_TOOL_NAME}`, 'uiConversation.events:grill-round-answer', 'conversation.chat.node:grill-round-answer']) {
    assert.ok(names.includes(expected), `missing registration ${expected}: ${names.join(', ')}`);
  }
  // Skill switching UI and API usage are gone.
  assert.doesNotMatch(code, /defaultSkill|gateScope|refreshSkills|snap\.skills|skillsPhase|defaultActive|\/skills`/);
  assert.doesNotMatch(code, /updateDefaults\(\s*\{\s*defaultSkill/);
  // New features are present.
  assert.match(code, /answerTimeoutSeconds/);
  assert.match(code, /presearchEnabled/);
  assert.match(code, /T\.answerTimeoutInvalid/);
  assert.match(code, /T\.fixedSkillDesc/);
  assert.match(code, /floatingBallEnabled/);
  assert.match(code, /summaryConfirm/);
  assert.match(code, /createPortal/);
  assert.match(code, /grilling-edge-tab/);
  // Answered-bubble parser tolerates the appended pre-search answer.
  assert.match(code, /value\.answers\.length < questions\.length/);
  assert.match(code, /if \(!ids\.has\(answer\.id\)\) continue;/);
  assert.match(code, /if \(ids\.size !== 0\) return undefined;/);
  // No custom question form: only the native thin passthrough is used.
  assert.doesNotMatch(code, /userQuestions\.ask/);
});
