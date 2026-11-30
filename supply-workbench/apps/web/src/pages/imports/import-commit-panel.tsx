import { Alert, Button, Flex, Typography } from 'antd';
import { useId } from 'react';
import { Link, useLocation } from 'react-router';
import type { ImportBatchSummary } from '@sw/contracts';
import { continuationOf, type ImportContinuation, type ImportContinuationInput, type NextStep } from '../../features/imports/index.js';
import { space } from '../../theme/tokens.js';
import { factoryPartialPublicationText, type CommitFailure } from './import-commit-result.js';

export type CommitRequest =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | CommitFailure;

type CommitSummary = ImportContinuationInput & Pick<ImportBatchSummary, 'coverage' | 'source'>;

export function ImportCommitPanel(props: {
  readonly summary: CommitSummary;
  readonly request: CommitRequest;
  readonly disabled?: boolean;
  readonly onCommit?: () => void;
}) {
  const continuation = continuationOf(props.summary);
  const { canReviewAliases, pendingAliases } = props.summary;
  const blockedReason = confirmationBlock(props.summary, props.request);
  return (
    <>
      <CommitAlert continuation={continuation} request={props.request} />
      {continuation.kind === 'confirm' && props.onCommit !== undefined ? (
        <ConfirmGate continuation={continuation} request={props.request} disabled={props.disabled === true}
          blockedReason={blockedReason}
          label={confirmationLabel(props.summary)} onCommit={props.onCommit} />
      ) : null}
      {continuation.kind === 'committed' && props.summary.template !== 'po-master-v1' && !canReviewAliases && pendingAliases > 0
        ? <p>{pendingAliases} 个新主体待审核</p> : null}
      {continuation.kind === 'committed' ? <StepList steps={continuation.steps} /> : null}
    </>
  );
}

function confirmationLabel(summary: CommitSummary): string {
  if (summary.source?.revisionApproval !== undefined) {
    return summary.source.isArchivePreview === true ? '确认修订历史厂报' : '确认修订本期厂报';
  }
  if (summary.source?.isArchivePreview === true) return '确认归档历史厂报';
  return summary.hasBomRemovals === true ? '确认替换完整 BOM' : '确认导入';
}

function confirmationBlock(summary: CommitSummary, request: CommitRequest): string | undefined {
  if (request.kind === 'expired') return request.message;
  if (summary.template === 'factory-progress-v1' && summary.coverage === 'partial') return factoryPartialPublicationText;
  return undefined;
}

function CommitAlert(props: { readonly continuation: ImportContinuation; readonly request: CommitRequest }) {
  const message = alertText(props);
  if (message === undefined) return null;
  return <Alert type="error" title={message} />;
}

function alertText(props: { readonly continuation: ImportContinuation; readonly request: CommitRequest }): string | undefined {
  if (props.request.kind === 'failed') return props.request.message;
  if (props.continuation.kind === 'blocked') return props.continuation.message;
  return undefined;
}

function ConfirmGate(props: {
  readonly continuation: Extract<ImportContinuation, { readonly kind: 'confirm' }>;
  readonly request: CommitRequest;
  readonly disabled: boolean;
  readonly blockedReason: string | undefined;
  readonly label: string;
  readonly onCommit: () => void;
}) {
  const isPending = props.request.kind === 'pending';
  const reasonId = useId();
  const reason = props.blockedReason ?? (props.continuation.enabled ? '可以确认导入' : `还剩 ${props.continuation.remaining} 个冲突`);
  const tone = props.request.kind === 'expired' ? { type: 'danger' as const } : {};
  return (
    <Flex justify="space-between" align="center" wrap gap={space[2]}>
      <Typography.Text id={reasonId} aria-live="polite" {...tone}>{reason}</Typography.Text>
      <Button
        type="primary"
        className="import-touch-action"
        loading={isPending}
        disabled={isPending || props.disabled || !props.continuation.enabled || props.blockedReason !== undefined}
        aria-describedby={props.blockedReason === undefined ? undefined : reasonId}
        onClick={props.onCommit}
      >
        {props.label}
      </Button>
    </Flex>
  );
}

function StepList({ steps }: { readonly steps: readonly NextStep[] }) {
  const { search, state } = useLocation();
  if (steps.length === 0) return null;
  return (
    <ul style={{ margin: 0, paddingInlineStart: space[3] }}>
      {steps.map((step) => (
        <li key={step.label}><Link to={step.to} state={step.to.startsWith('/master?') ? { reviewReceipt: { search, state } } : undefined}>{step.label}</Link></li>
      ))}
    </ul>
  );
}

export function commitSummary(summary: ImportBatchSummary, canReviewAliases: boolean): CommitSummary {
  return {
    importBatchId: summary.id,
    hasBomRemovals: summary.bomPreview?.groups.some(({ parts }) => parts.some(({ kind }) => kind === 'removed')) === true,
    template: summary.template,
    status: summary.status,
    ...(summary.coverage === undefined ? {} : { coverage: summary.coverage }),
    pendingAliases: summary.stats.pendingAliases,
    canReviewAliases,
    unresolvedConflicts: summary.unresolvedConflicts,
    error: summary.error,
    ...(summary.source === undefined ? {} : { source: summary.source }),
  };
}
