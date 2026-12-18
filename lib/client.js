/**
 * Web half of the grilling bundle.
 *
 * 1. A compact switch floating in the quiet bottom-right area beside the
 *    composer. It never spans the conversation or takes a row away from it.
 * 2. A native-looking settings section under Settings → 拷问模式 where the
 *    user picks which installed skill acts as the standing mode.
 *
 * The Host owns the persisted truth; this client polls it and writes through
 * the same-origin API so every open window and every model turn stay aligned.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-grilling',
  factory(require) {
    const React = require('react');
    let ReactDOM = null;
    try { ReactDOM = require('react-dom'); } catch { ReactDOM = null; }
    const h = React.createElement;
    const createPortal = ReactDOM !== null ? (ReactDOM.createPortal || (ReactDOM.default && ReactDOM.default.createPortal)) : null;

    const API = '/grilling/api';
    const STYLE_ID = 'dsh-grilling-styles';
    const POLL_INTERVAL_MS = 1500;
    const SETTINGS_SECTION_ID = 'grilling';
    const PLAN_TOOL_NAME = 'grilling_submit_plan';
const QUESTION_TOOL_NAMES = new Set(['grill_round', 'grilling_round', 'ask_first_round']);

    const CSS = `
.grilling-root {
  --grilling-amber: var(--dsw-alias-state-warn-primary);
  position: fixed;
  right: 12px;
  bottom: 136px;
  z-index: 40;
  display: flex;
  align-items: center;
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
  font-family: var(--dsw-font-family, inherit);
}
.grilling-root *,
.grilling-root *::before,
.grilling-root *::after {
  box-sizing: border-box;
}

/* Same 36px row height, 16px radius, translucent menu surface, hairline stroke
   and soft panel shadow as the native task row this sits beside. */
.grilling-control {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  margin: 0;
  padding: 0 8px 0 12px;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  background: transparent;
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 24px;
  white-space: nowrap;
  text-align: left;
  cursor: pointer;
  -webkit-user-select: none;
  user-select: none;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.grilling-control::before {
  content: "";
  position: absolute;
  z-index: -2;
  inset: 0;
  border-radius: inherit;
  background: var(--dsw-specific-menu);
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  pointer-events: none;
}
.grilling-control::after {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: transparent;
  transition: background-color 120ms ease;
  pointer-events: none;
}
.grilling-control:focus-visible {
  outline: var(--dsw-focus-ring-width) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .grilling-control:hover:not(:disabled)::after,
  .grilling-control:active:not(:disabled)::after {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
@media (hover: none) {
  .grilling-control:active:not(:disabled)::after {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.grilling-control:disabled {
  cursor: default;
}

/* 16px tertiary line icon, with one small amber cue only while enabled. */
.grilling-flame {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  color: var(--dsw-alias-label-tertiary);
  transition: color 120ms ease;
}
.grilling-flame svg {
  display: block;
  width: 16px;
  height: 16px;
}
.is-on .grilling-flame {
  color: var(--grilling-amber);
}
.grilling-label {
  display: inline-block;
  flex: 0 0 auto;
  color: inherit;
}

/* Mirrors the native DSH Switch: 36x20 track, 16px round thumb, brand track
   when checked, theme-aware thumb, and the same 120ms knob travel. */
.grilling-track {
  position: relative;
  display: block;
  flex: 0 0 auto;
  width: 36px;
  height: 20px;
  padding: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  transition:
    background-color 120ms ease,
    opacity 120ms ease;
}
.grilling-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-switch-thumb);
  transform: translateX(0);
  transition:
    transform 120ms ease,
    background-color 120ms ease;
}
.is-on .grilling-track {
  background: var(--dsw-alias-brand-primary);
}
.is-on .grilling-knob {
  transform: translateX(16px);
  background: var(--dsw-alias-label-primary-foreground);
}
.is-loading .grilling-track,
.is-busy .grilling-track,
.is-unavailable .grilling-track {
  opacity: 0.5;
}

/* Errors appear above the anchored control, so they never move it off the row
   it is aligned to. */
.grilling-error {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  display: flex;
  align-items: flex-start;
  gap: 6px;
  width: max-content;
  max-width: min(230px, calc(100vw - 24px));
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  background: var(--dsw-specific-menu);
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  text-align: left;
  white-space: normal;
}
.grilling-error::before {
  content: "";
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
  margin-top: 6.5px;
  border-radius: 50%;
  background: currentColor;
}
.grilling-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
@media (max-width: 720px) {
  .grilling-root {
    right: 12px;
    bottom: 120px;
  }
}
@media (max-width: 620px) {
  .grilling-control {
    gap: 6px;
    padding: 0 8px;
  }
  .grilling-label {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .grilling-control::after,
  .grilling-flame,
  .grilling-track,
  .grilling-knob {
    transition: none !important;
  }
}

/* ---- Settings page ------------------------------------------------------ */
.grilling-settings {
  --grilling-amber: var(--dsw-alias-state-warn-primary);
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  max-width: 760px;
  min-width: 0;
  padding: 4px 2px 28px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: 14px;
  line-height: 22px;
  text-align: left;
}
.grilling-settings *,
.grilling-settings *::before,
.grilling-settings *::after {
  box-sizing: border-box;
}
.grilling-settings-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.grilling-settings-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
  letter-spacing: 0.2px;
}
.grilling-settings-subtitle {
  margin: 0;
  max-width: 640px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.grilling-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.grilling-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 2px;
}
.grilling-group-title-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.grilling-group-title {
  padding: 0 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}
.grilling-group-head .grilling-group-title {
  padding: 0;
}
.grilling-count {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.grilling-card {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.grilling-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 14px 18px;
}
.grilling-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.grilling-row-label {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
}
.grilling-row-desc {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.grilling-divider {
  height: 1px;
  margin: 0 18px;
  background: var(--dsw-alias-border-l2);
}
.grilling-settings-switch {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.grilling-settings-switch:disabled {
  cursor: default;
}
.grilling-settings-switch:disabled .grilling-track {
  opacity: 0.5;
}
.grilling-settings-switch:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.grilling-current {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex: 0 1 auto;
  min-width: 0;
}
.grilling-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 300px;
  padding: 3px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
}
.grilling-pill-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}
.grilling-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-label-tertiary);
}
.grilling-dot.is-on {
  background: var(--dsw-alias-state-success-primary);
}
.grilling-dot.is-warn {
  background: var(--grilling-amber);
}
.grilling-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 9px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 19px;
  overflow-wrap: anywhere;
}
.grilling-notice::before {
  content: "";
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin-top: 6.5px;
  border-radius: 50%;
  background: currentColor;
}
.grilling-notice.is-error {
  color: var(--dsw-alias-state-error-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, transparent);
}
.grilling-notice.is-warn {
  color: var(--dsw-alias-state-warn-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent);
}
.grilling-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 3px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color 120ms ease,
    background-color 120ms ease;
}
.grilling-link:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.grilling-link:disabled {
  opacity: 0.6;
  cursor: default;
}
.grilling-link:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.grilling-refresh-icon {
  display: block;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
}
.grilling-refresh-icon.is-spinning {
  animation: grilling-spin 900ms linear infinite;
}
@keyframes grilling-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.grilling-skill-list {
  display: flex;
  flex-direction: column;
  max-height: 396px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-scrollbar-bg-l1) transparent;
}
.grilling-skill {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  margin: 0;
  padding: 13px 18px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.grilling-skill + .grilling-skill::before {
  content: "";
  position: absolute;
  top: 0;
  left: 18px;
  right: 18px;
  height: 1px;
  background: var(--dsw-alias-border-l2);
  pointer-events: none;
}
.grilling-skill:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.grilling-skill.is-selected {
  background: var(--dsw-alias-interactive-bg-hover);
}
.grilling-skill:disabled {
  cursor: default;
}
.grilling-skill:disabled:not(.is-selected) {
  opacity: 0.55;
}
.grilling-skill:focus-visible {
  z-index: 1;
  outline: var(--dsw-focus-ring-width, 2px) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.grilling-radio {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border: 1.5px solid var(--dsw-alias-border-l3);
  border-radius: 50%;
  transition: border-color 120ms ease;
}
.grilling-skill.is-selected .grilling-radio {
  border-color: var(--dsw-alias-brand-primary);
}
.grilling-radio-dot {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
  transform: scale(0);
  transition: transform 120ms ease;
}
.grilling-skill.is-selected .grilling-radio-dot {
  transform: scale(1);
}
.grilling-skill-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
}
.grilling-skill-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}
.grilling-skill-name {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.grilling-badge {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  padding: 1px 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.grilling-badge.is-builtin {
  color: var(--grilling-amber);
  border-color: color-mix(in srgb, var(--grilling-amber) 34%, transparent);
}
.grilling-badge.is-current {
  color: var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary));
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 36%, transparent);
}
.grilling-skill-desc {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 19px;
  overflow-wrap: anywhere;
}
.grilling-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 24px 18px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12.5px;
  line-height: 19px;
  text-align: center;
}
.grilling-footnote {
  margin: 0;
  padding: 0 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 19px;
}
@media (max-width: 560px) {
  .grilling-row {
    align-items: flex-start;
    padding: 12px 14px;
  }
  .grilling-divider {
    margin: 0 14px;
  }
  .grilling-skill {
    padding: 12px 14px;
  }
  .grilling-skill + .grilling-skill::before {
    left: 14px;
    right: 14px;
  }
  .grilling-pill {
    max-width: 180px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .grilling-settings-switch .grilling-track,
  .grilling-settings-switch .grilling-knob,
  .grilling-skill,
  .grilling-radio,
  .grilling-radio-dot,
  .grilling-link {
    transition: none !important;
  }
  .grilling-refresh-icon.is-spinning {
    animation: none !important;
  }
}
`;

    function ensureStyles() {
      if (typeof document === 'undefined') return;
      let tag = document.getElementById(STYLE_ID);
      if (!tag) {
        tag = document.createElement('style');
        tag.id = STYLE_ID;
        (document.head || document.documentElement).appendChild(tag);
      }
      if (tag.textContent !== CSS) tag.textContent = CSS;
    }

    // ---- Extra styles (floating ball, answered bubbles, plan card, new settings) ----
    const EXTRA_CSS = `
.grilling-float-layer, .grilling-edge-layer { position: fixed; z-index: 80; pointer-events: none; }
.grilling-ball {
  position: fixed; width: 44px; height: 44px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; padding: 0; cursor: grab; pointer-events: auto; touch-action: none;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-l2, #fff));
  box-shadow: var(--dsw-elevation-panel, 0 6px 20px rgba(0,0,0,.18));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter); backdrop-filter: var(--dsw-menu-backdrop-filter);
  user-select: none; transition: transform 120ms ease, box-shadow 120ms ease;
}
.grilling-ball:hover { transform: translateY(-1px); }
.grilling-ball.is-dragging { cursor: grabbing; transform: scale(1.04); }
.grilling-ball-dot {
  position: absolute; right: 5px; bottom: 5px; width: 9px; height: 9px; border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, #9aa0a6); border: 2px solid var(--dsw-specific-menu, #fff);
}
.grilling-ball-dot.is-on { background: var(--dsw-alias-state-success-primary, #16a34a); }
.grilling-ball-dot.is-gate { background: var(--dsw-alias-state-warn-primary, #d97706); }
.grilling-edge-tab {
  position: fixed; width: 26px; height: 58px; border: 0; padding: 0; pointer-events: auto;
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-l2, #fff));
  box-shadow: var(--dsw-elevation-panel, 0 4px 14px rgba(0,0,0,.16));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter); backdrop-filter: var(--dsw-menu-backdrop-filter);
}
.grilling-edge-tab.is-left { left: 0; border-radius: 0 12px 12px 0; }
.grilling-edge-tab.is-right { right: 0; border-radius: 12px 0 0 12px; }
.grilling-panel {
  position: fixed; width: 292px; max-width: calc(100vw - 24px); pointer-events: auto;
  box-sizing: border-box; padding: 14px; border-radius: var(--dsw-radius-lg, 14px);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-l2, #fff));
  box-shadow: var(--dsw-elevation-panel, 0 10px 32px rgba(0,0,0,.2));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter); backdrop-filter: var(--dsw-menu-backdrop-filter);
  color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5;
}
.grilling-panel * { box-sizing: border-box; }
.grilling-panel-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.grilling-panel-title { font-weight: 600; font-size: 14px; flex: 1; }
.grilling-panel-close { border: 0; background: transparent; color: inherit; cursor: pointer; padding: 4px; border-radius: 6px; display: inline-flex; }
.grilling-panel-close:hover { background: rgba(127,127,127,.12); }
.grilling-panel-state { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: 10px; background: rgba(127,127,127,.08); margin-bottom: 10px; }
.grilling-panel-state-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.grilling-panel-state-label { font-weight: 600; }
.grilling-panel-state-sub { font-size: 12px; opacity: .72; }
.grilling-panel-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; }
.grilling-panel-row-label { font-weight: 500; }
.grilling-panel-row-desc { font-size: 12px; opacity: .68; }
.grilling-panel-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.grilling-mini-btn {
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28)); background: transparent; color: inherit;
  border-radius: 8px; padding: 5px 10px; font-size: 12px; cursor: pointer; font-family: inherit;
}
.grilling-mini-btn:hover { background: rgba(127,127,127,.1); }
.grilling-mini-btn:disabled { opacity: .45; cursor: default; }
.grilling-mini-btn.is-primary { background: var(--dsw-alias-brand-primary, #2563eb); border-color: transparent; color: #fff; }
.grilling-panel-note { font-size: 12px; opacity: .72; margin: 8px 0 0; }
.grilling-select { width: 100%; margin-top: 4px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28)); background: transparent; color: inherit; font: inherit; }
.grilling-select option { color: #111; }
.grilling-badge-soft { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: rgba(127,127,127,.14); white-space: nowrap; }
.grilling-badge-soft.is-on { background: rgba(22,163,74,.16); color: var(--dsw-alias-state-success-primary, #15803d); }
.grilling-badge-soft.is-off { opacity: .75; }
.grilling-badge-soft.is-warn { background: rgba(217,119,6,.16); color: var(--dsw-alias-state-warn-primary, #b45309); }
/* Settings additions */
.grilling-seg { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.grilling-seg-btn { border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28)); background: transparent; color: inherit; border-radius: 8px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer; }
.grilling-seg-btn.is-active { border-color: var(--dsw-alias-brand-primary, #2563eb); background: rgba(37,99,235,.12); font-weight: 600; }
.grilling-skill-option { display: flex; flex-direction: column; gap: 2px; width: 100%; text-align: left; border: 0; background: transparent; color: inherit; font: inherit; padding: 9px 10px; border-radius: 8px; cursor: pointer; }
.grilling-skill-option:hover { background: rgba(127,127,127,.08); }
.grilling-skill-option.is-selected { background: rgba(37,99,235,.1); }
.grilling-skill-option:disabled { opacity: .5; cursor: default; }
.grilling-skill-option-name { font-weight: 600; display: flex; align-items: center; gap: 6px; }
.grilling-skill-option-desc { font-size: 12px; opacity: .7; }
.grilling-settings-section-title { font-weight: 600; margin: 0 0 6px; }
/* Answered bubble */
.grilling-qa-wrap { display: flex; flex-direction: column; align-items: flex-end; margin: 10px 0; width: 100%; }
.grilling-qa-bubble {
  max-width: min(680px, 88%); border-radius: 16px 16px 4px 16px; padding: 9px 13px;
  background: var(--dsw-alias-bg-l2, rgba(127,127,127,.1)); color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-stroke, 0 0 0 1px rgba(127,127,127,.16)); font-size: 13px; line-height: 1.55;
}
.grilling-qa-head { display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; background: transparent; border: 0; color: inherit; font: inherit; padding: 0; width: 100%; text-align: left; }
.grilling-qa-head-title { font-weight: 600; }
.grilling-qa-head-meta { font-size: 12px; opacity: .65; }
.grilling-qa-chevron { transition: transform 140ms ease; display: inline-flex; }
.grilling-qa-chevron.is-open { transform: rotate(180deg); }
.grilling-qa-body { margin-top: 8px; border-top: 1px solid rgba(127,127,127,.18); padding-top: 8px; display: flex; flex-direction: column; gap: 10px; }
.grilling-qa-item-q { font-weight: 600; white-space: pre-wrap; word-break: break-word; }
.grilling-qa-options { display: flex; flex-wrap: wrap; gap: 5px; margin: 5px 0; }
.grilling-qa-option { font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid rgba(127,127,127,.25); opacity: .78; }
.grilling-qa-option.is-picked { border-color: var(--dsw-alias-brand-primary, #2563eb); background: rgba(37,99,235,.12); opacity: 1; font-weight: 600; }
.grilling-qa-answer { font-size: 12.5px; opacity: .9; white-space: pre-wrap; word-break: break-word; }
.grilling-qa-answer b { font-weight: 600; }
.grilling-qa-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px; }
.grilling-plan-card {
  border-radius: 14px; padding: 14px 16px; margin: 4px 0; width: 100%; box-sizing: border-box;
  background: var(--dsw-alias-bg-l2, rgba(127,127,127,.06)); border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22));
  color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.6;
}
.grilling-plan-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.grilling-plan-title { font-weight: 600; font-size: 14px; flex: 1; min-width: 120px; }
.grilling-plan-body { white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; font-family: inherit; }
.grilling-plan-files { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.grilling-plan-file { font-size: 12px; padding: 2px 8px; border-radius: 6px; background: rgba(127,127,127,.12); font-family: var(--dsw-font-mono, ui-monospace, monospace); }
/* Sidebar main panel */
.grilling-main {
  width: 100%; height: 100%; min-height: 0; overflow: auto; box-sizing: border-box;
  padding: 28px 32px 48px; color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit); font-size: 14px; line-height: 22px; text-align: left;
}
.grilling-main-inner { display: flex; flex-direction: column; gap: 18px; width: 100%; max-width: 760px; min-width: 0; margin: 0 auto; }
.grilling-main-head { display: flex; flex-direction: column; gap: 6px; }
.grilling-main-title-row { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-primary); }
.grilling-main-title { margin: 0; font-size: 20px; font-weight: 600; line-height: 28px; letter-spacing: 0.2px; }
.grilling-main-subtitle { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
.grilling-main-inner .grilling-settings { max-width: none; padding: 0; }
.grilling-main-inner .grilling-settings-head { display: none; }
.grilling-main-session .grilling-row { padding: 12px 18px; }
.grilling-main-actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 18px; }
.grilling-main-select { min-width: 190px; max-width: 260px; margin-top: 0; }
.grilling-main-empty { padding: 14px 18px; color: var(--dsw-alias-label-tertiary); font-size: 13px; }
/* Warning dialog */
.grilling-modal-layer { position: fixed; inset: 0; z-index: 300; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; background: rgba(0,0,0,.42); }
.grilling-modal { width: min(460px, 100%); box-sizing: border-box; border-radius: var(--dsw-radius-lg, 16px); padding: 18px 20px; background: var(--dsw-specific-menu, var(--dsw-alias-bg-l2, #fff)); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-panel, 0 18px 48px rgba(0,0,0,.28)); font-family: var(--dsw-font-family, inherit); font-size: 14px; line-height: 1.6; text-align: left; }
.grilling-modal-title { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
.grilling-modal-body { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
.grilling-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.grilling-btn-danger { border-color: rgba(220,38,38,.5); color: var(--dsw-alias-state-error-primary, #dc2626); }
`;
    function ensureExtraStyles() {
      if (typeof document === 'undefined') return;
      ensureStyles();
      const id = 'dsh-grilling-extra-styles';
      let tag = document.getElementById(id);
      if (!tag) {
        tag = document.createElement('style');
        tag.id = id;
        (document.head || document.documentElement).appendChild(tag);
      }
      if (tag.textContent !== EXTRA_CSS) tag.textContent = EXTRA_CSS;
    }
    ensureExtraStyles();

    // ---- Language / strings --------------------------------------------------
    const STR = {
      zh: {
        appName: '先问后做', followGlobal: '跟随全局', sessionOverride: '仅本会话临时覆盖', subagent: '子代理隔离',
        enabled: '已开启', disabled: '已关闭', sessionSwitch: '本会话开关', sessionSkill: '本会话技能',
        restoreFollow: '恢复跟随全局', hideBall: '隐藏悬浮球', openSettings: '打开设置', close: '关闭',
        gateLabel: '硬门禁', gateApproved: '已批准，可执行', gatePending: '等待计划确认', gateOff: '未启用',
        gateAllNote: '门禁范围：所有会话/所有模式', followHint: '当前继承全局默认设置', overrideHint: '仅修改当前会话，不改全局默认',
        pending: '保存中…', unavailable: '技能不可用', refresh: '刷新列表', count: '个技能',
        settingsTitle: '先问后做', settingsSubtitle: '先提问、再确认，确认之后才允许动手。左下角头像 → 设置 → 先问后做。',
        mainSubtitle: '当前会话的临时覆盖与全局默认值，一页管理。',
        groupSession: '当前会话', noSession: '当前没有打开的会话；下面可以先管理全局默认值。',
        groupGlobal: '全局默认值（设置页管）', groupSkills: '默认技能',
        defaultEnabled: '默认开启', defaultEnabledDesc: '新会话默认继承这个开关；已有会话的临时覆盖不受影响。',
        defaultSkill: '默认技能', defaultSkillDesc: '新会话默认使用这个技能作为常驻规则。',
        gateScope: '门禁范围', gateScopeDesc: '控制 tools/pre-execute 硬门禁在哪些会话生效。',
        gateScopeGrilling: '仅先问后做模式（默认）', gateScopeAll: '所有会话 / 所有模式',
        optionsLanguage: '选项语言', optionsLanguageDesc: '控制选项按钮、确认卡与提示文字的语言；其它功能不变。',
        langAuto: '跟随界面', langZh: '中文', langEn: 'English',
        summaryConfirm: '总结确认', summaryConfirmDesc: '问答全部结束后，先总结共识并请用户确认，再进入下一步。',
        summaryConfirmWarnTitle: '关闭总结确认？',
        summaryConfirmOff: '关闭后，模型在每轮问答结束后会跳过最后的总结确认，直接进入下一步：硬门禁开启时会直接提交书面计划，否则可能直接开始执行。这会少一次检查机会，请确认你了解风险。',
        cancel: '取消', confirmClose: '确认关闭',
        floatingBall: '悬浮球', floatingBallDesc: '关闭后右下角悬浮球与边缘耳朵都不再显示；可随时在这里重新开启。',
        groupHow: '三层优先级', howText: '全局默认值 → 单会话覆盖（右下角悬浮球，写入 session log）→ Fork 继承父会话有效覆盖；子代理始终不继承模式与硬门禁。',
        footnote: '关闭某个会话的悬浮球开关只影响该会话，不改全局默认值；点击「恢复跟随全局」可随时回到全局默认。',
        loading: '读取中…', loadError: '读取失败，请稍后重试', saveError: '保存失败：',
        on: '开', off: '关', follow: '跟随全局', skill: '技能', noSkill: '未选择',
        answerBubble: '已答', questionUnit: '题', copy: '复制', copied: '已复制', collapse: '收起', expand: '展开详情',
        skipped: '（跳过）', custom: '自定义输入', selected: '所选答案', options: '选项',
        planTitle: '书面计划', planWaiting: '等待用户确认…', planApproved: '已批准', planRejected: '需要修改', planCancelled: '已取消', planError: '计划确认失败',
        files: '涉及文件', gateClosedHint: '批准前，写入 / 编辑 / 命令执行等变更类工具会被宿主拒绝。',
        none: '无',
      },
      en: {
        appName: 'Ask First', followGlobal: 'Following global', sessionOverride: 'Temporary override for this session', subagent: 'Subagent isolated',
        enabled: 'On', disabled: 'Off', sessionSwitch: 'This session', sessionSkill: 'Session skill',
        restoreFollow: 'Follow global again', hideBall: 'Hide floating button', openSettings: 'Open settings', close: 'Close',
        gateLabel: 'Hard gate', gateApproved: 'Approved, tools unlocked', gatePending: 'Waiting for plan approval', gateOff: 'Off',
        gateAllNote: 'Gate scope: all sessions / all modes', followHint: 'Inheriting global defaults', overrideHint: 'Changes this session only, not global defaults',
        pending: 'Saving…', unavailable: 'Skill unavailable', refresh: 'Refresh list', count: 'skills',
        settingsTitle: 'Ask First', settingsSubtitle: 'Ask first, confirm the plan, then act. Avatar → Settings → Ask First.',
        mainSubtitle: 'This session’s temporary override and global defaults, all in one place.',
        groupSession: 'Current session', noSession: 'No active conversation; you can still manage global defaults below.',
        groupGlobal: 'Global defaults (managed here)', groupSkills: 'Default skill',
        defaultEnabled: 'Enabled by default', defaultEnabledDesc: 'New sessions inherit this switch; existing per-session overrides stay unchanged.',
        defaultSkill: 'Default skill', defaultSkillDesc: 'New sessions use this skill as their persistent mode.',
        gateScope: 'Gate scope', gateScopeDesc: 'Controls where the tools/pre-execute hard gate applies.',
        gateScopeGrilling: 'Ask First mode only (default)', gateScopeAll: 'All sessions / all modes',
        optionsLanguage: 'Options language', optionsLanguageDesc: 'Language of option buttons, confirmation cards and hints; other behavior is unchanged.',
        langAuto: 'Follow interface', langZh: '中文', langEn: 'English',
        summaryConfirm: 'Final summary confirmation', summaryConfirmDesc: 'After all questions, summarize the agreed decisions and ask the user to confirm before moving on.',
        summaryConfirmWarnTitle: 'Turn off final summary confirmation?',
        summaryConfirmOff: 'When off, the model skips the final summary confirmation after the question rounds and moves straight to the next step: with the hard gate on it submits the written plan directly, otherwise it may start acting immediately. You lose one checkpoint, so make sure you understand the risk.',
        cancel: 'Cancel', confirmClose: 'Confirm and turn off',
        floatingBall: 'Floating button', floatingBallDesc: 'When off, the bottom-right floating button and edge tab are hidden; turn it back on here anytime.',
        groupHow: 'Three-layer priority', howText: 'Global defaults → per-session override (floating ball, stored in the session log) → fork inherits the parent effective override; subagents never inherit the mode or the hard gate.',
        footnote: 'Turning a session off only affects that session and never changes global defaults. Use “Follow global again” to return at any time.',
        loading: 'Loading…', loadError: 'Failed to load, please retry', saveError: 'Save failed: ',
        on: 'On', off: 'Off', follow: 'Follow global', skill: 'Skill', noSkill: 'None',
        answerBubble: 'Answered', questionUnit: 'Q', copy: 'Copy', copied: 'Copied', collapse: 'Collapse', expand: 'Details',
        skipped: '(skipped)', custom: 'Custom input', selected: 'Selected', options: 'Options',
        planTitle: 'Written plan', planWaiting: 'Waiting for user confirmation…', planApproved: 'Approved', planRejected: 'Needs changes', planCancelled: 'Cancelled', planError: 'Plan confirmation failed',
        files: 'Files', gateClosedHint: 'Until approved, mutating tools such as write / edit / command execution are denied by the host.',
        none: 'None',
      },
    };
    function interfaceLang() {
      try {
        const lang = (document.documentElement.lang || navigator.language || 'zh').toLowerCase();
        return lang.startsWith('zh') ? 'zh' : 'en';
      } catch {
        return 'zh';
      }
    }
    function uiLang(pref) {
      if (pref === 'zh') return 'zh';
      if (pref === 'en') return 'en';
      return interfaceLang();
    }
    function textFor(pref) {
      return STR[uiLang(pref)];
    }

    // ---- Shared store --------------------------------------------------------
    let storeState = {
      phase: 'idle', // idle | loading | ready | error
      defaults: null, // {defaultEnabled, defaultSkill, gateScope, optionsLanguage, updatedAt}
      defaultActive: null, // {name, available, error, description}
      skills: null,
      skillsPhase: 'idle',
      skillsError: null,
      sessionId: null,
      session: null, // {sessionId, found, subagent, override, source, enabled, skill, gateActive, approved}
      pending: null, // string while a request is in flight
      error: null,
    };
    const listeners = new Set();
    let pollTimer = null;
    let inflight = false;
    let requestSeq = 0;

    function commit(patch) {
      storeState = { ...storeState, ...patch };
      for (const listener of Array.from(listeners)) {
        try { listener(storeState); } catch { /* ignore listener errors */ }
      }
    }
    function describeFailure(error) {
      if (error && typeof error.message === 'string' && error.message.length > 0) return error.message;
      return '请检查连接后重试';
    }
    function normalizeActive(raw) {
      if (!raw || typeof raw !== 'object') return null;
      return {
        name: typeof raw.name === 'string' ? raw.name : null,
        available: raw.available === true,
        error: typeof raw.error === 'string' && raw.error.length > 0 ? raw.error : null,
        description: typeof raw.description === 'string' ? raw.description : '',
      };
    }
    function normalizeSession(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const ov = raw.override && typeof raw.override === 'object' ? raw.override : {};
      return {
        sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
        found: raw.found === true,
        subagent: raw.subagent === true,
        override: { mode: typeof ov.mode === 'string' ? ov.mode : 'follow', skill: typeof ov.skill === 'string' ? ov.skill : null },
        source: raw.source === 'session' ? 'session' : 'global',
        enabled: raw.enabled === true,
        skill: typeof raw.skill === 'string' ? raw.skill : null,
        gateActive: raw.gateActive === true,
        approved: raw.approved === true,
      };
    }
    function applyStatePayload(data, keepSession) {
      if (!data || typeof data.defaultEnabled !== 'boolean') throw new Error('Unexpected response');
      const patch = {
        phase: 'ready',
        defaults: {
          defaultEnabled: data.defaultEnabled,
          defaultSkill: typeof data.defaultSkill === 'string' ? data.defaultSkill : 'grilling',
          gateScope: data.gateScope === 'all' ? 'all' : 'grilling',
          optionsLanguage: ['auto', 'zh', 'en'].includes(data.optionsLanguage) ? data.optionsLanguage : 'auto',
          summaryConfirm: data.summaryConfirm !== false,
          floatingBallEnabled: data.floatingBallEnabled !== false,
          updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
        },
        defaultActive: normalizeActive(data.defaultActive || data.active),
        error: null,
      };
      if (keepSession) patch.session = normalizeSession(data.session);
      return patch;
    }
    async function refresh() {
      if (inflight) return;
      inflight = true;
      const seq = ++requestSeq;
      const sid = storeState.sessionId;
      if (storeState.phase === 'idle') commit({ phase: 'loading' });
      try {
        const url = `${API}/state${sid ? `?sessionId=${encodeURIComponent(sid)}` : ''}`;
        const response = await fetch(url, {
          method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (seq !== requestSeq) return;
        const keepToggleError = storeState.error && storeState.error.kind === 'toggle' ? storeState.error : null;
        commit({ ...applyStatePayload(data, true), error: keepToggleError });
      } catch (error) {
        if (seq !== requestSeq) return;
        if (storeState.error && storeState.error.kind === 'toggle') {
          commit({ phase: storeState.defaults === null ? 'error' : 'ready' });
        } else {
          commit({
            phase: storeState.defaults === null ? 'error' : 'ready',
            error: { kind: 'sync', message: storeState.defaults === null ? '无法连接技能服务，将自动重试' : '状态同步中断，正在自动重试' },
          });
        }
      } finally {
        inflight = false;
      }
    }
    function schedulePoll() {
      if (pollTimer !== null) return;
      pollTimer = setTimeout(async () => {
        pollTimer = null;
        if (listeners.size === 0) return;
        await refresh();
        if (listeners.size > 0) schedulePoll();
      }, POLL_INTERVAL_MS);
    }
    function subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        void refresh();
        schedulePoll();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
      };
    }
    function useStore() {
      const [snap, setSnap] = React.useState(storeState);
      React.useEffect(() => {
        setSnap(storeState);
        return subscribe((next) => setSnap(next));
      }, []);
      return snap;
    }
    function setActiveSession(sessionId) {
      const id = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
      if (storeState.sessionId === id) return;
      requestSeq += 1;
      inflight = false;
      commit({ sessionId: id, session: null });
      if (listeners.size > 0) void refresh();
    }
    async function postJson(path, body) {
      const response = await fetch(`${API}${path}`, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok || !data) {
        throw new Error(data && typeof data.message === 'string' ? data.message : `服务返回异常（HTTP ${response.status}）`);
      }
      return data;
    }
    async function updateDefaults(patch) {
      if (storeState.pending) return;
      commit({ pending: 'defaults', error: null });
      try {
        const data = await postJson('/defaults', patch);
        commit({ ...applyStatePayload(data, false), pending: null });
        await refresh();
      } catch (error) {
        commit({ pending: null, error: { kind: 'settings', message: describeFailure(error) } });
      }
    }
    async function updateSession(action, skill) {
      const sid = storeState.sessionId;
      if (!sid || storeState.pending) return;
      commit({ pending: action, error: null });
      try {
        const data = await postJson('/session', skill ? { sessionId: sid, action, skill } : { sessionId: sid, action });
        const patch = applyStatePayload(data, true);
        commit({ ...patch, pending: null });
      } catch (error) {
        commit({ pending: null, error: { kind: 'toggle', message: describeFailure(error) } });
      }
    }
    async function refreshSkills() {
      if (storeState.skillsPhase === 'loading') return;
      commit({ skillsPhase: 'loading', skillsError: null });
      try {
        const response = await fetch(`${API}/skills`, { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data || !Array.isArray(data.skills)) throw new Error('Unexpected response');
        const skills = [];
        const seen = new Set();
        for (const item of data.skills) {
          if (!item || typeof item.name !== 'string' || item.name.length === 0 || seen.has(item.name)) continue;
          seen.add(item.name);
          skills.push({
            name: item.name,
            description: typeof item.description === 'string' ? item.description : '',
            source: typeof item.source === 'string' ? item.source : 'custom',
            provider: typeof item.provider === 'string' ? item.provider : '',
            builtin: item.builtin === true,
          });
        }
        commit({ skillsPhase: 'ready', skills, skillsError: null });
      } catch (error) {
        commit({ skillsPhase: 'error', skillsError: '读取技能列表失败，请点击刷新重试' });
      }
    }

    // ---- Icons ---------------------------------------------------------------
    function FlameIcon({ size = 16 } = {}) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z' }),
      );
    }
    function RefreshIcon({ spinning = false } = {}) {
      return h('svg', { className: 'grilling-refresh-icon' + (spinning ? ' is-spinning' : ''), viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M20 11a8 8 0 0 0-14.9-3' }), h('path', { d: 'M4 4v4h4' }), h('path', { d: 'M4 13a8 8 0 0 0 14.9 3' }), h('path', { d: 'M20 20v-4h-4' }),
      );
    }
    function ChevronIcon({ open = false } = {}) {
      return h('span', { className: 'grilling-qa-chevron' + (open ? ' is-open' : ''), 'aria-hidden': true },
        h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M6 9l6 6 6-6' })),
      );
    }
    function CloseIcon({ size = 16 } = {}) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true }, h('path', { d: 'M6 6l12 12M18 6L6 18' }));
    }
    function GrillingNavIcon(iconProps) {
      const raw = iconProps && typeof iconProps.size === 'number' && iconProps.size > 0 ? iconProps.size : 16;
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: raw, height: raw, opacity: iconProps && iconProps.active === false ? 0.75 : 1 }, 'aria-hidden': 'true' },
        h(FlameIcon, { size: raw }),
      );
    }

    function SummaryConfirmDialog({ T, onCancel, onConfirm }) {
      if (typeof document === 'undefined') return null;
      return createPortal(
        h('div', {
          className: 'grilling-modal-layer', role: 'presentation',
          onClick: (e) => { if (e.target === e.currentTarget) onCancel(); },
        },
          h('div', { className: 'grilling-modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': T.summaryConfirmWarnTitle },
            h('div', { className: 'grilling-modal-title' }, T.summaryConfirmWarnTitle),
            h('p', { className: 'grilling-modal-body' }, T.summaryConfirmOff),
            h('div', { className: 'grilling-modal-actions' },
              h('button', { type: 'button', className: 'grilling-mini-btn', onClick: onCancel }, T.cancel),
              h('button', { type: 'button', className: 'grilling-mini-btn is-primary grilling-btn-danger', onClick: onConfirm }, T.confirmClose),
            ),
          ),
        ),
        document.body,
      );
    }

    // ---- Floating ball (portal to body; draggable; hide to edge tab) ---------
    const POS_KEY = 'dsh-grilling.ball.pos.v2';
    const HIDDEN_KEY = 'dsh-grilling.ball.hidden.v2';
    const BALL_SIZE = 44;
    let openSettingsFallback = null;
    let shortcutsService = null;

    function readPos() {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      // Keep the default resting place clear of bottom-right overlays
      // (task strip, grill-deck pill, desktop pets) so the ball is visible
      // and clickable on first launch. Users can drag it anywhere afterwards.
      const fallback = { x: Math.max(8, vw - 64), y: Math.max(8, Math.round(vh * 0.58)) };
      try {
        const raw = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
        if (raw && typeof raw.x === 'number' && typeof raw.y === 'number') {
          return {
            x: Math.min(Math.max(4, raw.x), Math.max(4, vw - BALL_SIZE - 4)),
            y: Math.min(Math.max(4, raw.y), Math.max(4, vh - BALL_SIZE - 4)),
          };
        }
      } catch { /* ignore */ }
      return fallback;
    }
    function savePos(pos) { try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* ignore */ } }
    function readHidden() { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } }
    function saveHidden(v) { try { localStorage.setItem(HIDDEN_KEY, v ? '1' : '0'); } catch { /* ignore */ } }

    function clickGrillingNav() {
      try {
        const dialog = document.querySelector('[data-shortcut-modal="settings"]');
        if (!dialog) return false;
        const textOf = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
        const navs = Array.from(dialog.querySelectorAll('[role="tab"],[role="menuitem"],button,[role="button"],a'));
        const target = navs
          .filter((el) => /先问后做|Ask First/i.test(textOf(el)))
          .sort((a, b) => textOf(a).length - textOf(b).length)[0];
        if (target) { target.click(); return true; }
      } catch { /* ignore */ }
      return false;
    }
    function scheduleGrillingNav(attempt = 0) {
      if (clickGrillingNav()) return;
      if (attempt < 18) setTimeout(() => scheduleGrillingNav(attempt + 1), 120);
    }

    function tryOpenSettings() {
      if (typeof openSettingsFallback === 'function') {
        try { openSettingsFallback(SETTINGS_SECTION_ID); return; } catch { /* fall through */ }
      }
      // DSH settings is a single shell-owned modal. The official way in is its
      // registered `settings.open` shortcut command; invoke it through the
      // shortcuts service instead of guessing a sidebar button by text.
      try {
        const sc = shortcutsService;
        const registry = sc && (sc.registry || (sc.service && sc.service.registry));
        if (registry && typeof registry.invoke === 'function') {
          if (document.querySelector('[data-shortcut-modal="settings"]')) {
            scheduleGrillingNav();
            return;
          }
          registry.invoke('settings.open', {
            region: 'page',
            modal: null,
            target: document.activeElement && document.activeElement instanceof Element ? document.activeElement : null,
          });
          scheduleGrillingNav();
          return;
        }
      } catch { /* fall through */ }
      try {
        // Fallback: open the account menu, then click the exact Settings item.
        const candidates = Array.from(document.querySelectorAll('button,[role="button"],[aria-haspopup],a'));
        const textOf = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
        const settingsBtn = candidates.find((el) => {
          const aria = (el.getAttribute('aria-label') || '').trim();
          return /^(账号菜单|账户菜单|Account menu|Account)$/i.test(aria);
        });
        if (settingsBtn) {
          settingsBtn.click();
          setTimeout(() => {
            const items = Array.from(document.querySelectorAll('[role="menuitem"],button,[role="button"],[role="tab"],a'));
            const settingsItem = items.find((el) => /^(设置|Settings)$/i.test(textOf(el)));
            if (settingsItem) settingsItem.click();
            scheduleGrillingNav();
          }, 260);
        }
      } catch { /* ignore */ }
    }

    function FloatingBall(props) {
      const sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : null;
      const snap = useStore();
      const [pos, setPos] = React.useState(readPos);
      const [hidden, setHidden] = React.useState(readHidden);
      const [open, setOpen] = React.useState(false);
      const [warnSummaryOpen, setWarnSummaryOpen] = React.useState(false);
      const dragRef = React.useRef(null);
      const movedRef = React.useRef(false);

      React.useEffect(() => { setActiveSession(sessionId); }, [sessionId]);
      // The floating panel is the main entry point for per-session skill
      // overrides, so it must populate the skill list on its own instead of
      // relying on the settings page having been opened first.
      React.useEffect(() => { if (storeState.skillsPhase === 'idle') void refreshSkills(); }, []);
      React.useEffect(() => {
        const onResize = () => setPos((p) => {
          const next = {
            x: Math.min(Math.max(4, p.x), Math.max(4, window.innerWidth - BALL_SIZE - 4)),
            y: Math.min(Math.max(4, p.y), Math.max(4, window.innerHeight - BALL_SIZE - 4)),
          };
          savePos(next);
          return next;
        });
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, []);

      if (typeof document === 'undefined') return null;
      if (snap.defaults?.floatingBallEnabled === false) return null;
      const pref = snap.defaults?.optionsLanguage ?? 'auto';
      const T = textFor(pref);
      const s = snap.session;
      const isSub = s?.subagent === true;
      const on = !isSub && s?.enabled === true;
      const gate = !isSub && s?.gateActive === true;
      const overrideMode = s?.override?.mode ?? 'follow';
      const isOverride = overrideMode !== 'follow';
      const pending = snap.pending !== null;

      function hideBall() {
        setHidden(true); saveHidden(true); setOpen(false);
      }
      function onPointerDown(e) {
        if (e.button !== undefined && e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
        movedRef.current = false;
      }
      function onPointerMove(e) {
        const d = dragRef.current;
        if (!d) return;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (!movedRef.current && Math.hypot(dx, dy) < 4) return;
        movedRef.current = true;
        const next = {
          x: Math.min(Math.max(4, d.origX + dx), Math.max(4, window.innerWidth - BALL_SIZE - 4)),
          y: Math.min(Math.max(4, d.origY + dy), Math.max(4, window.innerHeight - BALL_SIZE - 4)),
        };
        setPos(next);
      }
      function onPointerUp(e) {
        const d = dragRef.current;
        dragRef.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
        if (!d) return;
        if (movedRef.current) {
          savePos(pos);
        } else {
          setOpen((v) => !v);
        }
      }

      let content;
      if (hidden) {
        const side = pos.x + BALL_SIZE / 2 < window.innerWidth / 2 ? 'left' : 'right';
        const top = Math.min(Math.max(8, pos.y), Math.max(8, window.innerHeight - 66));
        content = h('div', { className: 'grilling-edge-layer' },
          h('button', {
            type: 'button', className: `grilling-edge-tab is-${side}`, style: { top: `${top}px` },
            title: T.appName + ' · ' + (T.expand || ''), 'aria-label': `${T.appName} — ${T.followGlobal}`,
            onClick: () => { setHidden(false); saveHidden(false); setOpen(true); },
          }, h(FlameIcon, { size: 15 })),
        );
      } else {
        const panelWidth = 292;
        let left = pos.x > window.innerWidth / 2 ? pos.x - panelWidth - 8 : pos.x + BALL_SIZE + 8;
        left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - panelWidth - 8));
        const top = Math.min(Math.max(8, pos.y - 170), Math.max(8, window.innerHeight - 360));
        const skills = Array.isArray(snap.skills) ? snap.skills : [];
        const selectedSkillValue = overrideMode === 'skill' ? (s?.override?.skill || '') : (overrideMode === 'on' ? '__on_default__' : '');
        content = h('div', { className: 'grilling-float-layer' },
          h('button', {
            type: 'button', className: 'grilling-ball', style: { left: `${pos.x}px`, top: `${pos.y}px` },
            title: T.appName, 'aria-label': T.appName, 'aria-expanded': open,
            onPointerDown, onPointerMove, onPointerUp, onClick: (e) => e.preventDefault(),
          },
            h(FlameIcon, { size: 19 }),
            h('span', { className: 'grilling-ball-dot' + (gate && !s?.approved ? ' is-gate' : on ? ' is-on' : '') }),
          ),
          open ? h('div', { className: 'grilling-panel', style: { left: `${left}px`, top: `${top}px` }, role: 'dialog', 'aria-label': T.appName },
            h('div', { className: 'grilling-panel-head' },
              h('span', { style: { display: 'inline-flex' } }, h(FlameIcon, { size: 16 })),
              h('span', { className: 'grilling-panel-title' }, T.appName),
              h('button', { type: 'button', className: 'grilling-panel-close', title: T.close, 'aria-label': T.close, onClick: () => setOpen(false) }, h(CloseIcon, { size: 15 })),
            ),
            h('div', { className: 'grilling-panel-state' },
              h('div', { className: 'grilling-panel-state-main' },
                h('span', { className: 'grilling-panel-state-label' }, isSub ? T.subagent : isOverride ? T.sessionOverride : T.followGlobal),
                h('span', { className: 'grilling-panel-state-sub' }, isSub ? T.followHint : isOverride ? T.overrideHint : T.followHint),
              ),
              h('span', { className: 'grilling-badge-soft ' + (isSub ? 'is-off' : on ? 'is-on' : 'is-off') }, isSub ? T.disabled : on ? T.enabled : T.disabled),
            ),
            isSub ? h('p', { className: 'grilling-panel-note' }, T.subagent + ' · ' + T.followHint) : h(React.Fragment, null,
              h('div', { className: 'grilling-panel-row' },
                h('div', null,
                  h('div', { className: 'grilling-panel-row-label' }, T.sessionSwitch),
                  h('div', { className: 'grilling-panel-row-desc' }, on ? T.enabled : T.disabled),
                ),
                h('button', {
                  type: 'button', role: 'switch', className: 'grilling-settings-switch' + (on ? ' is-on' : ''),
                  'aria-checked': on, 'aria-label': T.sessionSwitch, disabled: pending || snap.phase !== 'ready',
                  onClick: () => updateSession(on ? 'off' : 'on'),
                }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
              ),
              h('div', { className: 'grilling-panel-row', style: { flexDirection: 'column', alignItems: 'stretch', gap: '2px' } },
                h('div', { className: 'grilling-panel-row-label' }, T.sessionSkill),
                h('select', {
                  className: 'grilling-select', disabled: pending || skills.length === 0,
                  value: overrideMode === 'skill' ? (s?.override?.skill || '') : '',
                  onChange: (e) => { const v = e.target.value; if (v) updateSession('skill', v); },
                },
                  h('option', { value: '' }, overrideMode === 'on' ? `${T.followGlobal} (${s?.skill || snap.defaults?.defaultSkill || ''})` : `${T.followGlobal} (${snap.defaults?.defaultSkill || ''})`),
                  skills.map((sk) => h('option', { key: sk.name, value: sk.name }, sk.name)),
                ),
              ),
              h('div', { className: 'grilling-panel-row' },
                h('div', null,
                  h('div', { className: 'grilling-panel-row-label' }, T.summaryConfirm),
                  h('div', { className: 'grilling-panel-row-desc' }, snap.defaults?.summaryConfirm === false ? T.off : T.on),
                ),
                h('button', {
                  type: 'button', role: 'switch', className: 'grilling-settings-switch' + (snap.defaults?.summaryConfirm !== false ? ' is-on' : ''),
                  'aria-checked': snap.defaults?.summaryConfirm !== false, 'aria-label': T.summaryConfirm, disabled: pending || snap.phase !== 'ready',
                  onClick: () => {
                    if (snap.defaults?.summaryConfirm !== false) setWarnSummaryOpen(true);
                    else updateDefaults({ summaryConfirm: true });
                  },
                }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
              ),
              h('div', { className: 'grilling-panel-row' },
                h('div', null,
                  h('div', { className: 'grilling-panel-row-label' }, T.gateLabel),
                  h('div', { className: 'grilling-panel-row-desc' }, gate ? (s?.approved ? T.gateApproved : T.gatePending) : T.gateOff),
                ),
                h('span', { className: 'grilling-badge-soft ' + (gate ? (s?.approved ? 'is-on' : 'is-warn') : 'is-off') }, gate ? (s?.approved ? T.planApproved : T.planWaiting) : T.gateOff),
              ),
              h('div', { className: 'grilling-panel-actions' },
                h('button', { type: 'button', className: 'grilling-mini-btn', disabled: pending || overrideMode === 'follow', onClick: () => updateSession('follow') }, T.restoreFollow),
                h('button', { type: 'button', className: 'grilling-mini-btn', onClick: tryOpenSettings }, T.openSettings),
                h('button', { type: 'button', className: 'grilling-mini-btn', onClick: hideBall }, T.hideBall),
              ),
              snap.error ? h('p', { className: 'grilling-panel-note', role: 'alert' }, snap.error.message) : null,
            ),
          ) : null,
          open && warnSummaryOpen ? h(SummaryConfirmDialog, {
            T,
            onCancel: () => setWarnSummaryOpen(false),
            onConfirm: () => { setWarnSummaryOpen(false); updateDefaults({ summaryConfirm: false }); },
          }) : null,
        );
      }
      return createPortal(content, document.body);
    }

    // ---- Settings panel ------------------------------------------------------
    function GrillingSettingsPanel(props) {
      const snap = useStore();
      const T = textFor(snap.defaults?.optionsLanguage ?? 'auto');
      const hideHead = props && props.hideHead === true;
      const [warnSummaryOpen, setWarnSummaryOpen] = React.useState(false);
      React.useEffect(() => { void refreshSkills(); }, []);
      const defaults = snap.defaults;
      const summaryOn = defaults?.summaryConfirm !== false;
      const ballOn = defaults?.floatingBallEnabled !== false;
      const ready = snap.phase === 'ready' && defaults !== null;
      const pending = snap.pending !== null;
      const skills = Array.isArray(snap.skills) ? snap.skills : [];
      const defaultSkill = defaults?.defaultSkill ?? '';
      const defaultActive = snap.defaultActive;
      const showSkillError = snap.skillsPhase === 'error' && snap.skillsError;
      const selectedMissing = ready && skills.length > 0 && defaultSkill && !skills.some((s) => s.name === defaultSkill);

      const skillList = skills.map((sk) => {
        const selected = sk.name === defaultSkill;
        return h('button', {
          key: sk.name, type: 'button', role: 'radio', 'aria-checked': selected, disabled: pending || !ready,
          className: 'grilling-skill-option' + (selected ? ' is-selected' : ''),
          onClick: () => { if (!selected) updateDefaults({ defaultSkill: sk.name }); },
        },
          h('span', { className: 'grilling-skill-option-name' },
            h('span', { style: { width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block', background: selected ? 'var(--dsw-alias-brand-primary, #2563eb)' : 'transparent', border: selected ? 'none' : '1px solid rgba(127,127,127,.5)' } }),
            sk.name,
            sk.builtin ? h('span', { className: 'grilling-badge-soft' }, 'builtin') : null,
            selected ? h('span', { className: 'grilling-badge-soft is-on' }, T.on) : null,
          ),
          sk.description ? h('span', { className: 'grilling-skill-option-desc' }, sk.description) : null,
        );
      });

      function seg(options, value, onChange, disabled) {
        return h('div', { className: 'grilling-seg', role: 'group' },
          options.map((opt) => h('button', {
            key: opt.value, type: 'button', className: 'grilling-seg-btn' + (value === opt.value ? ' is-active' : ''),
            'aria-pressed': value === opt.value, disabled, onClick: () => { if (value !== opt.value) onChange(opt.value); },
          }, opt.label)),
        );
      }

      return h(React.Fragment, null,
        h('div', { className: 'grilling-settings' },
        hideHead ? null : h('div', { className: 'grilling-settings-head' },
          h('h2', { className: 'grilling-settings-title' }, T.settingsTitle),
          h('p', { className: 'grilling-settings-subtitle' }, T.settingsSubtitle),
        ),
        !ready ? h('div', { className: 'grilling-notice is-warn', role: 'status' }, snap.phase === 'error' ? T.loadError : T.loading) : null,
        snap.error ? h('div', { className: 'grilling-notice is-warn', role: 'alert' }, snap.error.message) : null,
        h('section', { className: 'grilling-group' },
          h('div', { className: 'grilling-group-title' }, T.groupGlobal),
          h('div', { className: 'grilling-card' },
            h('div', { className: 'grilling-row' },
              h('div', { className: 'grilling-row-text' },
                h('div', { className: 'grilling-row-label' }, T.defaultEnabled),
                h('div', { className: 'grilling-row-desc' }, T.defaultEnabledDesc),
              ),
              h('button', {
                type: 'button', role: 'switch', className: 'grilling-settings-switch' + (defaults?.defaultEnabled ? ' is-on' : ''),
                'aria-checked': defaults?.defaultEnabled === true, 'aria-label': T.defaultEnabled, disabled: !ready || pending,
                onClick: () => updateDefaults({ defaultEnabled: !defaults?.defaultEnabled }),
              }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
            ),
            h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
            h('div', { className: 'grilling-row', style: { alignItems: 'flex-start' } },
              h('div', { className: 'grilling-row-text', style: { flex: 1 } },
                h('div', { className: 'grilling-row-label' }, T.defaultSkill),
                h('div', { className: 'grilling-row-desc' }, T.defaultSkillDesc),
                defaultActive && defaultActive.name === defaultSkill && !defaultActive.available
                  ? h('div', { className: 'grilling-notice is-warn', role: 'status', style: { marginTop: '8px' } }, `${T.unavailable}: ${defaultSkill}`)
                  : null,
              ),
              h('div', { className: 'grilling-current' },
                h('span', { className: 'grilling-pill', title: defaultSkill || undefined },
                  h('span', { className: 'grilling-pill-name' }, defaultSkill || '—'),
                ),
              ),
            ),
            h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
            h('div', { className: 'grilling-row', style: { alignItems: 'flex-start' } },
              h('div', { className: 'grilling-row-text' },
                h('div', { className: 'grilling-row-label' }, T.gateScope),
                h('div', { className: 'grilling-row-desc' }, T.gateScopeDesc),
              ),
              seg([
                { value: 'grilling', label: T.gateScopeGrilling },
                { value: 'all', label: T.gateScopeAll },
              ], defaults?.gateScope ?? 'grilling', (v) => updateDefaults({ gateScope: v }), !ready || pending),
            ),
            h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
            h('div', { className: 'grilling-row', style: { alignItems: 'flex-start' } },
              h('div', { className: 'grilling-row-text' },
                h('div', { className: 'grilling-row-label' }, T.optionsLanguage),
                h('div', { className: 'grilling-row-desc' }, T.optionsLanguageDesc),
              ),
              seg([
                { value: 'auto', label: T.langAuto },
                { value: 'zh', label: T.langZh },
                { value: 'en', label: T.langEn },
              ], defaults?.optionsLanguage ?? 'auto', (v) => updateDefaults({ optionsLanguage: v }), !ready || pending),
            ),
            h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
            h('div', { className: 'grilling-row' },
              h('div', { className: 'grilling-row-text' },
                h('div', { className: 'grilling-row-label' }, T.summaryConfirm),
                h('div', { className: 'grilling-row-desc' }, T.summaryConfirmDesc),
              ),
              h('button', {
                type: 'button', role: 'switch', className: 'grilling-settings-switch' + (summaryOn ? ' is-on' : ''),
                'aria-checked': summaryOn, 'aria-label': T.summaryConfirm, disabled: !ready || pending,
                onClick: () => {
                  if (summaryOn) setWarnSummaryOpen(true);
                  else updateDefaults({ summaryConfirm: true });
                },
              }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
            ),
            h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
            h('div', { className: 'grilling-row' },
              h('div', { className: 'grilling-row-text' },
                h('div', { className: 'grilling-row-label' }, T.floatingBall),
                h('div', { className: 'grilling-row-desc' }, T.floatingBallDesc),
              ),
              h('button', {
                type: 'button', role: 'switch', className: 'grilling-settings-switch' + (ballOn ? ' is-on' : ''),
                'aria-checked': ballOn, 'aria-label': T.floatingBall, disabled: !ready || pending,
                onClick: () => updateDefaults({ floatingBallEnabled: !ballOn }),
              }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
            ),
          ),
        ),
        h('section', { className: 'grilling-group' },
          h('div', { className: 'grilling-group-head' },
            h('div', { className: 'grilling-group-title-wrap' },
              h('span', { className: 'grilling-group-title' }, T.groupSkills),
              snap.skillsPhase === 'ready' ? h('span', { className: 'grilling-count' }, `${skills.length} ${T.count}`) : null,
            ),
            h('button', { type: 'button', className: 'grilling-link', disabled: snap.skillsPhase === 'loading', title: T.refresh, onClick: () => { void refreshSkills(); } },
              h(RefreshIcon, { spinning: snap.skillsPhase === 'loading' }),
              h('span', null, snap.skillsPhase === 'loading' ? T.loading : T.refresh),
            ),
          ),
          showSkillError ? h('div', { className: 'grilling-notice is-error', role: 'alert' }, snap.skillsError) : null,
          selectedMissing ? h('div', { className: 'grilling-notice is-warn', role: 'status' }, `${T.unavailable}: ${defaultSkill}`) : null,
          h('div', { className: 'grilling-card' },
            h('div', { className: 'grilling-skill-list', role: 'radiogroup', 'aria-label': T.defaultSkill, 'aria-busy': pending || snap.skillsPhase === 'loading' ? 'true' : undefined },
              snap.skillsPhase === 'loading' && skills.length === 0 ? h('div', { className: 'grilling-notice', role: 'status' }, T.loading) : skillList,
            ),
          ),
        ),
        h('section', { className: 'grilling-group' },
          h('div', { className: 'grilling-group-title' }, T.groupHow),
          h('p', { className: 'grilling-footnote' }, T.howText),
          h('p', { className: 'grilling-footnote' }, T.footnote),
        ),
        ),
        warnSummaryOpen ? h(SummaryConfirmDialog, {
          T,
          onCancel: () => setWarnSummaryOpen(false),
          onConfirm: () => { setWarnSummaryOpen(false); updateDefaults({ summaryConfirm: false }); },
        }) : null,
      );
    }

    // ---- Left sidebar main panel ---------------------------------------------
    function GrillingMainPanel(props) {
      const snap = useStore();
      const T = textFor(snap.defaults?.optionsLanguage ?? 'auto');
      const propSessionId = props && typeof props.sessionId === 'string' ? props.sessionId : null;
      React.useEffect(() => { if (propSessionId) setActiveSession(propSessionId); }, [propSessionId]);
      React.useEffect(() => { if (storeState.skillsPhase === 'idle') void refreshSkills(); }, []);
      const s = snap.session;
      const hasSession = !!(s && typeof s.sessionId === 'string' && s.sessionId !== '');
      const isSub = s?.subagent === true;
      const on = !isSub && s?.enabled === true;
      const gate = !isSub && s?.gateActive === true;
      const overrideMode = s?.override?.mode ?? 'follow';
      const isOverride = overrideMode !== 'follow';
      const pending = snap.pending !== null;
      const ready = snap.phase === 'ready';
      const skills = Array.isArray(snap.skills) ? snap.skills : [];
      const currentSessionSkill = overrideMode === 'skill'
        ? (s?.override?.skill || '')
        : (overrideMode === 'on' ? (s?.skill || snap.defaults?.defaultSkill || '') : (snap.defaults?.defaultSkill || ''));

      return h('div', { className: 'grilling-main' },
        h('div', { className: 'grilling-main-inner' },
          h('div', { className: 'grilling-main-head' },
            h('div', { className: 'grilling-main-title-row' },
              h(FlameIcon, { size: 20 }),
              h('h1', { className: 'grilling-main-title' }, T.settingsTitle),
            ),
            h('p', { className: 'grilling-main-subtitle' }, T.mainSubtitle),
          ),
          h('section', { className: 'grilling-group' },
            h('div', { className: 'grilling-group-title' }, T.groupSession),
            !hasSession
              ? h('div', { className: 'grilling-card' },
                  h('div', { className: 'grilling-main-empty' }, T.noSession),
                )
              : h('div', { className: 'grilling-card grilling-main-session' },
                  h('div', { className: 'grilling-row' },
                    h('div', { className: 'grilling-row-text' },
                      h('div', { className: 'grilling-row-label' }, isSub ? T.subagent : isOverride ? T.sessionOverride : T.followGlobal),
                      h('div', { className: 'grilling-row-desc' }, isSub ? T.followHint : isOverride ? T.overrideHint : T.followHint),
                    ),
                    h('span', { className: 'grilling-badge-soft ' + (isSub ? 'is-off' : on ? 'is-on' : 'is-off') }, isSub ? T.disabled : on ? T.enabled : T.disabled),
                  ),
                  isSub
                    ? h('div', { className: 'grilling-main-empty' }, T.subagent + ' · ' + T.followHint)
                    : h(React.Fragment, null,
                        h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
                        h('div', { className: 'grilling-row' },
                          h('div', { className: 'grilling-row-text' },
                            h('div', { className: 'grilling-row-label' }, T.sessionSwitch),
                            h('div', { className: 'grilling-row-desc' }, on ? T.enabled : T.disabled),
                          ),
                          h('button', {
                            type: 'button', role: 'switch', className: 'grilling-settings-switch' + (on ? ' is-on' : ''),
                            'aria-checked': on, 'aria-label': T.sessionSwitch, disabled: pending || !ready,
                            onClick: () => updateSession(on ? 'off' : 'on'),
                          }, h('span', { className: 'grilling-track', 'aria-hidden': 'true' }, h('span', { className: 'grilling-knob' }))),
                        ),
                        h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
                        h('div', { className: 'grilling-row' },
                          h('div', { className: 'grilling-row-text' },
                            h('div', { className: 'grilling-row-label' }, T.sessionSkill),
                            h('div', { className: 'grilling-row-desc' }, currentSessionSkill || '—'),
                          ),
                          h('select', {
                            className: 'grilling-select grilling-main-select', 'aria-label': T.sessionSkill,
                            disabled: pending || skills.length === 0,
                            value: overrideMode === 'skill' ? (s?.override?.skill || '') : '',
                            onChange: (e) => { const v = e.target.value; if (v) updateSession('skill', v); },
                          },
                            h('option', { value: '' }, overrideMode === 'on' ? `${T.followGlobal} (${s?.skill || snap.defaults?.defaultSkill || ''})` : `${T.followGlobal} (${snap.defaults?.defaultSkill || ''})`),
                            skills.map((sk) => h('option', { key: sk.name, value: sk.name }, sk.name)),
                          ),
                        ),
                        h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
                        h('div', { className: 'grilling-row' },
                          h('div', { className: 'grilling-row-text' },
                            h('div', { className: 'grilling-row-label' }, T.gateLabel),
                            h('div', { className: 'grilling-row-desc' }, gate ? (s?.approved ? T.gateApproved : T.gatePending) : T.gateOff),
                          ),
                          h('span', { className: 'grilling-badge-soft ' + (gate ? (s?.approved ? 'is-on' : 'is-warn') : 'is-off') }, gate ? (s?.approved ? T.planApproved : T.planWaiting) : T.gateOff),
                        ),
                        h('div', { className: 'grilling-divider', 'aria-hidden': 'true' }),
                        h('div', { className: 'grilling-main-actions' },
                          h('button', { type: 'button', className: 'grilling-mini-btn', disabled: pending || overrideMode === 'follow', onClick: () => updateSession('follow') }, T.restoreFollow),
                          h('button', { type: 'button', className: 'grilling-mini-btn', onClick: () => { void refreshSkills(); } }, T.refresh),
                        ),
                      ),
                  snap.error ? h('div', { className: 'grilling-main-empty', role: 'alert' }, snap.error.message) : null,
                ),
          ),
          h(GrillingSettingsPanel, { hideHead: true }),
        ),
      );
    }

    // ---- Answered bubbles (borrowed from dsh-grill-deck approach) ------------
    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
    function isRenderableOption(option) {
      return isRecord(option) && typeof option.label === 'string' && option.label.trim() !== '';
    }
    function parseQuestions(raw) {
      let parsed;
      try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
      if (!isRecord(parsed) || !Array.isArray(parsed.questions) || parsed.questions.length === 0) return null;
      const seen = new Set();
      const questions = [];
      for (let index = 0; index < parsed.questions.length; index += 1) {
        const question = parsed.questions[index];
        if (!isRecord(question)) return null;
        if (typeof question.question !== 'string' || question.question.trim() === '') return null;
        const rawId = typeof question.id === 'string' ? question.id.trim() : '';
        const base = rawId === '' ? `q${index + 1}` : rawId;
        let id = base;
        let suffix = 2;
        while (seen.has(id)) { id = `${base}#${suffix}`; suffix += 1; }
        seen.add(id);
        const options = Array.isArray(question.options)
          ? question.options.filter(isRenderableOption).map((option) => ({
              label: option.label,
              ...(typeof option.description === 'string' ? { description: option.description } : {}),
            }))
          : [];
        questions.push({
          id,
          question: question.question,
          ...(typeof question.detail === 'string' && question.detail !== '' ? { detail: question.detail } : {}),
          ...(typeof question.header === 'string' && question.header !== '' ? { header: question.header } : {}),
          ...(options.length > 0 ? { options } : {}),
          ...(question.multi_select === true || question.multiSelect === true ? { multiSelect: true } : {}),
        });
      }
      return questions;
    }
    function jsonValue(text) {
      let parsed;
      try { parsed = JSON.parse(text); } catch { return null; }
      return isRecord(parsed) ? parsed : null;
    }
    function resultAnswersOf(questions, message) {
      if (!isRecord(message) || message.isError === true) return undefined;
      const content = message.content;
      if (!Array.isArray(content) || content.length !== 1) return undefined;
      const part = content[0];
      if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return undefined;
      const value = jsonValue(part.text);
      if (value === null || value.pending === true || !Array.isArray(value.answers) || value.answers.length !== questions.length) return undefined;
      const ids = new Set(questions.map((question) => question.id));
      const answers = [];
      for (const answer of value.answers) {
        if (!isRecord(answer) || typeof answer.id !== 'string' || !ids.delete(answer.id)
          || !Array.isArray(answer.selected) || !answer.selected.every((item) => typeof item === 'string')
          || (answer.custom !== undefined && typeof answer.custom !== 'string')) return undefined;
        answers.push({ id: answer.id, selected: [...answer.selected], ...(answer.custom !== undefined ? { custom: answer.custom } : {}) });
      }
      return answers;
    }
    const RECOMMENDED_SUFFIX = /\s*[（(]\s*recommended\s*[）)]\s*$/iu;
    function stripRecommended(label) {
      const text = String(label);
      const stripped = text.replace(RECOMMENDED_SUFFIX, '');
      return stripped === '' ? text : stripped;
    }
    function answerText(selected, custom, zh) {
      const labels = (Array.isArray(selected) ? selected : []).map(stripRecommended).filter((label) => label !== '');
      const note = typeof custom === 'string' && custom.trim() !== '' ? `（${zh ? '补充' : 'note'}：${custom.trim()}）` : '';
      const base = labels.join(zh ? '、' : ', ');
      if (base !== '' && note !== '') return `${base} ${note}`;
      return base !== '' ? base : note;
    }
    function answerCopyText(data, zh) {
      return data.questions.map((question) => {
        const answer = data.answers.find((item) => item.id === question.id);
        const text = answer === undefined ? '' : answerText(answer.selected, answer.custom, zh);
        return `${question.question}\n${zh ? '答：' : 'A: '}${text === '' ? (zh ? '（跳过）' : '(skipped)') : text}`;
      }).join('\n\n');
    }
    function copyToClipboard(text) {
      if (typeof navigator === 'undefined' || navigator.clipboard === undefined || typeof navigator.clipboard.writeText !== 'function') return Promise.resolve(false);
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }

    const GRILL_ANSWER_KIND = 'grill-round-answer';
    const grillAnswerDefinition = {
      kind: GRILL_ANSWER_KIND,
      target: 'chat',
      match(event) {
        if (event.type === 'tool/call' && QUESTION_TOOL_NAMES.has(event.data.name)) {
          return { id: String(event.data.callId), role: 'start' };
        }
        if (event.type === 'tool/ptc-dispatch-start' && QUESTION_TOOL_NAMES.has(event.data.name)) {
          return { id: String(event.data.subCallId), role: 'start' };
        }
        if (event.type === 'tool/ptc-dispatch' && QUESTION_TOOL_NAMES.has(event.data.name)) {
          return { id: String(event.data.subCallId), role: 'update' };
        }
        if (event.type === 'tool/result' && event.surfaceOp === 'append'
          && isRecord(event.data.message) && isRecord(event.data.message.source)
          && typeof event.data.message.source.callId === 'string') {
          return { id: event.data.message.source.callId, role: 'update' };
        }
        return null;
      },
      start(_context, match) {
        const event = match.event;
        const args = event.type === 'tool/call' ? jsonValue(event.data.arguments) : event.data.arguments;
        return { questions: parseQuestions(args), answers: undefined, seq: 0, time: 0, callId: '' };
      },
      update(context, match) {
        const state = context.state;
        if (state === undefined || state.questions === null) return state;
        let message;
        let callId;
        if (match.event.type === 'tool/result') {
          message = match.event.data.message;
          callId = message.source.callId;
        } else if (match.event.type === 'tool/ptc-dispatch') {
          message = match.event.data;
          callId = match.event.data.subCallId;
        } else {
          return state;
        }
        const answers = resultAnswersOf(state.questions, message);
        if (answers === undefined) return state;
        return { ...state, answers, seq: match.event.seq, time: match.event.time, callId: String(callId) };
      },
      buildViewNode(context) {
        const state = context.state;
        if (state === undefined || state.answers === undefined) return null;
        return {
          key: context.key,
          id: context.id,
          kind: GRILL_ANSWER_KIND,
          target: 'chat',
          anchorSeq: state.seq,
          location: context.start?.location ?? { kind: 'unresolved' },
          groupTree: 'turn',
          visibility: 'visible',
          data: { callId: state.callId, time: state.time, questions: state.questions, answers: state.answers },
        };
      },
    };

    function AnsweredBubble(props) {
      const snap = useStore();
      const zh = uiLang(snap.defaults?.optionsLanguage ?? 'auto') === 'zh';
      const T = textFor(snap.defaults?.optionsLanguage ?? 'auto');
      const node = props.node;
      const data = isRecord(node) && isRecord(node.data) ? node.data : null;
      const [open, setOpen] = React.useState(false);
      const [copied, setCopied] = React.useState(false);
      if (!data || !Array.isArray(data.questions) || !Array.isArray(data.answers)) return null;
      const answered = data.answers.filter((a) => (Array.isArray(a.selected) && a.selected.length > 0) || (typeof a.custom === 'string' && a.custom.trim() !== '')).length;
      const total = data.questions.length;
      let timeText = '';
      if (typeof data.time === 'number' && Number.isFinite(data.time)) {
        try { timeText = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(data.time)); } catch { timeText = ''; }
      }
      async function copyAll() {
        const ok = await copyToClipboard(answerCopyText(data, zh));
        if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1400); }
      }
      return h('div', { className: 'grilling-qa-wrap' },
        h('div', { className: 'grilling-qa-bubble' },
          h('button', { type: 'button', className: 'grilling-qa-head', 'aria-expanded': open, onClick: () => setOpen((v) => !v) },
            h('span', { style: { display: 'inline-flex', color: 'var(--dsw-alias-brand-primary, #2563eb)' } }, h(FlameIcon, { size: 14 })),
            h('span', { className: 'grilling-qa-head-title' }, T.answerBubble),
            h('span', { className: 'grilling-qa-head-meta' }, `${answered}/${total} ${T.questionUnit}${timeText ? ` · ${timeText}` : ''}`),
            h('span', { style: { flex: 1 } }),
            h(ChevronIcon, { open }),
          ),
          open ? h('div', { className: 'grilling-qa-body' },
            data.questions.map((q) => {
              const ans = data.answers.find((a) => a.id === q.id);
              const selected = Array.isArray(ans?.selected) ? ans.selected : [];
              const custom = typeof ans?.custom === 'string' ? ans.custom.trim() : '';
              const answer = answerText(selected, custom, zh);
              return h('div', { key: q.id, className: 'grilling-qa-item' },
                q.header ? h('div', { className: 'grilling-qa-head-meta' }, q.header) : null,
                h('div', { className: 'grilling-qa-item-q' }, q.question),
                q.detail ? h('div', { className: 'grilling-qa-head-meta', style: { whiteSpace: 'pre-wrap' } }, q.detail) : null,
                Array.isArray(q.options) && q.options.length > 0 ? h('div', { className: 'grilling-qa-options' },
                  q.options.map((opt, i) => {
                    const picked = selected.includes(opt.label) || selected.map(stripRecommended).includes(stripRecommended(opt.label));
                    return h('span', { key: i, className: 'grilling-qa-option' + (picked ? ' is-picked' : ''), title: opt.description || undefined }, stripRecommended(opt.label));
                  }),
                ) : null,
                h('div', { className: 'grilling-qa-answer' },
                  h('b', null, (zh ? '所选答案：' : 'Answer: ')),
                  answer === '' ? (zh ? '（跳过）' : '(skipped)') : answer,
                ),
                custom !== '' ? h('div', { className: 'grilling-qa-answer' }, h('b', null, (zh ? '自定义输入：' : 'Custom input: ')), custom) : null,
              );
            }),
            h('div', { className: 'grilling-qa-actions' },
              h('button', { type: 'button', className: 'grilling-mini-btn', onClick: () => setOpen(false) }, T.collapse),
              h('button', { type: 'button', className: 'grilling-mini-btn is-primary', onClick: copyAll }, copied ? T.copied : T.copy),
            ),
          ) : null,
        ),
      );
    }

    // ---- Plan card (written plan tool view) ----------------------------------
    function PlanToolRow(props) {
      const snap = useStore();
      const T = textFor(snap.defaults?.optionsLanguage ?? 'auto');
      const block = props && isRecord(props.block) ? props.block : {};
      let args = null;
      try { args = typeof block.argsRaw === 'string' ? JSON.parse(block.argsRaw) : (block.argsRaw || block.args || null); } catch { args = null; }
      const title = args && typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : T.planTitle;
      const plan = args && typeof args.plan === 'string' ? args.plan : '';
      const files = args && Array.isArray(args.files) ? args.files.filter((f) => typeof f === 'string' && f.trim() !== '') : [];
      let status = null;
      let statusClass = 'is-warn';
      if (block.isError === true) { status = T.planError; statusClass = 'is-warn'; }
      else if (Array.isArray(block.content)) {
        for (const part of block.content) {
          if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
          let value = null;
          try { value = JSON.parse(part.text); } catch { value = null; }
          if (value && value.grilling_plan_result === true) {
            if (value.approved === true) { status = T.planApproved; statusClass = 'is-on'; }
            else if (value.cancelled === true) { status = T.planCancelled; statusClass = 'is-off'; }
            else { status = T.planRejected; statusClass = 'is-warn'; }
          }
        }
      }
      if (status === null) status = T.planWaiting;
      return h('div', { className: 'grilling-plan-card' },
        h('div', { className: 'grilling-plan-head' },
          h('span', { style: { display: 'inline-flex' } }, h(FlameIcon, { size: 15 })),
          h('span', { className: 'grilling-plan-title' }, title),
          h('span', { className: 'grilling-badge-soft ' + statusClass }, status),
        ),
        plan ? h('pre', { className: 'grilling-plan-body' }, plan) : null,
        files.length > 0 ? h('div', { className: 'grilling-plan-files' }, files.map((f, i) => h('span', { key: i, className: 'grilling-plan-file' }, f))) : null,
        h('div', { className: 'grilling-plan-hint', style: { fontSize: '12px', opacity: .68, marginTop: '8px' } }, T.gateClosedHint),
      );
    }

    // ---- Capture openSettings if the shell ever offers it --------------------
    function SettingsLauncherCapture(props) {
      if (props && typeof props.openSettings === 'function') openSettingsFallback = props.openSettings;
      return null;
    }

    return {
      inject: ['slots', 'shortcuts'],
      apply(ctx) {
        ensureExtraStyles();
        shortcutsService = ctx.shortcuts || null;
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            { name: 'conversation.input.dock', id: 'grilling-mode', order: -10, label: '先问后做 · Ask First' },
            FloatingBall,
          ),
        );
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: SETTINGS_SECTION_ID, order: 36, label: '先问后做 · Ask First' },
            GrillingSettingsPanel,
          ),
        );
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register({ name: 'settings.section.icon', id: SETTINGS_SECTION_ID }, GrillingNavIcon),
        );
        // Left sidebar entry: icon cell in the panel list, page in the main area.
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'grilling', order: 900, label: '先问后做' },
            GrillingNavIcon,
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'grilling' }, GrillingMainPanel),
        );
        // Plan confirmation card in chat.
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register({ name: 'tool.call.toolview', key: PLAN_TOOL_NAME }, PlanToolRow),
        );
        // Answered bubbles + review.
        ctx.inject(['uiConversation'], (scope) => {
          const uiConversation = scope.uiConversation;
          const register = uiConversation !== undefined && uiConversation.events !== undefined ? uiConversation.events.register : undefined;
          if (typeof register !== 'function') return;
          scope.effect(() => {
            const stop = register.call(uiConversation.events, grillAnswerDefinition);
            return () => { if (typeof stop === 'function') stop(); };
          }, 'dsh-grilling: answer bubble definition');
          scope.slots.inject('conversation.chat.node', () => scope.slots.register({ name: 'conversation.chat.node', key: GRILL_ANSWER_KIND }, AnsweredBubble));
        });
      },
    };
  },
});
