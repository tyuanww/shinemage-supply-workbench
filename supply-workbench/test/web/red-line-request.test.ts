// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { useDeskLoad } from '../../apps/web/src/pages/lines/list/use-desk-load.js';
import { act, button, calls, click, element, fulfill, installFetch, mount, resetDom, settle, textOf, useHostState, waitFor } from './party-preview-dom.js';
import { sampleRow } from './party-preview-fixture.js';

afterEach(resetDom);

it('连续改筛选时保留最后成功的订单供加载占位，迟到的订单列表不会覆盖新筛选', async () => {
  installFetch();
  const view = mount(element(DeskRequest));
  try {
    expect(calls).toHaveLength(1);
    fulfill({ urlPart: 'q=first', status: 200, body: pageWith('先前订单') });
    await waitFor(() => textOf('#current') === '先前订单');

    click(button('切换筛选'));
    expect(textOf('#current')).toBe('pending');
    expect(textOf('#previous')).toBe('先前订单');
    expect(calls).toHaveLength(1);
    const earlier = calls.find((call) => call.url.includes('q=second'));
    if (earlier === undefined) throw new Error('没有第二次筛选请求');

    click(button('切换筛选'));
    expect(earlier.signal?.aborted).toBe(true);
    expect(textOf('#current')).toBe('pending');
    expect(textOf('#previous')).toBe('先前订单');
    expect(calls).toHaveLength(2);
    fulfill({ urlPart: 'q=third', status: 200, body: pageWith('当前订单') });
    await waitFor(() => textOf('#current') === '当前订单');
    expect(textOf('#previous')).toBe('');

    earlier.resolve(new Response(JSON.stringify(pageWith('迟到的订单')), { status: 200 }));
    await settle();
    expect(textOf('#current')).toBe('当前订单');
  } finally {
    act(() => view.unmount());
  }
});

function DeskRequest() {
  const [query, setQuery] = useHostState('first');
  const result = useDeskLoad({ query: `q=${query}`, reload: 0 });
  return element('div', {
    children: [
      element('button', { key: 'change', children: '切换筛选', onClick: () => setQuery(query === 'first' ? 'second' : 'third') }),
      element('output', { key: 'current', id: 'current', children: result.kind === 'ready' ? result.rows[0]?.nameRaw : result.kind }),
      element('output', { key: 'previous', id: 'previous', children: result.kind === 'pending' ? result.previous?.rows[0]?.nameRaw : null }),
    ],
  });
}

function pageWith(nameRaw: string) {
  return { items: [{ ...sampleRow({}), nameRaw }], page: { page: 1, pageSize: 50, total: 1 } };
}
