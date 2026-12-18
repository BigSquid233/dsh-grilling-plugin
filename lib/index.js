/**
 * Host half of the "先问后做 / Ask First" plugin (package id @local/dsh-grilling).
 * The plugin bundles the `grilling` skill body (skills/grilling/SKILL.md) and
 * injects it directly; it no longer resolves or lets the user switch skills.
 *
 * Responsibilities:
 *   1. persisted profile defaults (defaultEnabled, optionsLanguage, summaryConfirm,
 *      floatingBallEnabled, answerTimeoutSeconds, presearchEnabled);
 *   2. per-session overrides persisted in the session log through the `askfirst` command;
 *   3. a dynamic system-prompt section that injects the bundled skill for each session
 *      (fork inherits, subagents are always isolated);
 *   4. two tools: `grill_round` (native clickable question card, with an optional
 *      independent pre-search for existing solutions) and `grilling_submit_plan`
 *      (written plan confirmation card);
 *   5. a `tools/pre-execute` hard gate that denies mutating tools until the current plan is approved;
 *   6. the same-origin HTTP API used by the Web UI.
 */
import { readFileSync } from 'node:fs';
import { mkdir, rm, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'dsh-grilling';
export const inject = ['webServer', 'systemPrompt', 'tools', 'commands'];

export const PLUGIN_ID = '@local/dsh-grilling';
export const DISPLAY_NAME = '先问后做';
export const DISPLAY_NAME_EN = 'Ask First';
export const SKILL_NAME = 'grilling';
export const API_PREFIX = '/grilling/api';
export const PROMPT_SECTION_NAME = 'dsh-grilling:mode';
export const PROMPT_SECTION_ORDER = 10300;
export const STATE_VERSION = 5;
export const COMMAND_NAME = 'askfirst';
export const PLAN_TOOL_NAME = 'grilling_submit_plan';
export const QUESTION_TOOL_NAME = 'grill_round';
export const QUESTION_TOOL_FALLBACK_NAMES = ['grilling_round', 'ask_first_round'];
export const OPTIONS_LANGUAGES = ['auto', 'zh', 'en'];
export const DEFAULT_ANSWER_TIMEOUT_SECONDS = 600;
export const MIN_ANSWER_TIMEOUT_SECONDS = 5;
export const MAX_ANSWER_TIMEOUT_SECONDS = 2147483;
export const PRESEARCH_TIMEOUT_MS = 20000;
export const PRESEARCH_QUESTION_ID = 'presearch_existing_solutions';
export const PRESEARCH_MAX_SOURCES = 5;

const MAX_BODY_BYTES = 4096;
const BUNDLED_SKILL_PATH = fileURLToPath(new URL('../skills/grilling/SKILL.md', import.meta.url));

const REPLACEMENT_NOTICE =
  '[dsh-grilling] The persistent mode skill or its effective state changed. Follow the instructions below from here on.';
const RETIREMENT_NOTICE =
  '[dsh-grilling] Persistent mode is now off for this session. Stop following the previously injected mode skill and resume your normal behavior, unless a hard gate is still active.';

export function resolveOptionsLanguage(preference) {
  return OPTIONS_LANGUAGES.includes(preference) ? preference : 'auto';
}

export function resolveLanguage(preference) {
  return resolveOptionsLanguage(preference) === 'en' ? 'en' : 'zh';
}

/** Whether a value is an accepted answer timeout (0 = never time out, otherwise 5..2147483 seconds). */
export function isValidAnswerTimeout(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (value === 0 || (value >= MIN_ANSWER_TIMEOUT_SECONDS && value <= MAX_ANSWER_TIMEOUT_SECONDS))
  );
}

/** Convert persisted seconds to the native `userQuestions.ask` timeoutMs (undefined = no deadline). */
export function timeoutMsForSeconds(seconds) {
  return typeof seconds === 'number' && Number.isInteger(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** Parse a bundled SKILL.md document (YAML frontmatter + Markdown body). */
export function parseSkillDocument(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return { description: '', content: raw.trim() };
  const frontmatter = match[1];
  const descriptionMatch = /^description:\s*(.+)$/m.exec(frontmatter);
  return {
    description: descriptionMatch ? descriptionMatch[1].trim().replace(/^["']|["']$/g, '') : '',
    content: match[2].trim(),
  };
}

/** Read and parse the bundled grilling skill. Kept synchronous: it is a tiny file shipped with the plugin. */
export function loadBundledSkill(filePath = BUNDLED_SKILL_PATH, logger = console) {
  try {
    const parsed = parseSkillDocument(readFileSync(filePath, 'utf8'));
    if (!parsed.content) return { available: false, error: 'empty', content: '', description: '' };
    return { available: true, error: null, content: parsed.content, description: parsed.description };
  } catch (error) {
    logger?.warn?.(`[dsh-grilling] Failed to read bundled skill: ${error?.message ?? error}`);
    return { available: false, error: 'load_failed', content: '', description: '' };
  }
}

/** Persisted profile defaults. Old state.json files migrate to the fixed-skill schema (version 5). */
export function createGrillingController({ dataDir, logger = console } = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) {
    throw new TypeError('createGrillingController requires a dataDir');
  }
  const statePath = path.join(dataDir, 'state.json');
  let state = {
    defaultEnabled: false,
    optionsLanguage: 'auto',
    summaryConfirm: true,
    floatingBallEnabled: true,
    answerTimeoutSeconds: DEFAULT_ANSWER_TIMEOUT_SECONDS,
    presearchEnabled: true,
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
    const answerTimeoutSeconds = isValidAnswerTimeout(parsed?.answerTimeoutSeconds)
      ? parsed.answerTimeoutSeconds
      : DEFAULT_ANSWER_TIMEOUT_SECONDS;
    state = {
      defaultEnabled,
      optionsLanguage: resolveOptionsLanguage(parsed?.optionsLanguage),
      summaryConfirm: typeof parsed?.summaryConfirm === 'boolean' ? parsed.summaryConfirm : true,
      floatingBallEnabled: typeof parsed?.floatingBallEnabled === 'boolean' ? parsed.floatingBallEnabled : true,
      answerTimeoutSeconds,
      presearchEnabled: typeof parsed?.presearchEnabled === 'boolean' ? parsed.presearchEnabled : true,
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
      optionsLanguage: state.optionsLanguage,
      summaryConfirm: state.summaryConfirm,
      floatingBallEnabled: state.floatingBallEnabled,
      answerTimeoutSeconds: state.answerTimeoutSeconds,
      presearchEnabled: state.presearchEnabled,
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
          optionsLanguage: next.optionsLanguage,
          summaryConfirm: next.summaryConfirm,
          floatingBallEnabled: next.floatingBallEnabled,
          answerTimeoutSeconds: next.answerTimeoutSeconds,
          presearchEnabled: next.presearchEnabled,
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
        optionsLanguage: patch.optionsLanguage !== undefined ? patch.optionsLanguage : state.optionsLanguage,
        summaryConfirm:
          typeof patch.summaryConfirm === 'boolean' ? patch.summaryConfirm : state.summaryConfirm,
        floatingBallEnabled:
          typeof patch.floatingBallEnabled === 'boolean' ? patch.floatingBallEnabled : state.floatingBallEnabled,
        answerTimeoutSeconds:
          patch.answerTimeoutSeconds !== undefined ? patch.answerTimeoutSeconds : state.answerTimeoutSeconds,
        presearchEnabled:
          typeof patch.presearchEnabled === 'boolean' ? patch.presearchEnabled : state.presearchEnabled,
        updatedAt: new Date().toISOString(),
      };
      if (typeof next.defaultEnabled !== 'boolean') throw new TypeError('defaultEnabled must be a boolean');
      if (!OPTIONS_LANGUAGES.includes(next.optionsLanguage)) throw new TypeError('optionsLanguage is invalid');
      if (typeof next.summaryConfirm !== 'boolean') throw new TypeError('summaryConfirm must be a boolean');
      if (typeof next.floatingBallEnabled !== 'boolean') throw new TypeError('floatingBallEnabled must be a boolean');
      if (!isValidAnswerTimeout(next.answerTimeoutSeconds)) throw new TypeError('answerTimeoutSeconds is invalid');
      if (typeof next.presearchEnabled !== 'boolean') throw new TypeError('presearchEnabled must be a boolean');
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

  return { statePath, snapshot, update, setEnabled, flush: () => writeChain };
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

export function wrapSkillPrompt(name, definition, questionToolName = QUESTION_TOOL_NAME) {
  const lines = [
    `# Persistent mode: ${name}`,
    '',
    `The user has enabled the bundled "${name}" skill as a persistent mode for this conversation. Its instructions below apply to every request until the user turns the mode off, whether or not "${name}" is mentioned explicitly. Follow them together with your other instructions.`,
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
  // The bundled skill text names `grill_round`; if DSH native grilling already
  // owns that name, point every instruction at the passthrough tool we actually
  // registered so the pre-search / native-card path is the one that runs.
  const content = String(definition.content).trim().replace(/`grill_round`/g, `\`${questionToolName}\``);
  lines.push('', '---', '', content);
  return lines.join('\n');
}

/** Parse the argument of `/askfirst` or a session override action. */
export function parseOverrideArgs(raw) {
  const text = String(raw ?? '').trim();
  if (text === '' || text === 'follow' || text === 'reset') return { mode: 'follow' };
  if (text === 'on') return { mode: 'on' };
  if (text === 'off') return { mode: 'off' };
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
      `- When a round concerns a concrete idea, tool, or plan, pass a concise \`research_query\` to \`${questionToolName}\`. The plugin runs an independent web search before showing the card and appends the completed findings as a separate question at the end. Never fabricate search findings, and never modify the original options because of them.`,
      '- Before any mutating tool (writing or editing files, running commands or code, changing the workspace), you MUST call `grilling_submit_plan` with the complete written plan and wait for the user to approve it in the confirmation card.',
      '- Before approval, the host hard gate rejects every mutating tool call. Do not try to bypass it. If the plan is rejected, revise it and submit again.',
    ].join('\n');
  }
  return [
    '# 先问后做 · 硬门禁',
    `- 每一轮向用户提问都必须调用 \`${questionToolName}\` 工具，它会打开 DSH 原生可点击提问卡；不要改用纯文本提问。`,
    `- 当本轮问题涉及具体想法、工具或方案时，请给 \`${questionToolName}\` 传入简洁的 \`research_query\`（概括用户想做什么或想采用的方案）。插件会在弹卡前独立联网查重，并把已搜索到的现成方案作为卡片末尾的独立问题附上；不要自己编造查重结果，也不要因此改动原问题的选项。`,
    '- 在调用任何变更类工具（写文件、改文件、执行命令或代码、改动工作区）之前，必须先调用 `grilling_submit_plan` 提交完整的书面计划，并等待用户在确认卡里点击批准。',
    '- 批准之前，宿主硬门禁会拒绝所有变更类工具调用，不要尝试绕过。如果计划被要求修改，请修订后重新提交。',
  ].join('\n');
}

function fallbackSkillPrompt(name, lang, questionToolName) {
  if (lang === 'en') {
    return `# Persistent mode: ${name}\n\nInterview the user relentlessly until you reach a shared understanding. Work the design tree in rounds: ask the whole frontier with the \`${questionToolName}\` tool (native clickable card) and wait for answers before the next round. Never ask for facts you can look up yourself. Do not act until the user confirms you have reached a shared understanding. Keep following the Ask First hard gate below.`;
  }
  return `# 常驻模式：${name}\n\n持续追问用户直到达成共识：把问题当作设计树，按轮次用 \`${questionToolName}\` 工具（DSH 原生可点击提问卡）提出当前全部前沿问题，等用户回答后再问下一轮。能自己查证的事实不要问用户。在用户确认已达成共识前不要动手执行。请继续遵守下面的「先问后做」硬门禁。`;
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

  let disposed = false;
  let planCounter = 0;
  let bundledSkill = loadBundledSkill(BUNDLED_SKILL_PATH, logger);
  let lastBundledAttemptAt = Date.now();
  /** Latest override applied through the command handler in this process. */
  const memoryOverrides = new Map();

  function service(name) {
    try {
      return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name];
    } catch {
      return undefined;
    }
  }

  /** Re-read the bundled skill when it was unavailable, throttled to once every 4 seconds. */
  function refreshBundledSkill(force = false) {
    if (disposed) return bundledSkill;
    if (!force && bundledSkill.available) return bundledSkill;
    const now = Date.now();
    if (!force && now - lastBundledAttemptAt < 4000) return bundledSkill;
    lastBundledAttemptAt = now;
    bundledSkill = loadBundledSkill(BUNDLED_SKILL_PATH, logger);
    return bundledSkill;
  }

  function activeInfo() {
    const entry = refreshBundledSkill();
    return {
      name: SKILL_NAME,
      available: entry.available === true,
      error: entry.error ?? null,
      description: entry.description ?? '',
    };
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
    let override = { mode: 'follow' };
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
        override: { mode: 'follow' },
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
      : { override: { mode: 'follow' }, approval: null, approved: false };
    const override = analysis.override;
    let enabled;
    if (override.mode === 'off') enabled = false;
    else if (override.mode === 'on') enabled = true;
    else enabled = snap.defaultEnabled;
    const effectiveSkill = enabled ? SKILL_NAME : null;
    // The plugin is bound to the bundled grilling skill, so enabling the mode
    // always activates both the skill instructions and the hard gate.
    const gateActive = enabled;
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
    const entry = refreshBundledSkill();
    const body = entry.available
      ? wrapSkillPrompt(SKILL_NAME, { content: entry.content, description: entry.description }, questionToolName)
      : fallbackSkillPrompt(SKILL_NAME, lang, questionToolName);
    const summary = snap.summaryConfirm === false && eff.enabled ? summaryConfirmOverride(lang) : '';
    return [body, summary, gate].filter(Boolean).join('\n\n');
  }

  function statePayload(sessionId) {
    const snap = controller.snapshot();
    const eff = effectiveState(sessionId || null);
    return {
      displayName: DISPLAY_NAME,
      displayNameEn: DISPLAY_NAME_EN,
      ...snap,
      active: activeInfo(),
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
      description: '先问后做 / Ask First：设置当前会话的覆盖模式（on | off | follow）',
      input: { hint: 'on | off | follow' },
      handler: async ({ agent, rawInput }) => {
        const parsed = parseOverrideArgs(rawInput);
        if (!parsed) return { kind: 'error', text: '用法 /askfirst on | off | follow' };
        const sessionId = agent?.session?.id ?? agent?.id;
        if (sessionId) memoryOverrides.set(sessionId, parsed);
        const lang = resolveLanguage(controller.snapshot().optionsLanguage);
        const label =
          parsed.mode === 'follow'
            ? lang === 'en' ? 'following global defaults' : '已恢复跟随全局'
            : parsed.mode === 'off'
              ? lang === 'en' ? 'this session is off' : '本会话已关闭'
              : lang === 'en'
                ? `this session uses the bundled ${SKILL_NAME} skill`
                : `本会话使用内置技能 ${SKILL_NAME}`;
        return { kind: 'success', text: `[Ask First] ${label}` };
      },
    });
    if (typeof disposeCommand === 'function') {
      ctx.effect(() => disposeCommand, { label: 'dsh-grilling.command' });
    }
  }

  // ---- Pre-search: independent web lookup before a question card -----------
  function normalizeResearchQuery(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
  }

  function clipText(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
  }

  function buildPresearchQuestion(presearch, lang, existingQuestions = []) {
    if (!presearch) return null;
    let id = PRESEARCH_QUESTION_ID;
    const used = new Set(existingQuestions.map((q) => q.id));
    if (used.has(id)) {
      let n = 2;
      while (used.has(`${PRESEARCH_QUESTION_ID}_${n}`)) n += 1;
      id = `${PRESEARCH_QUESTION_ID}_${n}`;
    }
    const sources = Array.isArray(presearch.sources) ? presearch.sources : [];
    const sourceLines = sources.map((source, index) => {
      const label = clipText(source.title, 120) || source.url;
      const excerpt = clipText(source.summary || source.snippet || '', 260);
      return `${index + 1}. [${label}](${source.url})${excerpt ? ` — ${excerpt}` : ''}`;
    });
    const isEn = lang === 'en';
    if (presearch.status === 'ok') {
      const answer = clipText(presearch.answer || '', 900);
      const detail = isEn
        ? [
            '# Existing solutions · completed pre-search',
            `Query: ${presearch.query}`,
            answer ? `Summary: ${answer}` : '',
            sourceLines.length > 0 ? `Sources found before this card was shown:\n${sourceLines.join('\n')}` : '',
            'This lookup ran independently before the card opened. It did not change any other question or option in this round. You may use an existing solution, build on it, or continue with the original plan from scratch.',
          ].filter(Boolean).join('\n\n')
        : [
            '# 现成方案查重结果（弹卡前已完成搜索）',
            `搜索词：${presearch.query}`,
            answer ? `摘要：${answer}` : '',
            sourceLines.length > 0 ? `弹卡前检索到的来源：\n${sourceLines.join('\n')}` : '',
            '以上结果由插件在提问卡弹出前独立联网搜索得到，没有改动本轮其他问题和选项。你可以直接采用现成的、基于它改进，或继续按原计划从零做。',
          ].filter(Boolean).join('\n\n');
      return {
        id,
        header: isEn ? 'Ask First · Existing solutions' : '先问后做 · 现成方案查重',
        question: isEn
          ? 'Before this card opened, an independent web search looked for existing tools, open-source projects, or similar solutions (completed findings are in the details). What would you like to do?'
          : '弹卡前已独立联网搜索是否有现成的工具、开源项目或类似方案（完整结果见详情）。你想怎么处理？',
        detail,
        options: isEn
          ? [
              { label: 'Use an existing solution directly', description: 'Choose one of the existing tools or projects found above.' },
              { label: 'Build on an existing solution', description: 'Use the found solution as a base and customize or extend it.' },
              { label: 'Continue with the original plan from scratch', description: 'Do not adopt these existing solutions; continue with the other choices in this round.' },
            ]
          : [
              { label: '直接采用现成的方案', description: '选用上面查到的现成工具或项目。' },
              { label: '基于现成方案改进', description: '以查到的现成方案为基础做定制或扩展。' },
              { label: '继续按原计划从零做', description: '不采用这些现成方案，按本轮其他问题的选择继续。' },
            ],
      };
    }
    const reasonEn =
      presearch.status === 'no_results'
        ? 'The search completed but returned no relevant existing tools, open-source projects, or similar solutions.'
        : presearch.status === 'timeout'
          ? `The independent search did not finish within ${Math.round(PRESEARCH_TIMEOUT_MS / 1000)} seconds.`
          : 'The independent search was unavailable or failed.';
    const reasonZh =
      presearch.status === 'no_results'
        ? '搜索已完成，但没有找到相关的现成工具、开源项目或类似方案。'
        : presearch.status === 'timeout'
          ? `独立搜索在 ${Math.round(PRESEARCH_TIMEOUT_MS / 1000)} 秒内没有完成。`
          : '独立搜索当前不可用或搜索失败。';
    const errorDetail = presearch.error ? ` (${clipText(String(presearch.error), 200)})` : '';
    const detail = isEn
      ? `# Existing solutions · completed pre-search\n\nQuery: ${presearch.query}\n\n${reasonEn}${errorDetail}\n\nThe lookup did not block or change any other question or option in this round.`
      : `# 现成方案查重结果（弹卡前已完成搜索）\n\n搜索词：${presearch.query}\n\n${reasonZh}${errorDetail}\n\n这次查重没有阻塞或改动本轮其他问题和选项。`;
    const optionLabel = isEn
      ? presearch.status === 'no_results'
        ? 'No existing solution found — continue with the original plan from scratch'
        : 'Pre-search unavailable — continue with the original plan from scratch'
      : presearch.status === 'no_results'
        ? '未找到现成方案，继续按原计划从零做'
        : '查重不可用，继续按原计划从零做';
    return {
      id,
      header: isEn ? 'Ask First · Existing solutions' : '先问后做 · 现成方案查重',
      question: isEn
        ? 'The independent pre-search for existing tools, open-source projects, or similar solutions has finished (details in the details field). How would you like to proceed?'
        : '弹卡前关于现成工具、开源项目或类似方案的独立搜索已经完成（详情见详情）。你希望怎么继续？',
      detail,
      options: [{ label: optionLabel, description: isEn ? 'Continue with the choices you make in the other questions.' : '继续按你在其他问题中的选择推进。' }],
    };
  }

  async function runPresearch(query, exec) {
    const base = { status: 'unavailable', query, sources: [] };
    if (!query) return null;
    let web;
    try {
      web = service('web') ?? service('webSearch');
    } catch {
      web = undefined;
    }
    if (!web || typeof web.search !== 'function') {
      return { ...base, error: 'web search service is unavailable' };
    }
    let llmProvider;
    try {
      const value = exec?.agent?.session?.requestContext?.()?.provider;
      if (typeof value === 'string' && value.length > 0) llmProvider = value;
    } catch {
      /* optional route hint */
    }
    const controllerAbort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controllerAbort.abort();
    }, PRESEARCH_TIMEOUT_MS);
    const onAbort = () => controllerAbort.abort();
    const parentSignal = exec?.signal;
    if (parentSignal) {
      if (parentSignal.aborted) controllerAbort.abort();
      else parentSignal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const request = { query, maxResults: PRESEARCH_MAX_SOURCES };
      if (llmProvider) request.llmProvider = llmProvider;
      const result = await web.search(request, controllerAbort.signal);
      const rawSources = Array.isArray(result?.sources) ? result.sources : [];
      const seen = new Set();
      const sources = [];
      for (const source of rawSources) {
        if (!source || typeof source.url !== 'string' || source.url.trim() === '') continue;
        const url = source.url.trim();
        if (seen.has(url)) continue;
        seen.add(url);
        sources.push({
          url,
          title: typeof source.title === 'string' ? clipText(source.title, 160) : '',
          summary: typeof source.summary === 'string' ? clipText(source.summary, 320) : '',
          snippet: typeof source.snippet === 'string' ? clipText(source.snippet, 320) : '',
        });
        if (sources.length >= PRESEARCH_MAX_SOURCES) break;
      }
      const answer = typeof result?.content === 'string' ? clipText(result.content, 1200) : '';
      if (sources.length === 0 && !answer) return { status: 'no_results', query, sources: [] };
      return { status: 'ok', query, sources, answer };
    } catch (error) {
      if (timedOut) return { ...base, status: 'timeout', error: 'timeout' };
      if (parentSignal?.aborted) return { ...base, status: 'cancelled', error: 'cancelled' };
      logger?.warn?.(`[dsh-grilling] Pre-search failed: ${error?.message ?? error}`);
      return { ...base, error: error?.message ?? String(error) };
    } finally {
      clearTimeout(timer);
      if (parentSignal) {
        try {
          parentSignal.removeEventListener('abort', onAbort);
        } catch {
          /* ignore */
        }
      }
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
          research_query: {
            type: 'string',
            description:
              '可选。用一句话概括用户的想法、工具或方案。提供后，插件会在弹出提问卡之前独立联网搜索现成的工具、开源项目或类似方案，并把已完成的真实查重结果作为卡片末尾的独立问题附上；原问题和选项不会被改动。',
          },
        },
        required: ['questions'],
      };

      trackTool(tools.register({
        name: questionToolName,
        description:
          '向用户提出一轮结构化问题并打开 DSH 原生可点击提问卡（底层透传 userQuestions.ask，不自绘表单）。在「先问后做」模式开启时，每轮提问都必须使用本工具，而不是在正文里手写问题。每题可给 options（用户可点击选项，也可自定义输入）；若某选项推荐，请在 label 末尾加 "(Recommended)"。可另传 research_query 触发弹卡前的独立查重搜索，搜索结果会作为卡片末尾的独立问题呈现。',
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
              presearch: {
                type: 'object',
                properties: {
                  status: { type: 'string' },
                  query: { type: 'string' },
                  sources: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { title: { type: 'string' }, url: { type: 'string' } },
                    },
                  },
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

          // Independent pre-search: completes before the card opens and never edits the original questions.
          const snap = controller.snapshot();
          const researchQuery = normalizeResearchQuery(args?.research_query);
          let presearch = null;
          if (researchQuery && snap.presearchEnabled) {
            presearch = await runPresearch(researchQuery, exec);
          }
          const outgoing = [...questions];
          if (presearch) {
            const extra = buildPresearchQuestion(presearch, resolveLanguage(snap.optionsLanguage), questions);
            if (extra) outgoing.push(extra);
          }

          const askRequest = { questions: outgoing, agent: exec.agent, signal: exec.signal };
          const timeoutMs = timeoutMsForSeconds(snap.answerTimeoutSeconds);
          if (timeoutMs !== undefined) askRequest.timeoutMs = timeoutMs;
          const result = await uq.ask(askRequest);
          const answers = Array.isArray(result?.answers)
            ? result.answers.map((a) => ({
                id: String(a.id),
                selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
                ...(typeof a.custom === 'string' ? { custom: a.custom } : {}),
              }))
            : [];
          return {
            answers,
            ...(presearch
              ? {
                  presearch: {
                    status: presearch.status,
                    query: presearch.query,
                    sources: presearch.sources.map((s) => ({ title: s.title, url: s.url })),
                  },
                }
              : {}),
          };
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
          const snap = controller.snapshot();
          const lang = resolveLanguage(snap.optionsLanguage);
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
            const askRequest = {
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
            };
            const timeoutMs = timeoutMsForSeconds(snap.answerTimeoutSeconds);
            if (timeoutMs !== undefined) askRequest.timeoutMs = timeoutMs;
            const result = await uq.ask(askRequest);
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
    let sessionId = url?.searchParams?.get('sessionId') || undefined;
    if (!sessionId && typeof req?.url === 'string') {
      try {
        sessionId = new URL(req.url, 'http://localhost').searchParams.get('sessionId') || undefined;
      } catch {
        sessionId = undefined;
      }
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
    if (body.answerTimeoutSeconds !== undefined) {
      if (!isValidAnswerTimeout(body.answerTimeoutSeconds)) {
        sendJson(res, 400, { error: 'invalid_request', message: '"answerTimeoutSeconds" must be 0 (never time out) or an integer between 5 and 2147483' });
        return;
      }
      patch.answerTimeoutSeconds = body.answerTimeoutSeconds;
    }
    if (body.presearchEnabled !== undefined) {
      if (typeof body.presearchEnabled !== 'boolean') {
        sendJson(res, 400, { error: 'invalid_request', message: '"presearchEnabled" must be a boolean' });
        return;
      }
      patch.presearchEnabled = body.presearchEnabled;
    }
    if (Object.keys(patch).length === 0) {
      sendJson(res, 400, { error: 'invalid_request', message: 'No settings to update' });
      return;
    }
    try {
      await controller.update(patch);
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
    else {
      sendJson(res, 400, { error: 'invalid_request', message: '"action" must be on, off or follow' });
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

  ctx.effect(() => {
    const disposers = [
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/state`, handler: handleState }),
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/defaults`, handler: handleDefaults }),
      ctx.webServer.register({ kind: 'exact', path: `${API_PREFIX}/session`, handler: handleSession }),
    ];
    return () => {
      for (const dispose of disposers.reverse()) if (typeof dispose === 'function') dispose();
    };
  }, { label: 'dsh-grilling.routes' });
}
