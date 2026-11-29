import { bg, border, brand, fontSize, radiusCard, space, text } from '../../theme/tokens.js';

export const workspaceAssistantCss = `
.today-assistant {
  align-content: start;
  padding: var(--sw-card-inset, ${space[3]}px);
}

.today-assistant h2,
.today-assistant h3,
.today-assistant dl,
.today-assistant dd {
  margin: 0;
}

.today-assistant h2 {
  font-size: ${fontSize.section}px;
}

.today-assistant-heading {
  display: flex;
  align-items: center;
  gap: ${space[1]}px;
  padding-block-end: ${space[2]}px;
  border-block-end: 1px solid ${border};
}

.today-assistant-icon {
  display: grid;
  place-items: center;
  inline-size: 28px;
  block-size: 28px;
  border-radius: ${radiusCard}px;
  background: ${brand[100]};
  color: ${brand[800]};
}

.today-schedule-list { padding: var(--sw-card-inset, ${space[3]}px); }

.today-schedule-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: ${space[1]}px;
  padding-block-end: ${space[2]}px;
  border-block-end: 1px solid ${border};
}

.today-schedule-overview {
  container: today-action / inline-size;
  display: grid;
  gap: 16px;
}

.today-schedule-heading h2 {
  margin: 0;
  font-size: ${fontSize.section}px;
}

.today-assistant h3 {
  color: ${text.secondary};
  font-size: ${fontSize.meta}px;
  font-weight: 600;
}

.today-assistant-hint {
  margin: ${space[2]}px 0 0;
  padding: ${space[2]}px;
  background: ${bg.muted};
  border-radius: ${radiusCard}px;
}

.today-assistant-prompts,
.today-assistant-waiting {
  margin-block-start: ${space[2]}px;
}

.today-assistant-prompts {
  display: grid;
  gap: var(--ant-padding-xs);
}

.today-action-shortcuts.today-assistant .ant-btn {
  justify-content: space-between;
}

.today-assistant-prompts > button {
  min-block-size: var(--ant-control-height);
}

@container today-action (max-width: 28rem) {
  .today-assistant-prompts > button {
    min-block-size: 44px;
  }
}

.today-assistant-waiting dl > div {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--ant-padding-xs);
  padding-block: var(--ant-padding-xs);
}

.today-assistant-waiting dl > div + div {
  border-block-start: 1px solid ${border};
}

.today-assistant-waiting { padding-block-start: ${space[2]}px; border-block-start: 1px solid ${border}; }

.today-assistant-waiting dd {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
`;
