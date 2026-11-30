import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import type { ImportContinuationInput } from '../../apps/web/src/features/imports/index.js';
import { ImportCommitPanel, type CommitRequest } from '../../apps/web/src/pages/imports/import-commit-panel.js';
import { commitFailure } from '../../apps/web/src/pages/imports/import-commit-result.js';
import { ApiError } from '../../apps/web/src/shared/api/client.js';
import { FactorySelect } from '../../apps/web/src/pages/imports/ImportCenter.js';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const CONFLICT = '还有未处理的冲突行。先处理冲突行，再确认导入。';

const parsed: ImportContinuationInput = {
  importBatchId: 'batch-42',
  template: 'po-master-v1',
  status: 'parsed',
  pendingAliases: 26,
  canReviewAliases: false,
  unresolvedConflicts: 0,
  error: null,
};

it('同候选键被占用时，提交失败提示重新比对', () => {
  const message = commitFailure(new ApiError('STATE_CONFLICT', { state: 'candidate_key' }))?.message;
  expect(message).toBe('候选键已被另一批提交占用。请重新比对后再提交。');
  expect(commitFailure(new ApiError('STATE_CONFLICT', { state: 'revision' }))?.message).not.toContain('重新比对');
  const html = markup(ImportCommitPanel, { summary: parsed, request: { kind: 'failed', message: message ?? '' }, onCommit: () => undefined });
  expect(html).toContain('请重新比对后再提交');
});

it('成品预览过期时提示重新上传并核对', () => {
  expect(commitFailure(new ApiError('STATE_CONFLICT', { state: 'po_master_preview' }))?.message)
    .toBe('成品来源已被另一批更新。请重新上传文件并核对后再提交。');
});

it('文件原件校验失败时提示补传同一份文件，并允许重试确认', () => {
  const failure = commitFailure(new ApiError('VALIDATION_FAILED', { reason: 'import_workbook_unverified' }));
  expect(failure).toMatchObject({ kind: 'failed', message: expect.stringContaining('重新上传同一份原文件') });
  if (failure === undefined) throw new Error('缺少原件补传提示');
  const html = markup(ImportCommitPanel, { summary: parsed, request: failure, onCommit: () => undefined });
  expect(html).toContain(failure.message);
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('disabled=""');
});

it('旧预览缺少原件校验记录时要求重新预览', () => {
  const failure = commitFailure(new ApiError('VALIDATION_FAILED', { reason: 'import_workbook_preview_unverified' }));
  expect(failure).toEqual({ kind: 'expired', message: '这份旧预览缺少原件校验记录。请重新上传并核对预览。' });
  if (failure === undefined) throw new Error('缺少旧预览提示');
  const html = markup(ImportCommitPanel, { summary: parsed, request: failure, onCommit: () => undefined });
  expect(html).toContain('请重新上传并核对预览');
  expect(html).toContain('disabled=""');
});

it('厂报预览失效后说明原因并停用确认', () => {
  const failure = commitFailure(new ApiError('STATE_CONFLICT', { state: 'factory_snapshot_preview_changed' }));
  expect(failure).toEqual({ kind: 'expired', message: '这家工厂的生效周报已更新。请重新上传文件并核对差异。' });
  if (failure === undefined) throw new Error('缺少过期预览提示');
  const html = markup(ImportCommitPanel, {
    summary: { ...parsed, template: 'factory-progress-v1' },
    request: failure,
    onCommit: () => undefined,
  });
  expect(html).toContain(failure.message);
  expect(html).toContain('aria-live="polite"');
  expect(html).toContain('aria-describedby=');
  expect(html).toContain('disabled=""');
  expect(html).not.toContain('可以确认导入');
  expect(commitFailure(new ApiError('STATE_CONFLICT', { state: 'factory_snapshot_preview_required' }))?.message)
    .toBe('这份旧预览缺少核对依据。请重新上传工厂周报。');
});

it('待提交的部分范围工厂周报显示原因并禁用确认，采购与已提交历史沿用原路径', () => {
  const props = { request: idle(), onCommit: () => undefined };
  const partialFactory = { ...parsed, template: 'factory-progress-v1', coverage: 'partial' } as const;
  const html = markup(ImportCommitPanel, { ...props, summary: partialFactory });
  const explanation = '这份工厂周报只涵盖部分范围，无法提交。请上传完整周报。';
  expect(html).toContain(explanation);
  expect(html).toContain('确认导入');
  expect(html).toContain('disabled=""');
  expect(html).not.toContain('可以确认导入');
  expect(commitFailure(new ApiError('STATE_CONFLICT', { state: 'factory_partial_publication_unsupported' }))?.message)
    .toBe(explanation);

  const purchase = markup(ImportCommitPanel, { ...props, summary: { ...parsed, coverage: 'partial' } });
  expect(purchase).toContain('可以确认导入');
  expect(purchase).not.toContain('disabled=""');
  const committed = markup(ImportCommitPanel, {
    ...props, summary: { ...partialFactory, status: 'committed', canReviewAliases: true },
  });
  expect(committed).toContain('查看本批工厂待处理');
  expect(committed).not.toContain(explanation);
});

it('已提交的汇总直接画出下一步，请求仍是空闲', () => {
  const html = markup(ImportCommitPanel, {
    summary: { ...parsed, status: 'committed' },
    request: idle(),
    onCommit: () => undefined,
  });
  expect(html).not.toContain('26 个新主体待审核');
  expect(html).not.toContain('href="/master');
  expect(html).not.toContain('href="/lines');
  expect(html).not.toContain('按总表首批生成待确认批次');
  expect(html).not.toContain('可以确认导入');
  expect(html).not.toContain('确认导入');
});

it('审核人可打开本批待审别名', () => {
  const html = markup(ImportCommitPanel, {
    summary: { ...parsed, status: 'committed', canReviewAliases: true },
    request: idle(),
    onCommit: () => undefined,
  });
  expect(html).toMatch(/href="\/master\?importBatchId=batch-42"[^>]*>查看本批可追溯的待审别名/u);
  expect(html).not.toContain('href="/lines');
});

it('确认返回已提交后，门槛句换成下一步', () => {
  const before = markup(ImportCommitPanel, { summary: parsed, request: idle(), onCommit: () => undefined });
  expect(before).toContain('可以确认导入');
  expect(before).toContain('确认导入');
  expect(before).not.toContain('ant-btn-loading');
  expect(before).not.toContain('href="/lines');
  const after = markup(ImportCommitPanel, {
    summary: { ...parsed, status: 'committed' },
    request: idle(),
    onCommit: () => undefined,
  });
  expect(after).not.toContain('href="/lines');
  expect(after).not.toContain('可以确认导入');
});

it('确认进行中按钮在转，接口错误只留下说明', () => {
  const pending = markup(ImportCommitPanel, { summary: parsed, request: { kind: 'pending' }, onCommit: () => undefined });
  expect(pending).toContain('ant-btn-loading');
  expect(pending).toContain('disabled=""');
  expect(pending).toContain('确认导入');
  expect(pending).not.toContain('href="/lines');
  const blocked = markup(ImportCommitPanel, {
    summary: { ...parsed, status: 'failed', error: null },
    request: idle(),
    onCommit: () => undefined,
  });
  expect(blocked).toContain('解析失败');
  expect(blocked).not.toContain('href="/lines');
  expect(blocked).not.toContain('确认导入');
  const failed = markup(ImportCommitPanel, {
    summary: parsed,
    request: { kind: 'failed', message: CONFLICT },
    onCommit: () => undefined,
  });
  expect(failed).toContain(CONFLICT);
  expect(failed).not.toContain('href="/lines');
  expect(failed).toContain('可以确认导入');
});

it('代工厂这一页没列全时给出提示，读失败时不给已选工厂', () => {
  const partial = markup(FactorySelect, {
    factoryPartyId: 'factory-1',
    factories: { kind: 'ready', items: [{ id: 'factory-1', displayName: '宜侬' }], total: 2 },
    onFactory: () => undefined,
  });
  expect(partial).toContain('宜侬');
  expect(partial).toContain('还有代工厂没显示在这页');
  const failed = markup(FactorySelect, {
    factoryPartyId: '',
    factories: { kind: 'failed' },
    onFactory: () => undefined,
  });
  expect(failed).toContain('代工厂没有读出来。');
  expect(failed).toContain('选择代工厂');
  expect(failed).not.toContain('宜侬');
});

function idle(): CommitRequest {
  return { kind: 'idle' };
}

function markup(type: unknown, props: unknown): string {
  const react = requireWeb('react');
  const server = requireWeb('react-dom/server');
  const router = requireWeb('react-router');
  if (!isCreator(react) || !isRenderer(server) || !isRouter(router)) throw new Error('web 渲染模块不齐');
  const page = react.createElement(router.MemoryRouter, { children: react.createElement(type, props) });
  const html = server.renderToStaticMarkup(page);
  if (typeof html !== 'string') throw new Error('没有渲染成字符串');
  return html;
}

function isCreator(value: unknown): value is { createElement: (type: unknown, props: unknown) => unknown } {
  return isRecord(value) && typeof value.createElement === 'function';
}

function isRenderer(value: unknown): value is { renderToStaticMarkup: (node: unknown) => unknown } {
  return isRecord(value) && typeof value.renderToStaticMarkup === 'function';
}

function isRouter(value: unknown): value is { MemoryRouter: unknown } {
  return isRecord(value) && 'MemoryRouter' in value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
