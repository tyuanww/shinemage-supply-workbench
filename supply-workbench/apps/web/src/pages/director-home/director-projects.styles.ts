import { bg, border, brand, fontSize, radiusCard, rowComfort, space, text } from '../../theme/tokens.js';

export const projectStyles = `
.director-store-filters { padding: ${space[1]}px ${space[2]}px; }
.director-shortcuts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 100px), 1fr)); gap: ${space[1]}px;
}
.director-shortcuts > a {
  display: flex; align-items: center; justify-content: center; gap: ${space[1]}px;
  min-block-size: ${rowComfort}px; min-inline-size: 0; padding: ${space[1]}px;
  border: 1px solid ${border}; border-radius: ${radiusCard}px; background: ${bg.surface};
  color: ${brand[800]}; line-height: 1.35;
}
.director-shortcuts > a:is(:hover, :focus-visible) { background: ${brand[100]}; }
.director-shortcuts > a > span { display: flex; flex: none; }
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
.director-caption.ant-typography { font-size: 12px; font-weight: 400; }
.director-project-focus {
  display: grid; gap: ${space[0]}px; border-radius: ${radiusCard}px;
  border-inline-start: 3px solid ${brand[600]}; padding: ${space[1]}px; background: ${bg.muted};
}
.director-arrival-rows { display: grid; grid-template-columns: max-content minmax(32px, 1fr) 3ch; max-height: 104px; overflow: auto; }
.director-arrival-row.ant-btn { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; gap: 8px; text-align: start; height: 26px; padding-inline: 4px; font-variant-numeric: tabular-nums; }
.director-arrival-row > :last-child { text-align: end; }
.director-work-details { container-type: inline-size; }
.director-work-details .ant-card-head-title { white-space: normal; overflow: visible; }
.director-work-header {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: ${space[1]}px; padding-block: ${space[1]}px;
}
.director-filters { flex: 1 1 auto; min-width: 0; font-weight: normal; }
.director-filters .ant-select { inline-size: 122px; }
.director-work-search { display: flex; align-items: center; width: 32px; max-width: 100%; transition: width 150ms ease-out; }
.director-work-search[data-open="true"] { width: clamp(144px, 22cqi, 224px); }
.director-work-search .ant-input-affix-wrapper { min-width: 0; }
.director-work-search .ant-btn { flex-shrink: 0; }
@container (max-width: 630px) {
  .director-work-header .director-filters { flex-basis: 100%; justify-content: start; }
}
@container (max-width: 420px) {
  .director-filters .ant-select { flex: 1 1 90px; width: auto; }
}
@media (min-width: 992px) {
  .director-board > .ant-col { display: flex; flex-direction: column; }
  .director-board > .ant-col > .ant-flex,
  .director-board :is(.director-work-details, .director-staff),
  .director-board :is(.director-work-details, .director-staff) > .ant-card { flex: 1 1 auto; }
  .director-board :is(.director-work-details, .director-staff) { display: flex; flex-direction: column; }
}
@media (max-width: 991px) {
  .director-board.ant-row { display: grid; grid-template-columns: minmax(0, 1fr); margin-inline: 0 !important; }
  .director-board > .ant-col, .director-board > .ant-col > .ant-flex { display: contents; }
  .director-board .director-development { order: -1; }
  .director-board .director-staff { order: 1; }
}
@media (any-pointer: coarse) {
  .director-store-filters > .ant-btn,
  .director-filters :is(.ant-select, .ant-btn, .ant-input-affix-wrapper),
  .director-development .ant-btn-link { min-block-size: ${rowComfort}px; }
  .director-work-search { width: ${rowComfort}px; }
  .director-work-search > .ant-btn { min-inline-size: ${rowComfort}px; }
  .director-work-search[data-open="true"] { width: min(100%, 224px); }
}
@media (prefers-reduced-motion: reduce) { .director-work-search { transition: none; } }
`;
