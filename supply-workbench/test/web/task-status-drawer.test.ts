import { afterEach, expect, it } from 'vitest';
import { detail, installFetch, mountDrawer, posts, resolveGet, resolvePost, type DrawerHandle } from './task-status-drawer-harness.ts';

let active: DrawerHandle | null = null;

afterEach(async () => {
  await active?.unmount();
  active = null;
});

const doneText = '状态已从 进行中 改为 已完成。';
const cancelText = '状态已从 进行中 改为 已取消。';
const conflict = { error: { code: 'STATE_CONFLICT', message: '当前状态不允许这个操作', details: { state: 'version 3 已被并发修改' } } };

it('切到 B 后，加载期间隐藏 A 的详情、状态操作和提交结果', async () => {
  const drawer = await openTask({ id: 'item-a', title: '甲任务', status: 'in_progress' });
  await drawer.click('标记完成');
  expect(drawer.text()).toContain('确认把状态从 进行中 改为 已完成');
  await drawer.click('确认更改');
  expect(postBodies()).toEqual([{ url: '/api/v1/plan/work-items/item-a/status', method: 'POST', body: { status: 'done' } }]);
  await drawer.set({ workItemId: 'item-b', isOpen: true });
  expect(drawer.text()).not.toContain('甲任务');
  expect(drawer.text()).not.toContain('乙任务');
  expect(drawer.isDisabled('标记完成')).toBeNull();
  expect(drawer.isDisabled('取消任务')).toBeNull();
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: { workItemId: 'item-a', version: 4 } });
  expect(drawer.text()).not.toContain('甲任务');
  expect(drawer.text()).not.toContain(doneText);
  expect(drawer.tag()).toBe('');
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/item-b', body: detail({ id: 'item-b', title: '乙任务', status: 'planned' }) });
  expect(drawer.text()).toContain('乙任务');
  expect(drawer.text()).not.toContain('甲任务');
  expect(drawer.text()).not.toContain(doneText);
  expect(drawer.tag()).toBe('计划中');
  expect(posts().map((item) => item.url)).toEqual(['/api/v1/plan/work-items/item-a/status']);
  await drawer.unmount();
});

it('A 的提交尚未完成时切到加载中的 B 再切回 A，仍只提交一次', async () => {
  const task = { id: 'switch-a', title: '甲任务', status: 'in_progress' };
  const drawer = await openTask(task);
  await submit({ drawer, label: '标记完成', target: '已完成' });
  expect(drawer.text()).toContain('保存中');
  expect(drawer.isDisabled('标记阻塞')).toBe(true);
  expect(drawer.isDisabled('确认更改')).toBeNull();
  await drawer.set({ workItemId: 'switch-b', isOpen: true });
  await drawer.set({ workItemId: task.id, isOpen: true });
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/switch-a', body: detail(task) });
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/switch-b', body: detail({ id: 'switch-b', title: '乙任务', status: 'planned' }) });
  expect(drawer.text()).toContain('甲任务');
  expect(drawer.text()).not.toContain('乙任务');
  expect(drawer.tag()).toBe('进行中');
  const locked = [drawer.isDisabled('标记完成'), drawer.isDisabled('取消任务')];
  await drawer.click('取消任务');
  if (drawer.text().includes('确认把状态')) await drawer.click('确认更改');
  expect(postBodies()).toEqual([{ url: '/api/v1/plan/work-items/switch-a/status', method: 'POST', body: { status: 'done' } }]);
  expect(locked).toEqual([true, true]);

  await resolvePost({ act: drawer.react.act, urlPart: '/work-items/switch-a/status', body: { workItemId: task.id, version: 4 } });
  expect(drawer.text()).toContain(doneText);
  expect(drawer.isDisabled('取消任务')).toBe(true);
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/switch-a', body: detail({ ...task, status: 'done' }) });
  expect(drawer.tag()).toBe('已完成');
});

it('A 保存成功后刷新正在显示的 B 依赖提示，B 只显示自己的状态', async () => {
  const drawer = await openTask({ id: 'item-a', title: '甲任务', status: 'blocked' });
  await drawer.click('取消任务');
  await drawer.click('确认更改');
  const task = { id: 'item-b', title: '乙任务', status: 'in_progress' };
  const predecessor = { id: 'item-a', title: '甲任务', plannedEnd: '2026-11-16', status: 'blocked' };
  const dependency = { id: 'dep-a-b', fromItemId: predecessor.id, toItemId: task.id, kind: 'finish_to_start', createdAt: '2026-11-17T00:00:00Z', predecessor };
  const showTask = async (status: string) => resolveGet({ act: drawer.react.act, urlPart: '/work-items/item-b',
    body: detail({ ...task, dependenciesIn: [{ ...dependency, predecessor: { ...predecessor, status } }] }) });
  await drawer.set({ workItemId: task.id, isOpen: true });
  await showTask('blocked');
  expect(drawer.text()).toContain('甲任务（计划完成 2026-11-16）仍阻塞');
  expect(drawer.isDisabled('取消任务')).toBe(false);
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: { workItemId: 'item-a', version: 4 } });
  expect(drawer.text()).toContain('乙任务');
  expect(drawer.text()).not.toContain('状态已从 阻塞 改为 已取消。');
  expect(drawer.text()).not.toContain('当前状态不允许这个操作');
  expect(drawer.tag()).toBe('进行中');
  await showTask('cancelled');
  expect(drawer.text()).toContain('乙任务');
  expect(drawer.text()).not.toContain('依赖冲突');
  expect(drawer.text()).not.toContain('状态已从 阻塞 改为 已取消。');
  expect(postBodies()).toEqual([{ url: '/api/v1/plan/work-items/item-a/status', method: 'POST', body: { status: 'cancelled' } }]);
  await drawer.unmount();
});

it('关闭再打开同一任务，进行中的提交仍然锁住', async () => {
  const drawer = await openTask({ id: 'item-a', title: '甲任务', status: 'in_progress' });
  await drawer.click('标记完成');
  await drawer.click('确认更改');
  await drawer.set({ workItemId: 'item-a', isOpen: false });
  await drawer.set({ workItemId: 'item-a', isOpen: true });
  expect(drawer.isDisabled('标记完成')).toBe(true);
  expect(drawer.isDisabled('取消任务')).toBe(true);
  expect(posts()).toHaveLength(1);
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: { workItemId: 'item-a', version: 4 } });
  expect(drawer.text()).toContain(doneText);
  expect(drawer.tag()).toBe('进行中');
  expect(drawer.isDisabled('取消任务')).toBe(true);
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/item-a', body: detail({ id: 'item-a', title: '甲任务', status: 'done' }) });
  expect(drawer.tag()).toBe('已完成');
  expect(drawer.text()).toContain(doneText);
  await drawer.unmount();
});

it('标记完成失败保持原状态，成功后才换成已完成', async () => {
  const drawer = await openTask({ id: 'item-done', title: '完成任务', status: 'in_progress' });
  await submit({ drawer, label: '标记完成', target: '已完成' });
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: conflict, status: 409 });
  expect(drawer.text()).toContain('当前状态不允许这个操作');
  expect(drawer.text()).not.toContain(doneText);
  expect(drawer.tag()).toBe('进行中');
  expect(drawer.isDisabled('标记完成')).toBe(false);
  await submit({ drawer, label: '标记完成', target: '已完成' });
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: { workItemId: 'item-done', version: 5 } });
  expect(drawer.text()).toContain(doneText);
  expect(drawer.tag()).toBe('进行中');
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/item-done', body: detail({ id: 'item-done', title: '完成任务', status: 'done' }) });
  expect(drawer.tag()).toBe('已完成');
  expect(posts().map((item) => item.body)).toEqual([{ status: 'done' }, { status: 'done' }]);
  await drawer.unmount();
});

it('取消任务失败保持原状态，成功后才换成已取消', async () => {
  const drawer = await openTask({ id: 'item-cancel', title: '取消任务样本', status: 'in_progress' });
  await submit({ drawer, label: '取消任务', target: '已取消' });
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: conflict, status: 409 });
  expect(drawer.text()).toContain('当前状态不允许这个操作');
  expect(drawer.text()).not.toContain(cancelText);
  expect(drawer.tag()).toBe('进行中');
  expect(drawer.isDisabled('取消任务')).toBe(false);
  await submit({ drawer, label: '取消任务', target: '已取消' });
  await resolvePost({ act: drawer.react.act, urlPart: '/status', body: { workItemId: 'item-cancel', version: 5 } });
  expect(drawer.text()).toContain(cancelText);
  expect(drawer.tag()).toBe('进行中');
  await resolveGet({ act: drawer.react.act, urlPart: '/work-items/item-cancel', body: detail({ id: 'item-cancel', title: '取消任务样本', status: 'cancelled' }) });
  expect(drawer.tag()).toBe('已取消');
  expect(drawer.isDisabled('取消任务')).toBe(null);
  expect(posts().map((item) => item.body)).toEqual([{ status: 'cancelled' }, { status: 'cancelled' }]);
  await drawer.unmount();
});

function postBodies(): readonly { readonly url: string; readonly method: string; readonly body: unknown }[] {
  return posts().map((item) => ({ url: item.url, method: item.method, body: item.body }));
}

it('任务详情提示已开工任务的前置阻塞，仍显示记录的进行中状态', async () => {
  const id = 'procurement-schedule:production:line-1';
  const predecessorId = 'procurement-schedule:materials:line-1';
  const drawer = await openTask({ id, title: '生产', status: 'in_progress', dependenciesIn: [{
    id: 'dep-1', fromItemId: predecessorId, toItemId: id, kind: 'finish_to_start', createdAt: '2026-11-17T00:00:00Z',
    predecessor: { id: predecessorId, title: '齐料', plannedEnd: '2026-11-16', status: 'blocked' },
  }] });
  expect(drawer.text()).toContain('依赖冲突');
  expect(drawer.text()).toContain('本任务计划开始 2026-11-17');
  expect(drawer.text()).toContain('齐料（计划完成 2026-11-16）仍阻塞');
  expect(drawer.tag()).toBe('进行中');
  expect(drawer.isDisabled('标记完成')).toBe(false);
});

it.each([
  { status: 'planned', label: '开始任务', target: 'in_progress', hidden: '标记完成' },
  { status: 'in_progress', label: '标记阻塞', target: 'blocked', hidden: '开始任务' },
  { status: 'blocked', label: '恢复任务', target: 'in_progress', hidden: '标记完成' },
])('在 $status 状态显示 $label，确认后提交对应状态', async ({ status, label, target, hidden }) => {
  const drawer = await openTask({ id: 'item-action', title: '齐料节点', status, kind: 'milestone' });
  expect(drawer.heading()).toBe('齐料节点');
  expect(drawer.text()).toContain('里程碑');
  expect(drawer.text()).toContain('计划日期 2026-11-17');
  expect(drawer.text()).not.toContain('供应商');
  expect(drawer.text()).not.toContain('关联订单行');
  expect(drawer.isDisabled(hidden)).toBeNull();
  await drawer.click(label);
  expect(posts()).toHaveLength(0);
  await drawer.click('先不改');
  expect(drawer.isDisabled(label)).toBe(false);
  expect(posts()).toHaveLength(0);
  await drawer.click(label);
  await drawer.click('确认更改');
  expect(postBodies()).toEqual([{ url: '/api/v1/plan/work-items/item-action/status', method: 'POST', body: { status: target } }]);
});

async function openTask(input: Parameters<typeof detail>[0]): Promise<DrawerHandle> {
  installFetch();
  const drawer = await mountDrawer();
  active = drawer;
  await drawer.set({ workItemId: input.id, isOpen: true });
  await resolveGet({ act: drawer.react.act, urlPart: `/work-items/${encodeURIComponent(input.id)}`, body: detail(input) });
  return drawer;
}

async function submit(input: { readonly drawer: DrawerHandle; readonly label: string; readonly target: string }): Promise<void> {
  await input.drawer.click(input.label);
  expect(input.drawer.text()).toContain(`确认把状态从 进行中 改为 ${input.target}`);
  await input.drawer.click('确认更改');
}
