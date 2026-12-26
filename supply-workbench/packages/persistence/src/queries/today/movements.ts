import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { receipts, shipments } from '../../schema/orders.js';

export function validBusinessDate(date: AnyPgColumn) {
  return sql`${date} between date '0001-01-01' and date '9999-12-31'`;
}

function positiveEvidence(fulfillment: typeof shipments.fulfillment | typeof receipts.fulfillment, field: 'evidence' | 'unit') {
  const key = sql`${field}::text`;
  const text = sql`(${fulfillment}->>${key})`;
  const hasBasicAlphanumeric = sql`${text} collate "C" ~ '[A-Za-z0-9]'`;
  return sql`jsonb_typeof(${fulfillment}->${key}) = 'string' and case
    when getdatabaseencoding() = 'UTF8' then case
      when ascii(${text}) between ${0x4e00} and ${0x9fa5} then true
      else ${hasBasicAlphanumeric} or ${text} collate "C" ~ '[一-龥]' end
    else ${hasBasicAlphanumeric} end`;
}

export function independentVerified(records: typeof shipments | typeof receipts) {
  const fulfillment = records.fulfillment;
  const isShipment = records === shipments;
  const kind = isShipment ? 'verified' : 'received';
  const independent = isShipment
    ? sql`not (${fulfillment} ? 'reportId')`
    : sql`${receipts.category} = 'normal' and ${fulfillment}->>'disposition' = 'normal'
      and not (${fulfillment} ? 'arrival')`;
  return sql`${fulfillment}->>'kind' = ${kind}
    and ${fulfillment}->'reviewReason' = 'null'::jsonb
    and ${positiveEvidence(fulfillment, 'evidence')}
    and ${positiveEvidence(fulfillment, 'unit')}
    and ${independent}`;
}
