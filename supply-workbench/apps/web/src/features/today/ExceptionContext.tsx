import { Descriptions, Flex } from 'antd';
import type { ReactNode } from 'react';
import type { TodoItemView } from '@sw/contracts';
import { EXCEPTION_TYPE_LABELS, EXCEPTION_TYPES } from '@sw/domain';
import { StatusTag } from '../../shared/ui/widgets.js';
import { space } from '../../theme/tokens.js';
import { TodayOrderLink, type TodayOrderRef } from './TodayOrderLink.js';

export function ExceptionContext({ exception, order, ownerName, waiting, identity, actions }: {
  readonly exception: NonNullable<TodoItemView['exception']>;
  readonly order: TodayOrderRef;
  readonly ownerName: string | undefined;
  readonly waiting: string | undefined;
  readonly identity: ReactNode;
  readonly actions: ReactNode;
}) {
  const type = EXCEPTION_TYPES.find((key) => key === exception.type);
  return <Flex vertical gap={space[2]} className="today-exception-context">
    {identity}
    <div><StatusTag status="exception_open" label="未关闭异常" /></div>
    <Descriptions size="small" column={1} colon={false} items={[
      { key: 'type', label: '异常类型', children: type === undefined ? '已登记异常' : EXCEPTION_TYPE_LABELS[type] },
      ...(exception.note.trim() === '' ? [] : [{ key: 'note', label: '异常说明', children: exception.note }]),
      ...(ownerName === undefined ? [] : [{ key: 'owner', label: '采购负责人', children: ownerName }]),
      ...(waiting === undefined ? [] : [{ key: 'waiting', label: '等待方', children: waiting }]),
    ]} />
    <section aria-label="后续处理">
      <TodayOrderLink order={order}>{order.batchId === undefined ? '在订单查看异常记录' : '查看关联批次与异常记录'}</TodayOrderLink>
      {actions}
    </section>
  </Flex>;
}
