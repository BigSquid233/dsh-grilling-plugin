/**
 * Host half of the "先问后做 / Ask First" plugin (package id @local/dsh-grilling).
 * The plugin ships no skills of its own: every skill it injects is resolved
 * from the host's skill registry (`ctx.skills`), so the user is free to pick
 * any installed skill (the default name `grilling` is only a name).
 *
 * Responsibilities:
 *   1. persisted profile defaults (defaultEnabled, defaultSkill, gateScope, optionsLanguage);
 *   2. per-session overrides persisted in the session log through the `askfirst` command;
 *   3. a dynamic system-prompt section that injects the effective skill for each session
 *      (fork inherits, subagents are always isolated);
 *   4. two tools: `grill_round` (thin passthrough to the native clickable question card)
 *      and `grilling_submit_plan` (written plan confirmation card);
 *   5. a `tools/pre-execute` hard gate that denies mutating tools until the current plan is approved;
 *   6. the same-origin HTTP API used by the Web UI.
 */
import { readFileSync } from 'node:fs';
import { mkdir, rm, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const name = 'dsh-grilling';
export const inject = ['skills', 'webServer', 'systemPrompt', 'tools', 'commands'];

export const PLUGIN_ID = '@local/dsh-grilling';
export const DISPLAY_NAME = '先问后做';
export const DISPLAY_NAME_EN = 'Ask First';
export const SKILL_NAME = 'grilling';
export const DEFAULT_SKILL = SKILL_NAME;
export const API_PREFIX = '/grilling/api';
export const PROMPT_SECTION_NAME = 'dsh-grilling:mode';
export const PROMPT_SECTION_ORDER = 10300;
export const STATE_VERSION = 4;
export const COMMAND_NAME = 'askfirst';
export const PLAN_TOOL_NAME = 'grilling_submit_plan';
export const QUESTION_TOOL_NAME = 'grill_round';
export const QUESTION_TOOL_FALLBACK_NAMES = ['grilling_round', 'ask_first_round'];
export const GATE_SCOPES = ['grilling', 'all'];
export const OPTIONS_LANGUAGES = ['auto', 'zh', 'en'];

const MAX_BODY_BYTES = 4096;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_NAME_LENGTH = 64;
const REVALIDATE_INTERVAL_MS = 4000;

const REPLACEMENT_NOTICE =
  '[dsh-grilling] The persistent mode skill or its effective state changed. Follow the instructions below from here on.';
const RETIREMENT_NOTICE =
  '[dsh-grilling] Persistent mode is now off for this session. Stop following the previously injected mode skill and resume your normal behavior, unless a hard gate is still active.';

export function isValidSkillName(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SKILL_NAME_LENGTH &&
    SKILL_NAME_PATTERN.test(value)
  );
}

export function resolveOptionsLanguage(preference) {
  return OPTIONS_LANGUAGES.includes(preference) ? preference : 'auto';
}

export function resolveLanguage(preference) {
  return resolveOptionsLanguage(preference) === 'en' ? 'en' : 'zh';
}

/** Persisted profile defaults. Old state.json files (enabled/skill) migrate to defaultEnabled/defaultSkill. */
export function createGrillingController({ dataDir, logger = console } = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new TypeError('createGrillingController requires a dataDir');
  }
  const statePath = path.join(dataDir, 'state.json');
  let state = {
    defaultEnabled: false,
    defaultSkill: DEFAULT_SKILL,
    gateScope: 'grilling',
    optionsLanguage: 'auto',
    summaryConfirm: true,
    floatingBallEnabled: true,
    updatedAt: null,
  };

  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    const defaultEnabled =
      typeof parsed?.defaultEnabled === 'boolean'
        ? parsed.defaultEnabled
        : typeof parsed?.enabled === 'boolean'
          ? parsed.enabled
          : false;
    let defaultSkill = DEFAULT_SKILL;
    const rawSkill = parsed?.defaultSkill ?? parsed?.skill;
    if (rawSkill !== undefined) {
      if (isValidSkillName(rawSkill)) defaultSkill = rawSkill;
      else logger?.warn?.(`[dsh-grilling] Ignoring invalid skill in state file; using "${DEFAULT_SKILL}"`);
    }
    state = {
      defaultEnabled,
      defaultSkill,
      gateScope: GATE_SCOPES.includes(parsed?.gateScope) ? parsed.gateScope : 'grilling',
      optionsLanguage: resolveOptionsLanguage(parsed?.optionsLanguage),
      summaryConfirm: typeof parsed?.summaryConfirm === 'boolean' ? parsed.summaryConfirm : true,
      floatingBallEnabled: typeof parsed?.floatingBallEnabled === 'boolean' ? parsed.floatingBallEnabled : true,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    };
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      logger?.warn?.(`[dsh-grilling] Ignoring unreadable state file: ${error?.message ?? error}`);
    }
  }

  let writeChain = Promise.resolve();
  let revision = 0;

  function snapshot() {
    return {
      defaultEnabled: state.defaultEnabled,
      defaultSkill: state.defaultSkill,
      gateScope: state.gateScope,
      optionsLanguage: state.optionsLanguage,
      summaryConfirm: state.summaryConfirm,
      floatingBallEnabled: state.floatingBallEnabled,
      updatedAt: state.updatedAt,
    };
  }

  async function persist(next) {
    await mkdir(dataDir, { recursive: true });
    const tempPath = `${statePath}.${process.pid}.${Date.now()}.${revision++}.tmp`;
    const payload =
      JSON.stringify(
        {
          version: STATE_VERSION,
          defaultEnabled: next.defaultEnabled,
          defaultSkill: next.defaultSkill,
          gateScope: next.gateScope,
          optionsLanguage: next.optionsLanguage,
          summaryConfirm: next.summaryConfirm,
          floatingBallEnabled: next.floatingBallEnabled,
          updatedAt: next.updatedAt,
        },
        null,
        2,
      ) + '\n';
    try {
      await writeFile(tempPath, payload, { encoding: 'utf8', flag: 'wx' });
      await rename(tempPath, statePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  function update(patch = {}) {
    const task = writeChain.then(async () => {
      const next = {
        defaultEnabled:
          typeof patch.defaultEnabled === 'boolean' ? patch.defaultEnabled : state.defaultEnabled,
        defaultSkill: patch.defaultSkill !== undefined ? patch.defaultSkill : state.defaultSkill,
        gateScope: patch.gateScope !== undefined ? patch.gateScope : state.gateScope,
        optionsLanguage: patch.optionsLanguage !== undefined ? patch.optionsLanguage : state.optionsLanguage,
        summaryConfirm:
          typeof patch.summaryConfirm === 'boolean' ? patch.summaryConfirm : state.summaryConfirm,
        floatingBallEnabled:
          typeof patch.floatingBallEnabled === 'boolean' ? patch.floatingBallEnabled : state.floatingBallEnabled,
        updatedAt: new Date().toISOString(),
      };
      if (typeof next.defaultEnabled !== 'boolean') throw new TypeError('defaultEnabled must be a boolean');
      if (!isValidSkillName(next.defaultSkill)) throw new TypeError('defaultSkill must be a valid skill name');
      if (!GATE_SCOPES.includes(next.gateScope)) throw new TypeError('gateScope must be "grilling" or "all"');
      if (!OPTIONS_LANGUAGES.includes(next.optionsLanguage)) throw new TypeError('optionsLanguage is invalid');
      if (typeof next.summaryConfirm !== 'boolean') throw new TypeError('summaryConfirm must be a boolean');
      if (typeof next.floatingBallEnabled !== 'boolean') throw new TypeError('floatingBallEnabled must be a boolean');
      await persist(next);
      state = next;
      return snapshot();
    });
    writeChain = task.catch(() => {});
    return task;
  }

  // Backwards-compatible helpers.
  const setEnabled = (enabled) => {
    if (typeof enabled !== 'boolean') return Promise.reject(new TypeError('enabled must be a boolean'));
    return update({ defaultEnabled: enabled });
  };
  const setSkill = (skill) => {
    if (!isValidSkillName(skill)) return Promise.reject(new TypeError('skill must be a valid skill name'));
    return update({ defaultSkill: skill });
  };

  return { statePath, snapshot, update, setEnabled, setSkill, flush: () => writeChain };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(req) {
  let size = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) throw new HttpError(413, 'Request body is too large');
  if (size === 0) throw new HttpError(400, 'Request body is required');
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return parsed;
}

function isSameOrigin(req) {
  const origin = req.headers?.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      return new URL(origin).host.toLowerCase() === String(req.headers?.host ?? '').toLowerCase();
    } catch {
      return false;
    }
  }
  const site = req.headers?.['sec-fetch-site'];
  return !(typeof site === 'string' && site === 'cross-site');
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  res.end(payload);
}

export function resolveDataDir(config, env = process.env) {
  if (typeof config?.dataDir === 'string' && config.dataDir.trim().length > 0) return config.dataDir;
  if (typeof env?.DSH_PROFILE_DIR === 'string' && env.DSH_PROFILE_DIR.trim().length > 0) {
    return path.join(env.DSH_PROFILE_DIR, '.dsh-grilling');
  }
  const home =
    typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim().length > 0
      ? env.DSH_HOME
      : path.join(os.homedir(), '.dsh');
  return path.join(home, 'plugin-data', 'dsh-grilling');
}

export function wrapSkillPrompt(name, definition) {
  const lines = [
    `# Persistent mode: ${name}`,
    '',
    `The user has enabled the "${name}" skill as a persistent mode for this conversation. Its instructions below apply to every request until the user turns the mode off or switches to another skill, whether or not "${name}" is mentioned explicitly. Follow them together with your other instructions.`,
  ];
  const base = definition.resourceBase;
  if (base && base.kind === 'directory' && typeof base.path === 'string' && base.path.length > 0) {
    lines.push(
      '',
      `Relative resource paths referenced by this skill resolve against: ${base.path}${typeof base.host === 'string' ? ` (host: ${base.host})` : ''}`,
    );
  } else if (base && base.kind === 'url' && typeof base.url === 'string' && base.url.length > 0) {
    lines.push('', `Relative resource paths referenced by this skill resolve against: ${base.url}`);
  } else if (base && base.kind === 'opaque' && typeof base.description === 'string' && base.description.length > 0) {
    lines.push('', `Resource base for this skill: ${base.description}`);
  }
  lines.push('', '---', '', String(definition.content).trim());
  return lines.join('\n');
}

/** Parse the argument of `/askfirst` or a session override action. */
export function parseOverrideArgs(raw) {
  const text = String(raw ?? '').trim();
  if (text === '' || text === 'follow' || text === 'reset') return { mode: 'follow', skill: null };
  if (text === 'on') return { mode: 'on', skill: null };
  if (text === 'off') return { mode: 'off', skill: null };
  const match = /^skill(?:\s+|=)(.+)$/i.exec(text);
  if (match) {
    const skill = match[1].trim();
    if (isValidSkillName(skill)) return { mode: 'skill', skill };
  }
  return null;
}

/** Tools that never mutate workspace state and stay callable while the gate is closed. */
const SAFE_TOOLS = new Set([
  PLAN_TOOL_NAME,
  QUESTION_TOOL_NAME,
  ...QUESTION_TOOL_FALLBACK_NAMES,
  'ask_user_question',
  'read',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'job_list',
  'job_output',
  'skill',
  'todo_write',
  'present',
  'get_goal',
  'list_agents',
  'wait_agent',
  'search_context',
]);

export function isMutatingTool(toolName) {
  const n = String(toolName ?? '');
  if (SAFE_TOOLS.has(n)) return false;
  if (/^(read|list|get|search|find|inspect|show|view)_/i.test(n)) return false;
  // Unknown or write-capable tools are treated as mutating while the gate is closed.
  return true;
}

function gateInstructions(lang, questionToolName = QUESTION_TOOL_NAME) {
  if (lang === 'en') {
    return [
      '# Ask First hard gate',
      `- Use the \`${questionToolName}\` tool for every round of questions to the user; it opens DSH's native clickable question card. Do not write the questions as plain chat text instead.`,
      '- Before any mutating tool (writing or editing files, running commands or code, changing the workspace), you MUST call `grilling_submit_plan` with the complete written plan and wait for the user to approve it in the confirmation card.',
      '- Before approval, the host hard gate rejects every mutating tool call. Do not try to bypass it. If the plan is rejected, revise it and submit again.',
    ].join('\n');
  }
  return [
    '# 先问后做 · 硬门禁',
    `- 每一轮向用户提问都必须调用 \`${questionToolName}\` 工具，它会打开 DSH 原生可点击提问卡；不要改用纯文本提问。`,
    '- 在调用任何变更类工具（写文件、改文件、执行命令或代码、改动工作区）之前，必须先调用 `grilling_submit_plan` 提交完整的书面计划，并等待用户在确认卡里点击批准。',
    '- 批准之前，宿主硬门禁会拒绝所有变更类工具调用，不要尝试绕过。如果计划被要求修改，请修订后重新提交。',
  ].join('\n');
}

function fallbackSkillPrompt(name, lang) {
  if (lang === 'en') {
    return `# Persistent mode: ${name}\n\nThe "${name}" skill is selected as this session's persistent mode, but its body is still loading. Keep following the Ask First hard gate below; the full skill instructions will be injected in the next step.`;
  }
  return `# 常驻模式：${name}\n\n当前会话已选择技能「${name}」作为常驻模式，正文仍在加载。请继续遵守下面的「先问后做」硬门禁；完整技能指令会在下一步注入。`;
}

function summaryConfirmOverride(lang) {
  if (lang === 'en') {
    return [
      '# Ask First · Final summary confirmation is OFF',
      '- Do NOT ask the user to confirm a final summary of settled decisions after the question rounds.',
      '- Once every decision is settled, move straight to the next step: if the Ask First hard gate is active, call `grilling_submit_plan` directly with the complete plan; otherwise proceed with the work.',
    ].join('\n');
  }
  return [
    '# 先问后做 · 总结确认已关闭',
    '- 问答轮次全部结束后，不要再做最后的「总结确认」（不要先汇总共识并请用户确认）。',
    '- 所有决策敲定后直接进入下一步：若「先问后做」硬门禁开启，直接调用 `grilling_submit_plan` 提交完整计划；否则直接开始执行。',
  ].join('\n');
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  // The exact name is `grill_round` unless DSH (or another plugin) already
  // owns that name in the global tool layer; then a fallback name is used.
  let questionToolName = QUESTION_TOOL_NAME;
  const dataDir = resolveDataDir(config);
  const controller = createGrillingController({ dataDir, logger });
  const revalidateIntervalMs =
    typeof config?.revalidateIntervalMs === 'number' &&
    Number.isFinite(config.revalidateIntervalMs) &&
    config.revalidateIntervalMs >= 0
      ? config.revalidateIntervalMs
      : REVALIDATE_INTERVAL_MS;

  let disposed = false;
  let lastRevalidateAt = 0;
  let planCounter = 0;
  /** @type {Map<string, {available:boolean,error:string|null,prompt:string,description?:string,at:number}>} */
  const skillCache = new Map();
  /** @type {Map<string, Promise<any>>} */
  const loadingSkills = new Map();
  /** Latest override applied through the command handler in this process. */
  const memoryOverrides = new Map();

  function service(name) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name];
    } catch {
      return undefined;
    }
  }

  function resolveCwd() {
    try {
      const svc = service('workingDirectory');
      const dir = svc?.defaultDirectory;
      return typeof dir === 'string' && dir.length > 0 ? dir : undefined;
    } catch {
      return undefined;
    }
  }

  async function loadSkill(skillName) {
    try {
      const options = {};
      const cwd = resolveCwd();
      if (cwd !== undefined) options.cwd = cwd;
      if (!ctx.skills || typeof ctx.skills.get !== 'function') {
        return { name: skillName, available: false, error: 'not_found', prompt: '' };
      }
      const definition = await ctx.skills.get(skillName, options);
      if (!definition) return { name: skillName, available: false, error: 'not_found', prompt: '' };
      const content = typeof definition.content === 'string' ? definition.content.trim() : '';
      if (content.length === 0) return { name: skillName, available: false, error: 'empty', prompt: '' };
      return {
        name: skillName,
        available: true,
        error: null,
        prompt: wrapSkillPrompt(skillName, definition),
        description: typeof definition.description === 'string' ? definition.description : '',
      };
    } catch (error) {
      logger?.warn?.(`[dsh-grilling] Failed to load skill "${skillName}": ${error?.message ?? error}`);
      return { name: skillName, available: false, error: 'load_failed', prompt: '' };
    }
  }

  async function ensureSkill(skillName, { force = false } = {}) {
    if (!isValidSkillName(skillName)) {
      return { name: skillName, available: false, error: 'invalid', prompt: '', at: 0 };
    }
    const cached = skillCache.get(skillName);
    if (!force && cached && Date.now() - cached.at < revalidateIntervalMs) return cached;
    if (loadingSkills.has(skillName)) return loadingSkills.get(skillName);
    const task = loadSkill(skillName)
      .then((loaded) => {
        const entry = { ...loaded, at: Date.now() };
        if (!disposed) skillCache.set(skillName, entry);
        return entry;
      })
      .finally(() => loadingSkills.delete(skillName));
    loadingSkills.set(skillName, task);
    return task;
  }

  function activeInfo(skillName) {
    const entry = skillCache.get(skillName);
    return {
      name: skillName ?? null,
      available: entry?.available === true,
      error: entry?.error ?? null,
      description: entry?.description ?? '',
    };
  }

  async function syncAll({ force = false } = {}) {
    if (disposed) return;
    const snap = controller.snapshot();
    await ensureSkill(snap.defaultSkill, { force });
    // Refresh other cached skills lazily in the background.
    for (const [cachedName, entry] of Array.from(skillCache.entries())) {
      if (cachedName === snap.defaultSkill) continue;
      if (force || Date.now() - entry.at >= revalidateIntervalMs) void ensureSkill(cachedName, { force: true });
    }
    lastRevalidateAt = Date.now();
  }

  function maybeRevalidate() {
    if (disposed) return;
    if (Date.now() - lastRevalidateAt < revalidateIntervalMs) return;
    lastRevalidateAt = Date.now();
    void syncAll({ force: true });
  }

  function getSession(sessionId) {
    const sessions = service('sessions');
    try {
      return sessions?.get?.(sessionId);
    } catch {
      return undefined;
    }
  }

  function isSubagentSession(session) {
    return session?.header?.origin === 'subagent' || session?.origin === 'subagent';
  }

  function readEvents(session) {
    try {
      return typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    } catch {
      return [];
    }
  }

  function eventSeq(event, fallback = 0) {
    return typeof event?.seq === 'number' ? event.seq : fallback;
  }

  /** Fold command/run override events and plan approval results from one session log. */
  function analyzeSession(session, sessionId) {
    const events = readEvents(session);
    let override = { mode: 'follow', skill: null };
    let lastUserSeq = -1;
    let approval = null;
    let index = 0;
    for (const event of events) {
      index += 1;
      if (!event || typeof event !== 'object') continue;
      const seq = eventSeq(event, index);
      if (event.type === 'command/run') {
        const data = event.data ?? {};
        if (data.name !== COMMAND_NAME) continue;
        const kind = data.source?.kind;
        if (typeof kind === 'string' && kind !== 'user') continue;
        const parsed = parseOverrideArgs(data.args ?? data.rawInput ?? '');
        if (parsed) override = parsed;
      } else if (event.type === 'user/message') {
        const message = event.data?.message ?? event.data;
        const role = message?.role ?? 'user';
        const kind = message?.source?.kind ?? 'user';
        if (role === 'user' && kind === 'user') lastUserSeq = seq;
      } else if (event.type === 'tool/result') {
        const message = event.data?.message;
        if (!message || message.role !== 'tool' || message.isError === true) continue;
        const content = Array.isArray(message.content) ? message.content : [];
        for (const part of content) {
          if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
          let value;
          try {
            value = JSON.parse(part.text);
          } catch {
            continue;
          }
          if (value && typeof value === 'object' && value.grilling_plan_result === true) {
            approval = { approved: value.approved === true, planId: value.planId ?? null, seq };
          }
        }
      }
    }
    const mem = memoryOverrides.get(sessionId);
    if (mem) override = mem;
    const approved = approval !== null && approval.approved === true && approval.seq > lastUserSeq;
    return { override, approval, approved, lastUserSeq, eventCount: events.length };
  }

  /** Effective state for one session: global defaults -> session override -> subagent isolation. */
  function effectiveState(sessionId) {
    const snap = controller.snapshot();
    const session = sessionId ? getSession(sessionId) : undefined;
    if (isSubagentSession(session)) {
      return {
        sessionId: sessionId ?? null,
        found: Boolean(session),
        subagent: true,
        override: { mode: 'follow', skill: null },
        source: 'global',
        enabled: false,
        skill: null,
        effectiveSkill: null,
        gateActive: false,
        approved: true,
        defaults: snap,
      };
    }
    const analysis = sessionId
      ? analyzeSession(session, sessionId)
      : { override: { mode: 'follow', skill: null }, approval: null, approved: false };
    const override = analysis.override;
    let enabled;
    let effectiveSkill;
    if (override.mode === 'off') {
      enabled = false;
      effectiveSkill = null;
    } else if (override.mode === 'on') {
      enabled = true;
      effectiveSkill = snap.defaultSkill;
    } else if (override.mode === 'skill') {
      enabled = true;
      effectiveSkill = override.skill;
    } else {
      enabled = snap.defaultEnabled;
      effectiveSkill = enabled ? snap.defaultSkill : null;
    }
    // Hard gate only applies while a mode is actually enabled. With the
    // default "grilling" scope it is limited to the built-in grilling skill;
    // "all" extends it to every selected skill.
    const gateActive = enabled && (snap.gateScope === 'all' || effectiveSkill === SKILL_NAME);
    return {
      sessionId: sessionId ?? null,
      found: Boolean(session),
      subagent: false,
      override,
      source: override.mode === 'follow' ? 'global' : 'session',
      enabled,
      skill: effectiveSkill,
      effectiveSkill,
      gateActive,
      approved: gateActive ? analysis.approved === true : true,
      approval: analysis.approval ?? null,
      defaults: snap,
    };
  }

  function buildPromptText(sessionId) {
    const snap = controller.snapshot();
    const lang = resolveLanguage(snap.optionsLanguage);
    const eff = effectiveState(sessionId);
    if (eff.subagent) return '';
    const gate = eff.gateActive ? gateInstructions(lang, questionToolName) : '';
    if (!eff.enabled || !eff.effectiveSkill) return gate;
    const entry = skillCache.get(eff.effectiveSkill);
    let body;
    if (entry?.available && entry.prompt) {
      body = entry.prompt;
    } else {
      void ensureSkill(eff.effectiveSkill);
      body = fallbackSkillPrompt(eff.effectiveSkill, lang);
    }
    const summary = snap.summaryConfirm === false && eff.effectiveSkill === SKILL_NAME
      ? summaryConfirmOverride(lang)
      : '';
    return [body, summary, gate].filter(Boolean).join('\n\n');
  }

  function statePayload(sessionId) {
    const snap = controller.snapshot();
    const eff = effectiveState(sessionId || null);
    return {
      displayName: DISPLAY_NAME,
      displayNameEn: DISPLAY_NAME_EN,
      ...snap,
      active: eff.effectiveSkill ? activeInfo(eff.effectiveSkill) : { name: null, available: false, error: null, description: '' },
      defaultActive: activeInfo(snap.defaultSkill),
      session: sessionId
        ? {
            sessionId,
            found: eff.found,
            subagent: eff.subagent,
            override: eff.override,
            source: eff.source,
            enabled: eff.enabled,
            skill: eff.effectiveSkill,
            gateActive: eff.gateActive,
            approved: eff.approved,
          }
        : null,
    };
  }

  // ---- Initial load ---------------------------------------------------------
  ctx.effect(() => {
    void syncAll({ force: true });
    return () => {
      disposed = true;
    };
  }, { label: 'dsh-grilling.mode' });

  // ---- Dynamic per-session system-prompt section ---------------------------
  ctx.effect(() => {
    const dispose = ctx.systemPrompt.section({
      name: PROMPT_SECTION_NAME,
      order: PROMPT_SECTION_ORDER,
      interpolate: false,
      replacement: REPLACEMENT_NOTICE,
      retirement: RETIREMENT_NOTICE,
      text: (context) => {
        if (disposed) return '';
        const session = context?.session;
        if (isSubagentSession(session)) return '';
        const sessionId = session?.id ?? context?.agent?.session?.id ?? context?.agent?.id;
        if (!sessionId) return '';
        return buildPromptText(sessionId);
      },
    });
    return () => {
      if (typeof dispose === 'function') dispose();
    };
  }, { label: 'dsh-grilling.prompt' });

  // ---- Session command: persists override in the session log --------------
  const commands = ctx.commands;
  if (commands && typeof commands.register === 'function') {
    const disposeCommand = commands.register({
      name: COMMAND_NAME,
      description: '先问后做 / Ask First：设置当前会话的覆盖模式（on | off | follow | skill <name>）',
      input: { hint: 'on | off | follow | skill <name>' },
      handler: async ({ agent, rawInput }) => {
        const parsed = parseOverrideArgs(rawInput);
        if (!parsed) return { kind: 'error', text: '用法 /askfirst on | off | follow | skill <name>' };
        const sessionId = agent?.session?.id ?? agent?.id;
        if (parsed.mode === 'skill') {
          const loaded = await ensureSkill(parsed.skill);
          if (!loaded.available) return { kind: 'error', text: `技能不可用：${parsed.skill}` };
        }
        if (sessionId) memoryOverrides.set(sessionId, parsed);
        const lang = resolveLanguage(controller.snapshot().optionsLanguage);
        const label =
          parsed.mode === 'follow'
            ? lang === 'en' ? 'following global defaults' : '已恢复跟随全局'
            : parsed.mode === 'off'
              ? lang === 'en' ? 'this session is off' : '本会话已关闭'
              : lang === 'en'
                ? `this session uses ${parsed.skill ?? controller.snapshot().defaultSkill}`
                : `本会话使用技能 ${parsed.skill ?? controller.snapshot().defaultSkill}`;
        return { kind: 'success', text: `[Ask First] ${label}` };
      },
    });
    if (typeof disposeCommand === 'function') {
      ctx.effect(() => disposeCommand, { label: 'dsh-grilling.command' });
    }
  }

  // ---- Tools ---------------------------------------------------------------
  const tools = ctx.tools;
  if (tools && typeof tools.register === 'function') {
    // DSH's built-in grilling mode also exposes a `grill_round` tool. When that
    // name is already owned by someone else, register our thin passthrough
    // under a fallback name instead of failing the whole plugin.
    try {
      const table = tools.layers?.global?.tools;
      const data = table?.data;
      if (data instanceof Map && data.has(QUESTION_TOOL_NAME)) {
        const existing = data.get(QUESTION_TOOL_NAME);
        const marker = String(existing?.description ?? '');
        const isOurs = marker.includes('userQuestions.ask') && marker.includes('先问后做');
        if (!isOurs) {
          const fallback = QUESTION_TOOL_FALLBACK_NAMES.find((name) => !data.has(name));
          if (fallback) questionToolName = fallback;
        }
      }
    } catch {
      /* internals unavailable on a different DSH version: keep the default name */
    }
    const toolDisposers = [];
    const trackTool = (dispose) => {
      if (typeof dispose === 'function') toolDisposers.push(dispose);
      return dispose;
    };
    const disposeAllTools = () => {
      while (toolDisposers.length > 0) {
        try {
          toolDisposers.pop()();
        } catch {
          /* ignore cleanup errors during teardown */
        }
      }
    };
    try {
    const questionSchema = {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              header: { type: 'string' },
              question: { type: 'string' },
              detail: { type: 'string' },
              options: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { label: { type: 'string' }, description: { type: 'string' } },
                  required: ['label'],
                },
              },
              multi_select: { type: 'boolean' },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    };

    trackTool(tools.register({
      name: questionToolName,
      description:
        '向用户提出一轮结构化问题并打开 DSH 原生可点击提问卡（底层透传 userQuestions.ask，不自绘表单）。在「先问后做」模式开启时，每轮提问都必须使用本工具，而不是在正文里手写问题。每题可给 options（用户可点击选项，也可自定义输入）；若某选项推荐，请在 label 末尾加 "(Recommended)"。',
      parameters: questionSchema,
      output: {
        schema: {
          type: 'object',
          properties: {
            answers: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  selected: { type: 'array', items: { type: 'string' } },
                  custom: { type: 'string' },
                },
                required: ['id', 'selected'],
              },
            },
          },
          required: ['answers'],
        },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value) }];
        },
      },
      async execute(args, exec) {
        const uq = service('userQuestions');
        if (!uq || typeof uq.ask !== 'function') throw new Error('userQuestions service is unavailable');
        const rawQuestions = Array.isArray(args?.questions) ? args.questions : [];
        const questions = rawQuestions
          .filter((q) => q && typeof q.question === 'string' && q.question.trim() !== '')
          .map((q, index) => {
            const item = {
              id: typeof q.id === 'string' && q.id.trim() !== '' ? q.id.trim() : `q${index + 1}`,
              question: q.question,
            };
            if (typeof q.header === 'string' && q.header !== '') item.header = q.header;
            if (typeof q.detail === 'string' && q.detail !== '') item.detail = q.detail;
            if (Array.isArray(q.options)) {
              const options = q.options
                .filter((o) => o && typeof o.label === 'string' && o.label.trim() !== '')
                .map((o) => ({
                  label: o.label,
                  ...(typeof o.description === 'string' ? { description: o.description } : {}),
                }));
              if (options.length > 0) item.options = options;
            }
            if (q.multi_select === true) item.multi_select = true;
            return item;
          });
        if (questions.length === 0) throw new Error(`${questionToolName} requires at least one question`);
        const result = await uq.ask({ questions, agent: exec.agent, signal: exec.signal });
        const answers = Array.isArray(result?.answers)
          ? result.answers.map((a) => ({
              id: String(a.id),
              selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
              ...(typeof a.custom === 'string' ? { custom: a.custom } : {}),
            }))
          : [];
        return { answers };
      },
    }));

    trackTool(tools.register({
      name: PLAN_TOOL_NAME,
      description:
        '提交一份书面计划，弹出 DSH 原生确认卡等待用户点击「批准执行」或「需要修改」。在「先问后做」硬门禁生效的会话里，批准之前宿主会拒绝所有写入、编辑、命令执行等变更类工具；因此动手前必须先调用本工具。若用户要求修改，修订计划后重新调用。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '计划标题' },
          plan: { type: 'string', description: '完整的书面计划（Markdown），说明要做什么、改哪些文件、如何验证' },
          files: { type: 'array', items: { type: 'string' }, description: '预计会改动的文件路径（可选）' },
        },
        required: ['title', 'plan'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            grilling_plan_result: { type: 'boolean' },
            planId: { type: 'string' },
            approved: { type: 'boolean' },
            cancelled: { type: 'boolean' },
          },
          required: ['grilling_plan_result', 'planId', 'approved'],
        },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value) }];
        },
      },
      async execute(args, exec) {
        const uq = service('userQuestions');
        const planId = `plan-${Date.now().toString(36)}-${++planCounter}`;
        const title = typeof args?.title === 'string' && args.title.trim() !== '' ? args.title.trim() : '计划';
        const plan = typeof args?.plan === 'string' ? args.plan.trim() : '';
        if (!plan) throw new Error('grilling_submit_plan requires a non-empty plan');
        const files = Array.isArray(args?.files) ? args.files.filter((f) => typeof f === 'string' && f.trim() !== '') : [];
        const lang = resolveLanguage(controller.snapshot().optionsLanguage);
        if (!uq || typeof uq.ask !== 'function') {
          return { grilling_plan_result: true, planId, approved: false, cancelled: true };
        }
        const approveLabel = lang === 'en' ? 'Approve and execute' : '批准执行';
        const rejectLabel = lang === 'en' ? 'Needs changes' : '需要修改';
        const question =
          lang === 'en'
            ? `Approve this plan and allow mutating tools to run? — ${title}`
            : `是否批准这份计划并允许开始执行？—— ${title}`;
        const detail = [plan, files.length > 0 ? `${lang === 'en' ? 'Files: ' : '涉及文件：'}\n${files.map((f) => `- ${f}`).join('\n')}` : '']
          .filter(Boolean)
          .join('\n\n');
        try {
          const result = await uq.ask({
            questions: [
              {
                id: 'plan-approval',
                header: lang === 'en' ? 'Ask First · Plan approval' : '先问后做 · 计划确认',
                question,
                detail,
                options: [
                  { label: approveLabel, description: lang === 'en' ? 'Unlock mutating tools for this plan.' : '解锁本会话的变更类工具，开始按计划执行。' },
                  { label: rejectLabel, description: lang === 'en' ? 'Keep the gate closed; revise and resubmit.' : '保持门禁关闭，修订计划后重新提交。' },
                ],
              },
            ],
            agent: exec.agent,
            signal: exec.signal,
          });
          const answer = Array.isArray(result?.answers) ? result.answers[0] : undefined;
          const selected = Array.isArray(answer?.selected) ? answer.selected.map(String) : [];
          const custom = typeof answer?.custom === 'string' ? answer.custom : '';
          const approved = selected.includes(approveLabel) || /^(批准|同意|approve)/i.test(custom.trim());
          return { grilling_plan_result: true, planId, approved };
        } catch (error) {
          logger?.warn?.(`[dsh-grilling] Plan confirmation cancelled: ${error?.message ?? error}`);
          return { grilling_plan_result: true, planId, approved: false, cancelled: true };
        }
      },
    }));
    } catch (error) {
      disposeAllTools();
      throw error;
    }
    ctx.effect(() => disposeAllTools, { label: 'dsh-grilling.tools' });
  }

  // ---- Hard gate: tools/pre-execute ---------------------------------------
  const registerGate = typeof ctx.on === 'function' ? ctx.on.bind(ctx) : null;
  if (registerGate) registerGate('tools/pre-execute', async (exec, next) => {
    try {
      if (!exec || !isMutatingTool(exec.name)) return next();
      const session = exec.agent?.session;
      const sessionId = session?.id ?? exec.agent?.id;
      if (!sessionId) return next();
      const eff = effectiveState(sessionId);
      if (!eff.gateActive || eff.approved) return next();
      const lang = resolveLanguage(eff.defaults.optionsLanguage);
      const reason =
        lang === 'en'
          ? `[Ask First] Hard gate: this session has no approved plan yet, so mutating tool "${exec.name}" was denied. Call grilling_submit_plan first and wait for the user to approve it in the confirmation card. Do not retry or bypass the gate.`
          : `[先问后做] 硬门禁：当前会话还没有获得批准的计划，已拒绝变更类工具 "${exec.name}"。请先调用 grilling_submit_plan 提交书面计划，并等待用户在确认卡里点击「批准执行」；在此之前不要重试或绕过门禁。`;
      return { kind: 'deny', reason };
    } catch (error) {
      logger?.warn?.(`[dsh-grilling] pre-execute gate error: ${error?.stack ?? error}`);
      return next();
    }
  });

  // ---- HTTP handlers -------------------------------------------------------
  async function handleState(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Use GET' }, { Allow: 'GET, HEAD' });
      return;
    }
    maybeRevalidate();
    let sessionId = url?.searchParams?.get('sessionId') || undefined;
    if (!sessionId && typeof req?.url === 'string') {
      try {
        sessionId = new URL(req.url, 'http://localhost').searchParams.get('sessionId') || undefined;
      } catch {
        sessionId = undefined;
      }
    }
    if (sessionId) {
      const eff = effectiveState(sessionId);
      if (eff.effectiveSkill) void ensureSkill(eff.effectiveSkill);
    }
    sendJson(res, 200, statePayload(sessionId));
  }

  async function handleDefaults(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Use POST' }, { Allow: 'POST' });
      return;
    }
    if (!isSameOrigin(req)) {
      sendJson(res, 403, { error: 'forbidden', message: 'Cross-origin requests are not accepted' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error instanceof HttpError ? error.status : 400, { error: 'invalid_request', message: error?.message ?? 'Invalid request body' });
      return;
    }
    const patch = {};
    if (body.defaultEnabled !== undefined) {
      if (typeof body.defaultEnabled !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_request', message: '"defaultEnabled" must be a boolean' });
        return;
      }
      patch.defaultEnabled = body.defaultEnabled;
    }
    if (body.defaultSkill !== undefined) {
      if (!isValidSkillName(body.defaultSkill)) {
        sendJson(res, 400, { error: 'invalid_request', message: '"defaultSkill" must be a valid skill name' });
        return;
      }
      const loaded = await ensureSkill(body.defaultSkill);
      if (!loaded.available) {
        sendJson(res, 404, {
          error: 'skill_not_found',
          message: loaded.error === 'empty' ? '该技能没有可注入的正文内容' : '找不到该技能，或它当前不可用',
        });
        return;
      }
      patch.defaultSkill = body.defaultSkill;
    }
    if (body.gateScope !== undefined) {
      if (!GATE_SCOPES.includes(body.gateScope)) {
        sendJson(res, 400, { error: 'invalid_request', message: '"gateScope" must be "grilling" or "all"' });
        return;
      }
      patch.gateScope = body.gateScope;
    }
    if (body.optionsLanguage !== undefined) {
      if (!OPTIONS_LANGUAGES.includes(body.optionsLanguage)) {
        sendJson(res, 400, { error: 'invalid_request', message: '"optionsLanguage" must be auto, zh or en' });
        return;
      }
      patch.optionsLanguage = body.optionsLanguage;
    }
    if (body.summaryConfirm !== undefined) {
      if (typeof body.summaryConfirm !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_request', message: '"summaryConfirm" must be a boolean' });
        return;
      }
      patch.summaryConfirm = body.summaryConfirm;
    }
    if (body.floatingBallEnabled !== undefined) {
      if (typeof body.floatingBallEnabled !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_request', message: '"floatingBallEnabled" must be a boolean' });
        return;
      }
      patch.floatingBallEnabled = body.floatingBallEnabled;
    }
    if (Object.keys(patch).length === 0) {
      sendJson(res, 400, { error: 'invalid_request', message: 'No settings to update' });
      return;
    }
    try {
      const next = { ...controller.snapshot(), ...patch };
      if (next.defaultEnabled) {
        const loaded = await ensureSkill(next.defaultSkill);
        if (!loaded.available) {
          sendJson(res, 409, { error: 'skill_unavailable', message: '默认技能不可用，请先在「设置 → 先问后做」中重新选择', active: activeInfo(next.defaultSkill) });
          return;
        }
      }
      await controller.update(patch);
      await syncAll();
      if (disposed) return;
      sendJson(res, 200, statePayload());
    } catch (error) {
      logger?.error?.(`[dsh-grilling] Failed to persist settings: ${error?.stack ?? error}`);
      sendJson(res, 500, { error: 'persist_failed', message: '未能保存设置，请重试' });
    }
  }

  async function handleSession(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Use POST' }, { Allow: 'POST' });
      return;
    }
    if (!isSameOrigin(req)) {
      sendJson(res, 403, { error: 'forbidden', message: 'Cross-origin requests are not accepted' });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error instanceof HttpError ? error.status : 400, { error: 'invalid_request', message: error?.message ?? 'Invalid request body' });
      return;
    }
    const sessionId = typeof body.sessionId === 'string' && body.sessionId.length > 0 ? body.sessionId : null;
    if (!sessionId) {
      sendJson(res, 400, { error: 'invalid_request', message: '"sessionId" is required' });
      return;
    }
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    let commandArg;
    if (action === 'follow' || action === 'reset') commandArg = 'follow';
    else if (action === 'on') commandArg = 'on';
    else if (action === 'off') commandArg = 'off';
    else if (action === 'skill') {
      if (!isValidSkillName(body.skill)) {
        sendJson(res, 400, { error: 'invalid_request', message: '"skill" must be a valid skill name' });
        return;
      }
      const loaded = await ensureSkill(body.skill);
      if (!loaded.available) {
        sendJson(res, 404, { error: 'skill_not_found', message: '找不到该技能，或它当前不可用' });
        return;
      }
      commandArg = `skill ${body.skill}`;
    } else {
      sendJson(res, 400, { error: 'invalid_request', message: '"action" must be on, off, follow or skill' });
      return;
    }
    const session = getSession(sessionId);
    if (isSubagentSession(session)) {
      sendJson(res, 409, { error: 'subagent_isolated', message: '子代理不继承也不允许开启先问后做模式' });
      return;
    }
    const agents = service('agents');
    const agent = agents?.get?.(sessionId);
    const commandsSvc = ctx.commands ?? service('commands');
    if (!agent || !commandsSvc || typeof commandsSvc.execute !== 'function') {
      sendJson(res, 409, { error: 'session_not_active', message: '该会话当前未激活，无法写入会话级覆盖' });
      return;
    }
    try {
      const execution = await commandsSvc.execute(agent, `/${COMMAND_NAME} ${commandArg}`, [], new AbortController().signal);
      if (!execution) {
        sendJson(res, 500, { error: 'command_failed', message: '会话命令未注册' });
        return;
      }
      const commandResult = execution.result ?? execution;
      if (commandResult.kind === 'error') {
        sendJson(res, 400, { error: 'command_failed', message: commandResult.text ?? '会话命令执行失败' });
        return;
      }
      sendJson(res, 200, statePayload(sessionId));
    } catch (error) {
      logger?.error?.(`[dsh-grilling] Failed to persist session override: ${error?.stack ?? error}`);
      sendJson(res, 500, { error: 'persist_failed', message: '未能写入会话覆盖状态，请重试' });
    }
  }

  async function handleSkills(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'method_not_allowed', message: 'Use GET' }, { Allow: 'GET, HEAD' });
      return;
    }
    try {
      const cwd = resolveCwd();
      const options = {};
      if (cwd !== undefined) options.cwd = cwd;
      const summaries = ctx.skills && typeof ctx.skills.list === 'function' ? await ctx.skills.list(options) : [];
      if (disposed) return;
      const seen = new Set();
      const skills = [];
      for (const summary of Array.isArray(summaries) ? summaries : []) {
        if (!summary || !isValidSkillName(summary.name) || seen.has(summary.name)) continue;
        seen.add(summary.name);
        skills.push({
          name: summary.name,
          description: typeof summary.description === 'string' ? summary.description : '',
          source: typeof summary.source === 'string' ? summary.source : 'custom',
          provider: typeof summary.provider === 'string' ? summary.provider : '',
          builtin: summary.builtin === true,
          invocation: summary.invocation ?? null,
        });
      }
      sendJson(res, 200, { skills, cwd: cwd ?? null });
    } catch (error) {
      logger?.warn?.(`[dsh-grilling] Failed to list skills: ${error?.stack ?? error}`);
      sendJson(res, 500, { error: 'skills_unavailable', message: '读取技能列表失败，请稍后重试' });
    }
  }

  ctx.effect(() => {
    const disposers = [
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/state`, handler: handleState }),
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/defaults`, handler: handleDefaults }),
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/session`, handler: handleSession }),
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/skills`, handler: handleSkills }),
    ];
    return () => {
      for (const dispose of disposers.reverse()) if (typeof dispose === 'function') dispose();
    };
  }, { label: 'dsh-grilling.routes' });
}
