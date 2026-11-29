import { bg, border, brand, fontSize, radiusCard, rowComfort, space, text } from '../../theme/tokens.js';

export const projectStyles = `
.director-store-filters { padding: ${space[1]}px ${space[2]}px; }
.director-board {
  --director-card-inset: ${space[3]}px;
  --director-card-block-inset: var(--director-card-inset);
  --director-card-divider-gap: ${space[2]}px;
  --director-card-shadow: 0 1px 3px rgb(38 28 54 / 0.08);
}
[data-color-mode="dark"] .director-board { --director-card-shadow: none; }
.director-card.ant-card,
.director-shortcuts > a,
.director-metrics .ant-btn { box-shadow: var(--director-card-shadow); }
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
.director-metrics { --metric-padding: var(--director-card-inset); }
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
.director-work-details { container-type: inline-size; }
.director-filters { min-width: 0; font-weight: normal; }
.director-filters .ant-select { inline-size: 122px; }
.director-work-search { display: flex; align-items: center; width: 32px; max-width: 100%; transition: width 150ms ease-out; }
.director-work-search[data-open="true"] { width: clamp(144px, 22cqi, 224px); }
.director-work-search .ant-input-affix-wrapper { min-width: 0; }
.director-work-search .ant-btn { flex-shrink: 0; }
@container (max-width: 420px) {
  .director-work-details .ant-card-extra { flex-basis: 100%; }
  .director-filters .ant-select { flex: 1 1 90px; width: auto; }
}
@media (min-width: 992px) {
  .director-board > .ant-col { display: flex; flex-direction: column; }
  .director-board > .ant-col > .ant-flex,
  .director-board :is(.director-work-details, .director-staff),
  .director-board :is(.director-work-details, .director-staff) > .ant-card { flex: 1 1 auto; }
  .director-board :is(.director-work-details, .director-staff) { display: flex; flex-direction: column; }
}
@media (min-width: 992px) and (max-height: 800px) {
  .director-board { --director-card-block-inset: ${space[1]}px; --director-card-divider-gap: ${space[1]}px; }
  .director-project-focus { padding-block: ${space[1]}px; }
  .director-rank-list { max-block-size: 56px; }
  .director-rank.ant-btn[data-rank="1"] { padding-block-end: ${space[1]}px; }
}
@media (max-width: 991px) {
  .director-board.ant-row { display: grid; grid-template-columns: minmax(0, 1fr); margin-inline: 0 !important; }
  .director-board > .ant-col, .director-board > .ant-col > .ant-flex { display: contents; }
  .director-board .director-development { order: -1; }
  .director-board .director-staff { order: 1; }
}
@media (max-width: 767px) {
  .director-board { --director-card-inset: ${space[2]}px; }
  .director-shortcuts > a { gap: ${space[0]}px; }
  .director-shortcuts > a > span { inline-size: 20px; block-size: 20px; }
}
@media (any-pointer: coarse) {
  .director-store-filters > .ant-btn,
  .director-filters :is(.ant-select, .ant-btn, .ant-input-affix-wrapper),
  .director-development .ant-card-extra > .ant-btn,
  .director-development .ant-btn-link { min-block-size: ${rowComfort}px; }
  .director-work-search { width: ${rowComfort}px; }
  .director-work-search > .ant-btn { min-inline-size: ${rowComfort}px; }
  .director-work-search[data-open="true"] { width: min(100%, 224px); }
}
@media (prefers-reduced-motion: reduce) { .director-work-search { transition: none; } }
`;
