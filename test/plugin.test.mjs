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
  DISPLAY_NAME,
  DISPLAY_NAME_EN,
  PLAN_TOOL_NAME,
  PROMPT_SECTION_NAME,
  QUESTION_TOOL_NAME,
  STATE_VERSION,
  apply,
  createGrillingController,
  isMutatingTool,
  parseOverrideArgs,
  resolveLanguage,
  resolveOptionsLanguage,
} from '../lib/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX_FILE = path.join(ROOT, 'lib', 'index.js');
const CLIENT_FILE = path.join(ROOT, 'lib', 'client.js');

async function withTempDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-grilling-test-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 50 });
  }
}

function makeProviderSkill(name, overrides = {}) {
  return {
    name,
    description: `${name} description`,
    content: `# ${name} body`,
    source: 'user-dsh',
    provider: 'filesystem',
    invocation: { modelInvocable: true, userInvocable: true },
    ...overrides,
  };
}

function createFakeContext(baseDir, options = {}) {
  const registeredSkills = new Map();
  const routes = new Map();
  const cleanups = [];
  const sections = new Map();
  const tools = new Map();
  const existingTools = options.existingTools ?? new Map();
  const commands = new Map();
  const hooks = new Map();
  const logs = { warn: [], error: [] };
  const providers = options.providers ?? new Map();
  const sessions = options.sessions ?? new Map();
  const agents = options.agents ?? new Map();
  const userQuestions = options.userQuestions ?? { ask: async () => ({ answers: [] }) };
  let seqCounter = 0;
  const ctx = {
    logger: {
      warn: (...args) => logs.warn.push(args.join(' ')),
      error: (...args) => logs.error.push(args.join(' ')),
    },
    skills: {
      register(definition) {
        registeredSkills.set(definition.name, definition);
        return () => { registeredSkills.delete(definition.name); };
      },
      async list() {
        return [...providers.values()].map((def) => ({
          name: def.name, description: def.description, source: def.source ?? 'custom', provider: def.provider ?? 'filesystem',
          invocation: def.invocation ?? { modelInvocable: true, userInvocable: true },
        }));
      },
      async get(name) {
        return providers.get(name);
      },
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
      if (name === 'workingDirectory') return { defaultDirectory: baseDir };
      return undefined;
    },
  };
  return {
    ctx, routes, sections, tools, commands, hooks, logs, sessions, agents, registeredSkills,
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

test('language helpers resolve preferences and the plugin ships no bundled skill', () => {
  assert.equal(resolveOptionsLanguage('en'), 'en');
  assert.equal(resolveOptionsLanguage('zh'), 'zh');
  assert.equal(resolveOptionsLanguage('auto'), 'auto');
  assert.ok(['zh', 'en'].includes(resolveLanguage('auto')));
  assert.equal(resolveOptionsLanguage('bogus'), resolveOptionsLanguage('auto'));
  assert.equal(resolveLanguage('en'), 'en');
  assert.equal(resolveLanguage('zh'), 'zh');
  assert.equal(existsSync(path.join(ROOT, 'lib', 'skill')), false, 'lib/skill must not be shipped');
  assert.equal(existsSync(path.join(ROOT, 'lib', 'skill', 'SKILL.md')), false);
  assert.equal(existsSync(path.join(ROOT, 'lib', 'skill', 'original', 'SKILL.md')), false);
  const source = readFileSync(INDEX_FILE, 'utf8');
  assert.doesNotMatch(source, /parseSkillDocument|SKILL_FILE|readFileSync\(SKILL_FILE/);
  assert.doesNotMatch(source, /ctx\.skills\.register\(/);
});

test('override parser and mutating-tool classification', () => {
  assert.deepEqual(parseOverrideArgs('on'), { mode: 'on', skill: null });
  assert.deepEqual(parseOverrideArgs('off'), { mode: 'off', skill: null });
  assert.deepEqual(parseOverrideArgs('follow'), { mode: 'follow', skill: null });
  assert.deepEqual(parseOverrideArgs('skill dsh-doc'), { mode: 'skill', skill: 'dsh-doc' });
  assert.equal(parseOverrideArgs('skill Bad_Name'), null);
  assert.equal(parseOverrideArgs('nonsense'), null);
  for (const safe of ['read', 'glob', 'grep', 'web_search', 'grill_round', PLAN_TOOL_NAME, 'ask_user_question']) assert.equal(isMutatingTool(safe), false, safe);
  for (const mutating of ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'job_kill']) assert.equal(isMutatingTool(mutating), true, mutating);
});

test('controller migrates v1 state and persists v4 defaults across instances', async () => {
  await withTempDir(async (dir) => {
    const legacy = createGrillingController({ dataDir: dir });
    await legacy.update({ defaultEnabled: true, defaultSkill: 'grilling' });
    const onDisk = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(onDisk.version, STATE_VERSION);
    const reopened = createGrillingController({ dataDir: dir });
    assert.equal(reopened.snapshot().defaultEnabled, true);
    assert.equal(reopened.snapshot().defaultSkill, 'grilling');
    assert.equal(reopened.snapshot().gateScope, 'grilling');
    assert.equal(reopened.snapshot().optionsLanguage, 'auto');
    assert.equal(reopened.snapshot().summaryConfirm, true);
    assert.equal(reopened.snapshot().floatingBallEnabled, true);
  });
});

test('global defaults: prompt section follows normal sessions, isolates subagents, and persists via HTTP', async () => {
  await withTempDir(async (dir) => {
    const providers = new Map([['dsh-doc', makeProviderSkill('dsh-doc')]]);
    const normal = makeSession('s-normal');
    const child = makeSession('s-sub', [], 'subagent');
    const sessions = new Map([[normal.id, normal], [child.id, child]]);
    const fake = createFakeContext(dir, { providers, sessions });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      assert.equal(promptText(fake, normal), '');
      assert.equal(promptText(fake, child), '');
      let res = await fetch(`${server.baseUrl}${API_PREFIX}/state?sessionId=s-normal`);
      let state = await res.json();
      assert.equal(state.displayName, DISPLAY_NAME);
      assert.equal(state.defaultEnabled, false);
      assert.equal(state.session.enabled, false);
      assert.equal(state.session.gateActive, false);
      res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'dsh-doc' }) });
      assert.equal(res.status, 200);
      state = await res.json();
      assert.equal(state.defaultEnabled, true);
      assert.equal(state.defaultSkill, 'dsh-doc');
      await new Promise((r) => setTimeout(r, 30));
      assert.match(promptText(fake, normal), /Persistent mode: dsh-doc/);
      assert.equal(promptText(fake, child), '', 'subagent never inherits the mode');
      // A newly opened session inherits global defaults.
      const fresh = makeSession('s-fresh');
      fake.sessions.set(fresh.id, fresh);
      assert.match(promptText(fake, fresh), /Persistent mode: dsh-doc/);
      // Persisted to disk and survives a fresh plugin instance.
      fake.dispose();
      const reloaded = createGrillingController({ dataDir: dir });
      assert.equal(reloaded.snapshot().defaultEnabled, true);
      assert.equal(reloaded.snapshot().defaultSkill, 'dsh-doc');
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('per-session override is written to the session log, does not touch other sessions or global defaults, and forks inherit', async () => {
  await withTempDir(async (dir) => {
    const providers = new Map([['dsh-doc', makeProviderSkill('dsh-doc')], ['office', makeProviderSkill('office')], ['grilling', makeProviderSkill('grilling')]]);
    const a = makeSession('s-a');
    const b = makeSession('s-b');
    const sessions = new Map([[a.id, a], [b.id, b]]);
    const agents = new Map([[a.id, { session: a }], [b.id, { session: b }]]);
    const fake = createFakeContext(dir, { providers, sessions, agents });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    const post = async (body) => {
      const res = await fetch(`${server.baseUrl}${API_PREFIX}/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    try {
      await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'grilling' }) });
      let result = await post({ sessionId: 's-a', action: 'off' });
      assert.equal(result.status, 200);
      assert.equal(result.body.session.override.mode, 'off');
      assert.equal(result.body.session.enabled, false);
      assert.ok(a.events.some((e) => e.type === 'command/run' && e.data.name === COMMAND_NAME && e.data.args === 'off'));
      assert.equal(promptText(fake, a), '');
      assert.match(promptText(fake, b), /Persistent mode: grilling/, 'session B still follows global defaults');
      result = await post({ sessionId: 's-a', action: 'skill', skill: 'office' });
      assert.equal(result.body.session.override.mode, 'skill');
      assert.equal(result.body.session.skill, 'office');
      assert.match(promptText(fake, a), /Persistent mode: office/);
      assert.match(promptText(fake, b), /Persistent mode: grilling/);
      // Fork copies the event log up to the fork point; the child inherits the effective override.
      const forked = makeSession('s-fork', a.events.map((e) => ({ ...e })));
      fake.sessions.set(forked.id, forked);
      assert.match(promptText(fake, forked), /Persistent mode: office/);
      // Parent changes later do not affect the fork.
      result = await post({ sessionId: 's-a', action: 'follow' });
      assert.equal(result.body.session.override.mode, 'follow');
      assert.match(promptText(fake, a), /Persistent mode: grilling/);
      assert.match(promptText(fake, forked), /Persistent mode: office/);
      // Global defaults were never changed by session actions.
      const state = await (await fetch(`${server.baseUrl}${API_PREFIX}/state?sessionId=s-b`)).json();
      assert.equal(state.defaultEnabled, true);
      assert.equal(state.defaultSkill, 'grilling');
      // Invalid skill and subagent targets are rejected.
      assert.equal((await post({ sessionId: 's-a', action: 'skill', skill: 'missing-skill' })).status, 404);
      const sub = makeSession('s-sub', [], 'subagent');
      fake.sessions.set(sub.id, sub);
      fake.agents.set(sub.id, { session: sub });
      assert.equal((await post({ sessionId: 's-sub', action: 'on' })).status, 409);
      assert.equal(promptText(fake, sub), '');
      // Inactive sessions cannot receive an override.
      assert.equal((await post({ sessionId: 's-offline', action: 'on' })).status, 409);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('summaryConfirm=false adds the skip-summary override and floatingBallEnabled persists', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sub = makeSession('s-sub', [], 'subagent');
    const providers = new Map([['grilling', makeProviderSkill('grilling')]]);
    const fake = createFakeContext(dir, { providers, sessions: new Map([[normal.id, normal], [sub.id, sub]]) });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      const post = (body) => fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      let res = await post({ defaultEnabled: true, defaultSkill: 'grilling', summaryConfirm: false, floatingBallEnabled: false });
      assert.equal(res.status, 200);
      let state = await res.json();
      assert.equal(state.summaryConfirm, false);
      assert.equal(state.floatingBallEnabled, false);
      let prompt = promptText(fake, normal);
      assert.match(prompt, /总结确认已关闭/);
      assert.match(prompt, /grilling_submit_plan/);
      assert.equal(promptText(fake, sub), '');
      // Persisted to disk with the new version.
      const onDisk = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
      assert.equal(onDisk.version, STATE_VERSION);
      assert.equal(onDisk.summaryConfirm, false);
      assert.equal(onDisk.floatingBallEnabled, false);
      // Turning the summary confirmation back on removes the override.
      res = await post({ summaryConfirm: true, floatingBallEnabled: true });
      assert.equal(res.status, 200);
      state = await res.json();
      assert.equal(state.summaryConfirm, true);
      assert.equal(state.floatingBallEnabled, true);
      prompt = promptText(fake, normal);
      assert.doesNotMatch(prompt, /总结确认已关闭/);
      // Invalid values are rejected.
      assert.equal((await post({ summaryConfirm: 'off' })).status, 400);
      assert.equal((await post({ floatingBallEnabled: 0 })).status, 400);
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('gateScope=all activates the hard gate for every enabled mode except subagents and language option is persisted', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-normal');
    const sub = makeSession('s-sub', [], 'subagent');
    const providers = new Map([['grilling', makeProviderSkill('grilling')]]);
    const fake = createFakeContext(dir, { providers, sessions: new Map([[normal.id, normal], [sub.id, sub]]) });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    try {
      let res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, gateScope: 'all', optionsLanguage: 'en' }) });
      assert.equal(res.status, 200);
      let state = await res.json();
      assert.equal(state.gateScope, 'all');
      assert.equal(state.optionsLanguage, 'en');
      assert.match(promptText(fake, normal), /hard gate/i);
      assert.equal(promptText(fake, sub), '');
      // With the mode globally off, "all modes" leaves no gate behind either.
      res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: false }) });
      assert.equal(res.status, 200);
      assert.equal(promptText(fake, normal), '');
      assert.equal(promptText(fake, sub), '');
      // Invalid values are rejected.
      res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gateScope: 'sometimes' }) });
      assert.equal(res.status, 400);
      res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ optionsLanguage: 'fr' }) });
      assert.equal(res.status, 400);
      const list = await (await fetch(`${server.baseUrl}${API_PREFIX}/skills`)).json();
      assert.ok(list.skills.some((s) => s.name === 'grilling' && s.builtin === false && s.provider === 'filesystem'));
    } finally {
      fake.dispose();
      await server.close();
    }
    assert.deepEqual(server.unexpected, []);
  });
});

test('default gateScope=grilling only hard-gates the grilling skill; other skills run without the gate', async () => {
  await withTempDir(async (dir) => {
    const providers = new Map([['office', makeProviderSkill('office')], ['grilling', makeProviderSkill('grilling')]]);
    const normal = makeSession('s-normal');
    const fake = createFakeContext(dir, { providers, sessions: new Map([[normal.id, normal]]), agents: new Map([[normal.id, { session: normal }]]) });
    apply(fake.ctx, { dataDir: dir });
    const server = await startServer(fake.routes);
    const post = async (pathname, body) => {
      const res = await fetch(`${server.baseUrl}${API_PREFIX}${pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    try {
      let result = await post('/defaults', { defaultEnabled: true, defaultSkill: 'grilling' });
      assert.equal(result.status, 200);
      assert.equal(result.body.gateScope, 'grilling');
      // Global grilling mode: gate is active while unapproved.
      let state = await (await fetch(`${server.baseUrl}${API_PREFIX}/state?sessionId=s-normal`)).json();
      assert.equal(state.session.gateActive, true);
      assert.equal(state.session.approved, false);
      assert.match(promptText(fake, normal), /先问后做 · 硬门禁/);
      // Per-session override to a non-grilling skill: skill injected, gate off.
      result = await post('/session', { sessionId: 's-normal', action: 'skill', skill: 'office' });
      assert.equal(result.status, 200);
      assert.equal(result.body.session.gateActive, false);
      assert.equal(result.body.session.approved, true);
      const officePrompt = promptText(fake, normal);
      assert.match(officePrompt, /Persistent mode: office/);
      assert.doesNotMatch(officePrompt, /硬门禁/);
      // Switching back to grilling re-arms the gate (no approval yet after the last user message).
      result = await post('/session', { sessionId: 's-normal', action: 'skill', skill: 'grilling' });
      assert.equal(result.status, 200);
      assert.equal(result.body.session.gateActive, true);
      assert.equal(result.body.session.approved, false);
      assert.match(promptText(fake, normal), /先问后做 · 硬门禁/);
      // Turning the mode off leaves no gate behind with the default scope.
      result = await post('/session', { sessionId: 's-normal', action: 'off' });
      assert.equal(result.body.session.gateActive, false);
      assert.equal(result.body.session.approved, true);
      assert.equal(promptText(fake, normal), '');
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
    let approve = true;
    let lastAsk = null;
    const userQuestions = {
      async ask(request) { lastAsk = request; return { answers: [{ id: request.questions[0].id, selected: [approve ? request.questions[0].options[0].label : request.questions[0].options[1].label] }] }; },
    };
    const providers = new Map([['grilling', makeProviderSkill('grilling')]]);
    const fake = createFakeContext(dir, { providers, sessions, userQuestions });
    apply(fake.ctx, { dataDir: dir });
    const pre = fake.hooks.get('tools/pre-execute');
    assert.equal(pre.length, 1);
    const next = async () => ({ kind: 'allow' });
    const exec = (name, session) => ({ name, agent: { session }, arguments: {}, signal: new AbortController().signal });
    try {
      // Gate off by default: mutating tool allowed.
      assert.deepEqual(await pre[0](exec('write', normal), next), { kind: 'allow' });
      const server = await startServer(fake.routes);
      try {
        await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'grilling' }) });
      } finally { await server.close(); }
      const denied = await pre[0](exec('write', normal), next);
      assert.equal(denied.kind, 'deny');
      assert.match(denied.reason, /Hard gate|硬门禁/);
      assert.deepEqual(await pre[0](exec('read', normal), next), { kind: 'allow' });
      assert.deepEqual(await pre[0](exec('write', sub), next), { kind: 'allow' }, 'subagents bypass the gate');
      // The plan tool asks through the native question service.
      const planTool = fake.tools.get(PLAN_TOOL_NAME);
      const approved = await planTool.execute({ title: 'Upgrade', plan: 'Do the work', files: ['a.js'] }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.equal(approved.grilling_plan_result, true);
      assert.equal(approved.approved, true);
      assert.equal(lastAsk.questions[0].options[0].label, '批准执行');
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
      const asked = await questionTool.execute({ questions: [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }] }, { agent: { session: normal }, signal: new AbortController().signal });
      assert.deepEqual(asked.answers, [{ id: 'q1', selected: ['B'] }]);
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
    const providers = new Map([['grilling', makeProviderSkill('grilling')]]);
    const fake = createFakeContext(dir, { providers, sessions, existingTools });
    apply(fake.ctx, { dataDir: dir });
    try {
      assert.equal(existingTools.get('grill_round'), native, 'foreign tool must stay untouched');
      assert.ok(fake.tools.has('grilling_round'), 'fallback passthrough tool is registered');
      assert.ok(!fake.tools.has('grill_round'), 'our plugin must not claim the occupied name');
      const server = await startServer(fake.routes);
      try {
        const res = await fetch(`${server.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'grilling' }) });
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

test('pure plugin loads without any bundled skill, lists only real provider skills, and works once an external grilling skill is installed', async () => {
  await withTempDir(async (dir) => {
    const normal = makeSession('s-pure');
    const sessions = new Map([[normal.id, normal]]);
    const agents = new Map([[normal.id, { session: normal }]]);

    // 1) No skill provider installed at all: the plugin still loads, but reports grilling as unavailable.
    const bare = createFakeContext(dir, { sessions, agents });
    apply(bare.ctx, { dataDir: dir });
    await new Promise((r) => setTimeout(r, 30));
    const server1 = await startServer(bare.routes);
    try {
      const list = await (await fetch(`${server1.baseUrl}${API_PREFIX}/skills`)).json();
      assert.deepEqual(list.skills, [], 'plugin must not fabricate a built-in grilling entry');
      const state = await (await fetch(`${server1.baseUrl}${API_PREFIX}/state?sessionId=s-pure`)).json();
      assert.equal(state.defaultSkill, 'grilling');
      assert.equal(state.defaultActive.available, false);
      // Picking the missing skill explicitly is rejected as not found...
      let res = await fetch(`${server1.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'grilling' }) });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).error, 'skill_not_found');
      // ...while turning the mode on while the current default is unavailable reports it as unavailable.
      res = await fetch(`${server1.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true }) });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error, 'skill_unavailable');
      assert.equal(bare.registeredSkills.size, 0, 'plugin must never register skills');
      assert.equal(promptText(bare, normal), '');
    } finally {
      bare.dispose();
      await server1.close();
    }
    assert.deepEqual(server1.unexpected, []);

    // 2) An external grilling skill is installed: the same plugin picks it up and the hard gate works.
    const providers = new Map([['grilling', makeProviderSkill('grilling')]]);
    const fake = createFakeContext(dir, { providers, sessions, agents });
    apply(fake.ctx, { dataDir: dir, revalidateIntervalMs: 0 });
    const server2 = await startServer(fake.routes);
    try {
      const list = await (await fetch(`${server2.baseUrl}${API_PREFIX}/skills`)).json();
      assert.deepEqual(list.skills.map((s) => s.name), ['grilling']);
      assert.equal(list.skills[0].builtin, false);
      assert.equal(list.skills[0].provider, 'filesystem');
      const res = await fetch(`${server2.baseUrl}${API_PREFIX}/defaults`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEnabled: true, defaultSkill: 'grilling' }) });
      assert.equal(res.status, 200);
      await new Promise((r) => setTimeout(r, 30));
      const prompt = promptText(fake, normal);
      assert.match(prompt, /Persistent mode: grilling/);
      assert.match(prompt, /# grilling body/);
      assert.match(prompt, /硬门禁/);
      assert.equal(fake.registeredSkills.size, 0, 'plugin still registers nothing');
    } finally {
      fake.dispose();
      await server2.close();
    }
    assert.deepEqual(server2.unexpected, []);
  });
});

test('client registers the floating ball, settings section, plan tool view and answered-bubble node', () => {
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
  const sidebarEntry = registered.find((r) => r.options.name === 'sidebar.panellist' && r.options.id === 'grilling');
  assert.equal(sidebarEntry.options.order, 900);
  assert.equal(sidebarEntry.options.label, '先问后做');
  const mainEntry = registered.find((r) => r.options.name === 'main' && r.options.key === 'grilling');
  assert.equal(typeof mainEntry.component, 'function');
  assert.match(code, /grilling-edge-tab/);
  assert.match(code, /localStorage\.setItem\(POS_KEY/);
  assert.match(code, /createPortal/);
  assert.ok(code.includes('先问后做') && code.includes('Ask First') && code.includes('跟随界面') && code.includes('恢复跟随全局'));
  assert.match(code, /function SummaryConfirmDialog/);
  assert.match(code, /grilling-modal-layer/);
  assert.match(code, /summaryConfirm/);
  assert.match(code, /floatingBallEnabled/);
  assert.match(code, /summaryConfirm: data\.summaryConfirm !== false/);
  assert.match(code, /floatingBallEnabled: data\.floatingBallEnabled !== false/);
  assert.match(code, /snap\.defaults\?\.floatingBallEnabled === false/);
});
