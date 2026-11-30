import type { CSSProperties } from 'react';
import { bg, border, brand, fontSize, radiusCard, space, statusColor, text, topBar } from '../../theme/tokens.js';
import type { RowFace } from './model/types.js';
import { workspaceAssistantCss } from './workspace-assistant-style.js';
import { todayRowCss } from './today-row-style.js';

const [tiny, small, medium, regular] = space;

export function screenStyle(): CSSProperties {
  return { display: 'flex', flexDirection: 'column', gap: `var(--today-workspace-gap, ${regular}px)`, background: bg.page };
}

export function todayMotionCss(): string {
  return `
    .today-action-list { list-style: none; margin: 0; padding: 0; }
    .today-priority-list { display: flex; flex-direction: column; gap: ${small}px; }
    .today-kanban { display: grid; grid-template-columns: minmax(0, 1fr); gap: ${regular}px; align-items: start; }
    .today-kanban-lane { min-inline-size: 0; display: flex; flex-direction: column; gap: ${small}px; }
    .today-kanban-lane[data-active="false"] { display: none; }
    .today-internal-title.ant-typography { margin-block: ${regular}px ${small}px; font-size: ${fontSize.section}px; }
    .today-lane-links { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: ${tiny}px; margin-block-end: ${small}px; }
    .today-lane-links > .ant-btn { min-block-size: 44px; block-size: auto; padding-inline: ${tiny}px; gap: ${tiny}px; font-size: ${fontSize.meta}px; }
    .today-lane-name { overflow: hidden; text-overflow: ellipsis; }
    .today-lane-count { flex: none; font-variant-numeric: tabular-nums; }
    .today-lane-links > .ant-btn[aria-pressed="true"] { background: ${brand[100]}; color: ${brand[800]}; border-color: ${brand[600]}; }
    .today-kanban-lane .today-lane-heading { display: none; }
    .today-grouped-row { border-bottom: 1px solid ${statusColor.neutral.border}; padding-block: ${small}px; }
    ${todayRowCss()}
    ${todayWorkspaceCss}
    ${workspaceAssistantCss}
    ${todayRowInteractionCss}
    .today-jump-target { scroll-margin-block-start: ${topBar + regular}px; }
    .today-touch .ant-select { max-inline-size: 100%; }
    #today-chase { container: today-action / inline-size; }
    ${desktopKanbanCss}
    @media (max-width: 520px), (any-pointer: coarse) {
      .today-workspace-menu .ant-dropdown-menu-item { min-block-size: 44px; }
    }
    @media (any-pointer: coarse) {
      .today-touch .ant-btn, .today-touch .ant-select, .today-touch .ant-tag-checkable, .today-touch .ant-segmented-item-label, .today-touch > a {
        min-block-size: 44px;
        min-inline-size: 44px;
      }
      .today-touch .ant-tag-checkable, .today-touch .ant-segmented-item-label, .today-touch > a { display: inline-flex; align-items: center; justify-content: center; }
    }
  `;
}

const desktopKanbanCss = `
    @container today-action (min-width: 60rem) {
      .today-kanban[data-lanes="2"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .today-kanban[data-lanes="3"] { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .today-kanban-lane[data-active="false"] { display: flex; }
      .today-kanban-lane[data-empty="true"] { display: none; }
      .today-lane-links { display: none; }
      .today-kanban-lane .today-lane-heading { display: flex; }
    }
`;

const todayRowInteractionCss = `
    .today-row { overflow-wrap: anywhere; }
    .today-row[data-fading="true"] { opacity: 0; }
    :is(.today-work-card, .today-task-row, .today-metric-card, .today-arrival-row)[data-current="true"],
    .today-list-panel .today-work-card[data-current="true"] { background-color: color-mix(in srgb, ${brand[100]} 40%, ${bg.surface}); }
    .today-action-list > [id^="today-row-"]:focus-visible {
      outline: 2px solid ${brand[600]}; outline-offset: -2px; border-radius: ${radiusCard}px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .today-row { transition: opacity 180ms ease-out, background-color 150ms ease-out; }
    }
    @media (forced-colors: active) {
      :is(.today-work-card, .today-task-row, .today-metric-card, .today-arrival-row)[data-current="true"] { outline: 1px solid Highlight; outline-offset: -1px; }
    }
  `;

const todayWorkspaceCss = `
    .today-batch-progress { margin-block: ${medium}px; padding: var(--sw-card-inset, ${medium}px); }
    .today-batch-progress > h3.ant-typography {
      font-size: ${fontSize.section}px; margin: 0; margin-block-end: ${small}px; padding-block-end: ${small}px; border-block-end: 1px solid ${border};
    }
    .today-workspace-screen {
      container: today-workspace / inline-size;
      inline-size: 100%;
    }
    .today-workspace-intro { display: grid; gap: ${small}px; }
    .today-section-switch { --section-tabs-gap: var(--today-workspace-gap, ${regular}px); }
    .today-section-switch .section-tabs-panel[aria-hidden="false"] { display: flex; flex-direction: column; gap: var(--section-tabs-gap); }
    .today-action-summary { --metric-padding: ${medium}px ${regular}px; --metric-height: 92px; }
    .today-metric-grid {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: ${small}px;
    }
    .today-metric-grid .today-metric-card {
      display: flex; align-items: center; justify-content: start;
      inline-size: 100%; min-inline-size: 0; min-block-size: var(--metric-height);
      block-size: auto; padding: var(--metric-padding); text-align: start; white-space: normal;
    }
    .today-metric-layout { display: flex; align-items: center; gap: ${small}px; inline-size: 100%; min-inline-size: 0; }
    .today-metric-grid .today-metric-card.ant-btn:not(:disabled) {
      border-color: ${border}; background: ${bg.surface}; color: ${text.primary};
    }
    .today-metric-grid .today-metric-card.ant-btn:not(:disabled):is(:hover, :active) { background: ${bg.muted}; }
    .today-metric-grid .today-metric-card.ant-btn[data-current="true"]:not(:disabled) {
      background: color-mix(in srgb, ${brand[100]} 55%, ${bg.surface}); border-color: ${brand[600]};
    }
    .today-metric-card.ant-btn:focus-visible { outline: 2px solid ${brand[600]}; outline-offset: 2px; }
    .today-metric-icon {
      display: grid; place-items: center; flex: none; inline-size: 36px; block-size: 36px;
      border-radius: var(--sw-card-radius, ${radiusCard}px); background: ${brand[100]}; color: ${brand[800]}; font-size: ${fontSize.section}px;
    }
    .today-metric-content {
      display: grid; flex: 1 1 auto; align-content: center; gap: 2px; min-inline-size: 0;
    }
    .today-metric-label { color: ${text.secondary}; font-size: ${fontSize.meta}px; line-height: 1.4; }
    .today-metric-card[data-current="true"] .today-metric-label { color: ${brand[800]}; font-weight: 600; }
    .today-metric-affordance { flex: none; color: ${text.secondary}; font-size: ${fontSize.meta}px; }
    .today-metric-value { font-size: ${fontSize.metric}px; line-height: 1.12; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .today-metric-value > span { font-size: ${fontSize.meta}px; font-weight: 400; margin-inline-start: ${tiny}px; }
    .today-split > .ant-splitter-panel { display: flex; overflow: visible; }
    .today-split-content { display: grid; min-inline-size: 0; inline-size: 100%; }
    .today-split-content > * { min-inline-size: 0; }
    .today-split-handle:focus-visible { outline: 2px solid ${brand[600]}; outline-offset: -2px; }
    @media (prefers-reduced-motion: no-preference) {
      .today-split:has(> .ant-splitter-bar > .today-split-handle:focus-visible):not(:has(> .ant-splitter-bar > .today-split-handle-dragging))
        > .ant-splitter-panel { transition: flex-basis 120ms ease-out; }
    }
    @container today-workspace (min-width: 56rem) {
      .today-actions-layout > .today-split > .ant-splitter-panel:has(~ .ant-splitter-panel) { padding-inline-end: ${small}px; }
      .today-actions-layout > .today-split > .ant-splitter-panel ~ .ant-splitter-panel { padding-inline-start: ${small}px; }
    }
    @container today-workspace (max-width: 55.999rem) {
      .today-actions-layout > .today-split { flex-direction: column; gap: ${regular}px; }
      .today-actions-layout > .today-split > .ant-splitter-panel { flex: none !important; }
      .today-actions-layout > .today-split > .ant-splitter-bar { display: none; }
    }
    .today-action-main { align-self: stretch; min-inline-size: 0; }
    .today-action-view-inset { padding: ${small}px; }
    .today-action-assistant-slot { display: grid; }
    .today-action-shortcuts { display: grid; }
    .today-action-shortcuts .ant-btn { text-align: start; justify-content: flex-start; block-size: auto; white-space: normal; }
    .today-batch-card { position: relative; }
    .today-group { margin-block-end: ${medium}px; }
    .today-group-heading {
      display: flex; align-items: center; flex-wrap: wrap; gap: ${small}px;
      border-block-end: 1px solid ${border}; padding: ${small}px var(--sw-card-inset, ${regular}px);
    }
    .today-group-heading h2 { margin: 0; font-size: ${fontSize.section}px; overflow-wrap: anywhere; }
    .today-group-heading .ant-tag { margin-inline-end: 0; }
    .today-group > .today-action-list { padding-inline: var(--sw-card-inset, ${regular}px); }
    .today-group > .today-action-list > li:last-child .today-grouped-row { border-block-end: 0; }
    .today-arrivals-panel, .today-loading-panel { padding: var(--sw-card-inset, ${regular}px); }
    .today-row-beam-host { display: none; }
    @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
      .today-action-list > li:focus-within .today-row-beam-host { display: block; position: absolute; inset: 2px; border-radius: inherit; pointer-events: none; }
    }
    .today-list-panel .today-priority-list { gap: 0; }
    .today-list-panel .today-work-card { border-radius: 0; background: transparent; box-shadow: none; }
    .today-list-panel .today-group { margin: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; }
    .today-action-main > .today-touch:not(.today-toolbar),
    .today-list-panel .today-action-results-body > :is(nav, [role="status"]) { padding: ${small}px ${regular}px; }
    .today-action-scope { padding: ${small}px ${regular}px; }
    .today-action-scope .ant-segmented { max-inline-size: 100%; }
    .today-action-results-body > [role="status"] { display: block; }
    .today-list-panel .today-action-list > li:last-child .today-work-card { border-end-start-radius: ${radiusCard}px; border-end-end-radius: ${radiusCard}px; }
    .today-list-panel .ant-empty { padding: ${regular}px; }
    .today-list-panel .today-priority-list > li + li, .today-kanban .today-priority-list > li + li { border-block-start: 1px solid ${border}; }
    .today-list-panel .today-priority-list .today-work-card, .today-kanban .today-priority-list .today-work-card { border: 0; box-shadow: none; }
    .today-row-title > .ant-btn { color: inherit; padding: 0; block-size: auto; text-align: start; white-space: normal; font: inherit; }
    .today-row-title > .ant-btn:is(:hover, :focus-visible) { text-decoration: underline; }
    .today-workspace-heading { display: flex; align-items: center; flex-wrap: wrap; gap: ${small}px; }
    .today-workspace-heading > .ant-typography { margin: 0; font-size: ${fontSize.section}px; }
    .today-workspace-heading h2 .ant-btn { font: inherit; padding-inline: 0 ${small}px; gap: ${small}px; }
    .today-workspace-heading .anticon { font-size: ${fontSize.meta}px; color: ${text.secondary}; }
    .today-review-scope { display: flex; gap: ${small}px; align-items: center; flex-wrap: wrap; }
    .today-toolbar { justify-content: space-between; min-block-size: 56px; padding: ${small}px ${regular}px; border-block-end: 1px solid ${border}; }
    .today-toolbar-main { min-inline-size: 0; }
    .today-toolbar-compact, .today-scope-short { display: none; }
    .today-toolbar .today-workspace-views { box-shadow: inset 0 0 0 1px ${border}; }
    @container today-card (min-width: 50rem) {
      .today-workspace-results .today-work-card .today-plan-summary {
        display: grid;
        grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) minmax(0, 1fr);
        align-items: center;
        gap: ${regular}px;
      }
    }
    @container today-workspace (max-width: 37.5rem) {
      .today-metric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .today-action-summary { --metric-padding: ${small}px ${medium}px; --metric-height: 74px; }
      .today-metric-icon { inline-size: 28px; block-size: 28px; font-size: ${fontSize.body}px; }
      .today-metric-value { font-size: 24px; }
      .today-toolbar { padding-inline: ${small}px; }
      .today-workspace-heading .ant-btn { min-block-size: 44px; }
    }
    @media (max-width: 22rem) {
      .today-workspace-screen { --today-workspace-gap: ${medium}px; }
    }
    @media (max-width: 36rem) {
      .today-section-switch .section-tabs-extra { flex-basis: 100%; text-align: end; padding-block-end: ${tiny}px; }
    }
    @container today-action (max-width: 26rem) {
      .today-action-main > .today-touch:not(.today-toolbar), .today-action-view-inset { padding-block: 0; }
      .today-action-controls > .today-touch:not(.today-toolbar) .ant-btn { min-block-size: 44px; }
      .today-toolbar { column-gap: ${tiny}px; }
      .today-toolbar-context, .today-toolbar-main { gap: ${tiny}px; }
      .today-toolbar-compact { display: inline-flex; padding-inline: ${tiny}px; min-block-size: 44px; min-inline-size: 44px; }
      .today-scope-short { display: inline; }
      .today-toolbar .today-toolbar-buttons, .today-toolbar .today-priority-switch, .today-scope-full { display: none; }
      .today-workspace-heading h2 .ant-btn { gap: ${tiny}px; padding-inline: 0; }

      .today-workspace-views .ant-segmented-item-icon { display: none; }
      .today-toolbar .today-workspace-views .ant-segmented-item, .today-toolbar .today-workspace-views .ant-segmented-item-label { min-inline-size: 44px; }
      .today-toolbar .today-workspace-views .ant-segmented-item-label { display: grid; place-items: center; min-block-size: 44px; padding-inline: 2px; }
    }

    @container today-workspace (max-width: 22rem) {
      .today-procurement-summary { --metric-padding: ${small}px; --metric-height: 62px; }
      .today-procurement-summary .today-metric-layout {
        display: grid; grid-template-columns: auto minmax(0, 1fr); gap: ${tiny}px;
      }
      .today-procurement-summary .today-metric-content { display: contents; }
      .today-procurement-summary .today-metric-icon { inline-size: 22px; block-size: 22px; font-size: ${fontSize.meta}px; }
      .today-procurement-summary .today-metric-affordance { display: none; }
      .today-procurement-summary .today-metric-value { grid-column: 1 / -1; font-size: ${fontSize.page}px; }
    }
  `;

export function reasonStyle(): CSSProperties {
  return { color: text.secondary, fontSize: fontSize.table };
}

export function overdueStyle(tone: RowFace['overdueTone']): CSSProperties {
  if (tone === 'danger') {
    return {
      color: statusColor.danger.text,
      background: statusColor.danger.bg,
      fontSize: fontSize.meta,
      fontWeight: 600,
      padding: `0 ${tiny}px`,
    };
  }
  return { color: text.secondary, fontSize: fontSize.body };
}

export function metaStyle(): CSSProperties {
  return { color: text.secondary, fontSize: fontSize.body, marginTop: tiny };
}

export function helpStyle(): CSSProperties {
  return { color: text.secondary, fontSize: fontSize.body };
}
