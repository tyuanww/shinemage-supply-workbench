import * as Popover from '@radix-ui/react-popover';
import { type LocalDate, weekStart } from '@sw/domain';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { zhCN } from 'react-day-picker/locale';
import { readDeliveryWeek, type DeliveryPeriod } from './delivery-workspace-model.js';
import 'react-day-picker/style.css';
import './delivery-week-picker.css';

export function DeliveryWeekPicker({ period, onWeek }: {
  readonly period: DeliveryPeriod;
  readonly onWeek: (value: LocalDate | null) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const range = `${period.from} 至 ${period.to}`;
  const pick = (week: LocalDate | null) => {
    onWeek(week === weekStart(period.today) ? null : week);
    setOpen(false);
  };
  return <Popover.Root open={isOpen} onOpenChange={setOpen}>
    <div className="delivery-field delivery-week-field">
      <span>所在周</span>
      <Popover.Trigger asChild>
        <button type="button" className="delivery-outline-action delivery-week-trigger" aria-label={`所在周 ${range}`}>
          <CalendarDays size={16} aria-hidden="true" />
          <span>{range}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>
    </div>
    <Popover.Portal>
      <Popover.Content className="delivery-week-popover" align="start" sideOffset={6} collisionPadding={8}
        aria-label="选择交付周" onOpenAutoFocus={(event) => event.preventDefault()}>
        <DeliveryWeekCalendar period={period} onPick={pick} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function DeliveryWeekCalendar({ period, onPick }: {
  readonly period: DeliveryPeriod;
  readonly onPick: (value: LocalDate | null) => void;
}) {
  const from = calendarDate(period.from);
  const to = calendarDate(period.to);
  return <>
    <DayPicker className="delivery-week-calendar" locale={zhCN} lang="zh-CN" ISOWeek timeZone="UTC"
      autoFocus showOutsideDays defaultMonth={from} today={calendarDate(period.today)}
      labels={{ labelNext: () => '下个月', labelPrevious: () => '上个月' }}
      modifiers={{ selected: { from, to }, range_start: from, range_end: to, range_middle: { after: from, before: to } }}
      disabled={(day) => readDeliveryWeek(day.toISOString().slice(0, 10)) === null}
      onDayClick={(day) => {
        const week = readDeliveryWeek(day.toISOString().slice(0, 10));
        if (week !== null) onPick(week);
      }} />
    <div className="delivery-week-footer">
      <span>点任一天，选中周一至周日。</span>
      {period.isCurrent ? null : <button type="button" onClick={() => onPick(null)}>回到本周</button>}
    </div>
  </>;
}

function calendarDate(date: LocalDate): Date {
  const day = new Date(0);
  day.setUTCFullYear(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  return day;
}
