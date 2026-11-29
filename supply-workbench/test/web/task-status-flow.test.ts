import { expect, it } from 'vitest';
import { ApiError } from '../../apps/web/src/shared/api/client.js';
import { createStatusMachine, statusFeedback } from '../../apps/web/src/features/plan/model/task-status-flow.js';
import { gateStatusPost, statusErrorText } from '../../apps/web/src/features/plan/use-task-status-change.js';

it('确认前和取消确认都不产生提交', () => {
  const machine = createStatusMachine();
  machine.request('in_progress', 'blocked');
  machine.request('in_progress', 'done');
  machine.request('in_progress', 'cancelled');
  expect(machine.flow()).toEqual({ kind: 'confirming', from: 'in_progress', to: 'blocked' });
  machine.cancel();
  expect(machine.flow()).toEqual({ kind: 'idle', success: null });
  expect(gateStatusPost(machine, 'item-1')).toBeNull();
  machine.request('in_progress', 'in_progress');
  expect(gateStatusPost(machine, 'item-1')).toBeNull();
});

it('多个状态操作连点只放行一次提交', () => {
  const machine = createStatusMachine();
  machine.request('in_progress', 'blocked');
  const posts = [
    gateStatusPost(machine, 'item-1'),
    gateStatusPost(machine, 'item-1'),
    gateStatusPost(machine, 'item-1'),
  ].filter((post) => post !== null);
  expect(posts).toEqual([{ id: 'item-1', request: 1, to: 'blocked' }]);
  expect(machine.flow()).toMatchObject({ kind: 'submitting', from: 'in_progress', to: 'blocked', request: 1 });
  machine.request('in_progress', 'done');
  machine.request('in_progress', 'cancelled');
  expect(gateStatusPost(machine, 'item-1')).toBeNull();
});

it('失败留下原目标并可再确认提交', () => {
  const machine = createStatusMachine();
  machine.request('in_progress', 'done');
  const first = gateStatusPost(machine, 'item-1');
  expect(first).not.toBeNull();
  const message = statusErrorText(new ApiError('STATE_CONFLICT', { state: 'version 1 已被并发修改' }));
  machine.fail(first?.request ?? 0, message);
  expect(message).toBe('当前状态不允许这个操作');
  expect(machine.flow()).toMatchObject({ kind: 'failed', from: 'in_progress', to: 'done', message });
  machine.succeed(first?.request ?? 0);
  expect(machine.flow().kind).toBe('failed');
  machine.request('in_progress', 'done');
  const second = gateStatusPost(machine, 'item-1');
  expect(second).toEqual({ id: 'item-1', request: 2, to: 'done' });
});

it('成功先等详情变成目标状态，期间不能再提交', () => {
  const machine = createStatusMachine();
  machine.request('in_progress', 'blocked');
  const post = gateStatusPost(machine, 'item-1');
  machine.succeed(post?.request ?? 0);
  expect(machine.flow()).toMatchObject({ kind: 'refreshing', from: 'in_progress', to: 'blocked' });
  expect(statusFeedback(machine.flow())?.text).toBe('状态已从 进行中 改为 阻塞。');
  machine.shown('in_progress');
  expect(gateStatusPost(machine, 'item-1')).toBeNull();
  machine.shown('blocked');
  expect(machine.flow()).toEqual({ kind: 'idle', success: { from: 'in_progress', to: 'blocked' } });
  expect(statusFeedback(machine.flow())?.tone).toBe('success');
});
