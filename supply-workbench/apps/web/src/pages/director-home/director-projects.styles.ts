import { bg, border, brand, controlBorder, focusRing, fontSize, onBrand, primaryHover, radius, radiusCard, rowComfort, space, text, topBar } from '../../theme/tokens.js';

export const projectStyles = `
.director-visually-hidden {
  position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
.director-store-choices:disabled input { cursor: default; }
.director-store-filters {
  display: flex; flex-wrap: wrap; align-items: center; gap: ${space[1]}px;
  padding: ${space[1]}px ${space[2]}px;
}
.director-store-choices {
  position: relative; display: flex; flex-wrap: wrap; gap: 2px; min-inline-size: 0; max-inline-size: 100%;
  margin: 0; padding: 2px; border: 1px solid ${controlBorder}; border-radius: ${radiusCard}px; background: ${bg.muted};
}
.director-store-choices legend {
  position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%);
}
.director-store-choices label { position: relative; display: flex; min-inline-size: 0; }
.director-store-choices input { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; margin: 0; opacity: 0; cursor: pointer; }
.director-store-choices span {
  display: flex; align-items: center; min-block-size: 26px; padding-inline: ${space[2]}px;
  border-radius: ${radius}px; color: ${text.secondary}; overflow-wrap: anywhere;
}
.director-store-choices input:hover + span { background: ${bg.surface}; color: ${text.primary}; }
.director-store-choices input:checked + span { background: ${brand[200]}; color: ${brand[800]}; font-weight: 600; }
.director-store-choices input:focus-visible + span { outline: 2px solid ${focusRing}; outline-offset: -2px; }
@media (forced-colors: active) {
  .director-store-choices input:checked + span { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .director-store-choices input:focus-visible + span { outline-color: ButtonText; }
}
.director-projects-link, .director-preview-action {
  display: inline-flex; align-items: center; gap: ${space[1]}px; min-block-size: 32px; padding-inline: ${space[2]}px;
  border-radius: ${radius}px; font-weight: 500;
}
.director-projects-link { border: 1px solid ${controlBorder}; background: ${bg.surface}; color: ${text.primary}; }
.director-projects-link:hover { background: ${bg.muted}; color: ${brand[600]}; }
.director-preview-title { margin: 0; font: inherit; overflow-wrap: anywhere; }
.director-preview { display: grid; gap: ${space[3]}px; }
.director-preview section { display: grid; gap: ${space[2]}px; min-inline-size: 0; }
.director-preview section + section { padding-block-start: ${space[3]}px; border-block-start: 1px solid ${border}; }
.director-preview .director-preview-risk { padding: ${space[2]}px; border-radius: ${radiusCard}px; background: ${bg.muted}; }
.director-preview h3 { margin: 0; font-size: ${fontSize.body}px; font-weight: 600; }
.director-preview dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${space[2]}px; margin: 0; }
.director-preview dt, .director-preview li span { color: ${text.secondary}; font-size: ${fontSize.meta}px; }
.director-preview dd { margin: ${space[0]}px 0 0; overflow-wrap: anywhere; }
.director-preview-risk dd { font-weight: 600; font-variant-numeric: tabular-nums; }
.director-preview ul { display: grid; gap: ${space[0]}px; margin: 0; padding: 0; list-style: none; }
.director-preview li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: ${space[1]}px; align-items: baseline; overflow-wrap: anywhere; }
.director-preview-footer { display: flex; justify-content: flex-end; }
.director-preview-action { background: ${brand[600]}; color: ${onBrand.solid}; }
.director-preview-action:hover { background: ${primaryHover}; color: ${onBrand.solid}; }
.director-board {
  --director-card-inset: ${space[3]}px;
  --director-card-block-inset: var(--director-card-inset);
  --director-card-divider-gap: ${space[2]}px;
}
.director-board, .director-board-columns {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: ${space[3]}px;
}
.director-tracking-column, .director-projects-column, .director-projects-skeleton {
  display: flex; flex-direction: column; gap: ${space[3]}px; min-inline-size: 0;
}
.director-card.ant-card,
.director-shortcuts > a { box-shadow: var(--sw-card-shadow); }
.director-card.ant-card { border-radius: ${radiusCard}px; background: ${bg.surface}; border-color: ${border}; }
.director-card.ant-card > .ant-card-head {
  min-block-size: 0; padding: var(--director-card-block-inset) var(--director-card-inset) 0; border-block-end: 0;
}
.director-card > .ant-card-head .ant-card-head-wrapper {
  inline-size: 100%; align-items: center; flex-wrap: wrap; gap: ${space[1]}px;
  padding-block-end: var(--director-card-divider-gap); border-block-end: 1px solid ${border};
}
.director-card > .ant-card-head .ant-card-head-title { min-inline-size: 0; white-space: normal; overflow: visible; }
.director-card > .ant-card-head .ant-card-extra { max-inline-size: 100%; }
.director-card.ant-card > .ant-card-body { padding: var(--director-card-block-inset) var(--director-card-inset); }
.director-card-title { display: flex; gap: ${space[1]}px; align-items: center; }
.director-card-icon {
  display: grid; place-items: center; flex: none; inline-size: 32px; block-size: 32px;
  border-radius: ${radiusCard}px; background: ${brand[100]}; color: ${brand[800]}; font-size: 16px;
}
.director-card-copy { display: grid; min-inline-size: 0; gap: 2px; overflow-wrap: anywhere; }
.director-work-details .director-heading { scroll-margin-block-start: ${topBar + space[2]}px; }
.director-risk-delivery, .director-risk-dates { display: grid; gap: ${space[0]}px; }
.director-risk-dates { margin: 0; font-variant-numeric: tabular-nums; }
.director-risk-dates dt { color: ${text.secondary}; font-size: ${fontSize.meta}px; }
.director-risk-dates dd { margin: 0; white-space: nowrap; }
.director-risk-link { display: inline-flex; align-items: center; min-block-size: 32px; }
.director-risk-delivery > .director-risk-link { justify-self: start; min-block-size: 28px; line-height: 1.35; }
.director-filters .director-risk-link { white-space: nowrap; }
.director-risk-table .ant-table-cell { overflow-wrap: anywhere; vertical-align: top; }
.director-risk-table .ant-tag { margin-inline-end: 0; white-space: normal; }
.director-metrics { --metric-padding: var(--director-card-inset); }
.director-metrics[data-pending="true"] :is(.metric-card-label, .metric-card-value, .metric-card-hint) {
  width: fit-content; min-inline-size: 3ch; border-radius: 4px; background: var(--ant-color-fill-secondary); color: transparent;
}
.director-metrics[data-pending="true"] .metric-card-icon > * { visibility: hidden; }
.director-work-skeleton .ant-card-body { min-block-size: min(28rem, 55dvh); }
.director-shortcuts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 100px), 1fr)); gap: ${space[1]}px;
}
.director-shortcuts > a {
  display: flex; align-items: center; justify-content: center; gap: ${space[1]}px;
  min-block-size: ${rowComfort}px; min-inline-size: 0; padding: ${space[1]}px;
  border: 1px solid ${border}; border-radius: ${radiusCard}px; background: ${bg.surface};
  color: ${text.primary}; line-height: 1.35;
}
.director-shortcuts > a:is(:hover, :focus-visible) { background: ${brand[100]}; }
.director-shortcuts > a > span {
  display: grid; place-items: center; flex: none; inline-size: 24px; block-size: 24px;
  border-radius: 6px; background: ${brand[100]}; color: ${brand[800]};
}
.director-heading.ant-typography { margin: 0; font-size: ${fontSize.section}px; line-height: 1.375; font-weight: 600; color: ${text.primary}; }
.director-podium { display: flex; justify-content: center; align-items: flex-end; gap: 8px; }
.director-rank.ant-btn { display: flex; height: auto; flex: 1 1 0; flex-direction: column; align-items: center; gap: 2px; min-width: 0; padding: 4px 2px; cursor: pointer; background: transparent; border: 0; border-radius: 8px; color: inherit; font: inherit; }
.director-rank:hover, .director-rank:focus-visible { background: var(--ant-color-fill-quaternary); }
.director-rank.ant-btn[data-rank="1"] { padding-bottom: 12px; --medal: #c3902a; }
.director-rank.ant-btn[data-rank="2"] { --medal: #8693a1; }
.director-rank.ant-btn[data-rank="3"] { --medal: #b27751; }
.director-medal { position: relative; border: 2px solid var(--medal); border-radius: 50%; padding: 2px; margin-bottom: 4px; }
.director-rank-number { position: absolute; inset-inline: 0; bottom: -7px; margin: auto; width: 18px; line-height: 18px; border-radius: 50%; background: var(--medal); color: #151515; font-size: 12px; font-weight: 600; }
.director-rank-list { max-height: clamp(64px, calc(100dvh - 675px), 144px); overflow: auto; }
.director-rank-row.ant-btn { display: grid; grid-template-columns: 22px 24px minmax(0, 1fr) auto; align-items: center; gap: 8px; text-align: start; }
.director-rank-row:nth-child(odd) { background: var(--ant-color-fill-quaternary); }
.director-rank-name { overflow: hidden; text-overflow: ellipsis; }
.director-project-link.ant-btn { height: auto; padding: 0; white-space: normal; text-align: start; }
.director-caption.ant-typography { font-size: ${fontSize.meta}px; font-weight: 400; }
.director-development { container: director-development / inline-size; }
@container director-development (max-width: 302px) {
  .director-card > .ant-card-head .ant-card-extra { flex-basis: 100%; margin-inline-start: 0; }
}
.director-project-focus {
  display: grid; gap: ${space[0]}px; border-radius: ${radiusCard}px;
  border: 1px solid ${border}; padding: ${space[2]}px; background: ${bg.muted};
}
.director-arrival-rows { display: grid; grid-template-columns: max-content minmax(32px, 1fr) 3ch; max-height: 104px; overflow: auto; }
.director-arrival-row.ant-btn { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; gap: 8px; text-align: start; height: 26px; padding-inline: 4px; font-variant-numeric: tabular-nums; }
.director-arrival-row > :last-child { text-align: end; }
.director-work-details { container: director-work / inline-size; }
@media (min-width: 768px) {
  @container director-work (min-width: 540px) {
    .director-risk-dates { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${space[1]}px; }
  }
}
.director-work-details .ant-card > .ant-card-head .ant-card-head-title { flex: 1 1 auto; }
.director-filters { min-width: 0; font-weight: normal; }
.director-filters .ant-select { inline-size: 122px; }
.director-work-search { display: flex; align-items: center; width: 32px; max-width: 100%; transition: width 150ms ease-out; }
.director-work-search[data-open="true"] { width: clamp(144px, 22cqi, 224px); }
.director-work-search .ant-input-affix-wrapper { min-width: 0; }
.director-work-search .ant-btn { flex-shrink: 0; }
@container director-work (max-width: 420px) {
  .director-work-details .ant-card-extra { flex-basis: 100%; }
  .director-filters .ant-select { flex: 1 1 90px; width: auto; }
  .director-risk-table .ant-table.ant-table-small .ant-table-cell { padding-inline: 6px; }
  .director-risk-dates dd { font-size: 13px; }
}
@media (min-width: 992px) {
  .director-board-columns { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); align-items: start; }
  .director-board-columns :is(.director-work-details, .director-development) .ant-card-head-wrapper {
    min-block-size: calc(${fontSize.section}px * 1.375 + ${fontSize.meta}px * 1.5715 + 2px + var(--director-card-divider-gap));
    align-items: start;
  }
  .director-board-columns :is(.director-work-details, .director-development) .director-card-title { align-items: start; }
  .director-board-columns :is(.director-work-details, .director-development) .ant-card-extra { align-self: start; }
}
@media (min-width: 992px) and (max-height: 800px) {
  .director-board { --director-card-block-inset: ${space[1]}px; --director-card-divider-gap: ${space[1]}px; }
  .director-project-focus { padding-block: ${space[1]}px; }
  .director-rank-list { max-block-size: 56px; }
  .director-rank.ant-btn[data-rank="1"] { padding-block-end: ${space[1]}px; }
}
@media (max-width: 767px) {
  .director-board { --director-card-inset: ${space[2]}px; }
  .director-shortcuts > a { gap: ${space[0]}px; }
  .director-shortcuts > a > span { inline-size: 20px; block-size: 20px; }
}
@media (any-pointer: coarse) {
  .director-store-choices span,
  .director-projects-link, .director-preview-action, .director-risk-link,
  .director-filters :is(.ant-select, .ant-btn, .ant-input-affix-wrapper),
  .director-development .ant-card-extra > .ant-btn,
  .director-development .ant-btn-link { min-block-size: ${rowComfort}px; }
  .director-risk-delivery > .director-risk-link { min-block-size: ${rowComfort}px; }
  .director-work-search { width: ${rowComfort}px; }
  .director-work-search > .ant-btn { min-inline-size: ${rowComfort}px; }
  .director-work-search[data-open="true"] { width: min(100%, 224px); }
}
@media (prefers-reduced-motion: reduce) { .director-work-search { transition: none; } }
`;
