import { Flex } from 'antd';
import { Link, useLocation } from 'react-router';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { space } from '../../theme/tokens.js';

export function BatchReviewLinks({ batchId }: { readonly batchId: string }) {
  const { pathname, search, state } = useLocation();
  const all = writeUrlState(search, { importBatchId: null, aliasPage: null });
  const receipt = reviewReceiptOf(state);
  return (
    <Flex wrap gap={space[2]} style={{ marginBlockEnd: space[3] }}>
      <Link to={{ pathname, search: all }}>查看全部待处理</Link>
      {batchId === '' ? null : <Link to={{ pathname: `/imports/${encodeURIComponent(batchId)}`, search: receipt?.search ?? '' }}
        state={receipt?.state}>返回导入批次</Link>}
    </Flex>
  );
}

function reviewReceiptOf(state: unknown): { readonly search: string; readonly state: unknown } | undefined {
  if (typeof state !== 'object' || state === null || !('reviewReceipt' in state)) return undefined;
  const source = state.reviewReceipt;
  if (typeof source !== 'object' || source === null || !('search' in source) || typeof source.search !== 'string') return undefined;
  return { search: source.search, state: 'state' in source ? source.state : undefined };
}
