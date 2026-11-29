import { cellIssue, parsePoCell, type EntityId, type ImportRow, type OrderLine } from '@sw/domain';
import type { Actor } from '../shared/actor.js';
import { StateConflictError } from '../shared/errors.js';
import { canAssignOwner, keepsOwnerAssignment, ownerAssignmentsOf, type DesiredOwner } from '../shared/owner-assignment.js';
import type { StartImportStores } from './stores.js';

type Stores = Pick<StartImportStores, 'ownerAssignments' | 'purchaseOrders' | 'orderLines'>;
export type OwnerMapInput = { readonly po: string; readonly name: string };

export function ownerMapInput(row: ImportRow): OwnerMapInput | null {
  if (row.action === 'skip' || !isRecord(row.parsed)) return null;
  const { poRaw, ownerNameRaw } = row.parsed;
  if (typeof poRaw !== 'string' || typeof ownerNameRaw !== 'string' || ownerNameRaw === '') return null;
  const po = parsePoCell(poRaw).value.poNorm;
  return po === null || po === '' ? null : { po, name: ownerNameRaw };
}

export function conflictingOwnerMapPos(inputs: readonly (OwnerMapInput | null)[]): ReadonlySet<string> {
  const names = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const input of inputs) {
    if (input === null) continue;
    const known = names.get(input.po);
    if (known !== undefined && known !== input.name) conflicts.add(input.po);
    else names.set(input.po, input.name);
  }
  return conflicts;
}

export async function ownerMapLines(tx: Stores, po: string): Promise<readonly OrderLine[]> {
  const lines: OrderLine[] = [];
  for (const order of await tx.purchaseOrders.listByPoNorm(po)) {
    lines.push(...await tx.orderLines.listByPurchaseOrder(order.id));
  }
  return lines.sort((left, right) => left.id.localeCompare(right.id));
}

export async function ownerMapOwner({ tx, name, batchId }: {
  readonly tx: Stores; readonly name: string; readonly batchId: EntityId;
}): Promise<DesiredOwner> {
  const users = await ownerAssignmentsOf(tx).findOwnerAccountsByName(name);
  const user = users[0];
  return users.length === 1 && user !== undefined
    ? { status: 'assigned', ownerUserId: user.id, ownerNameRaw: user.name, source: 'mapping_import', sourceRef: batchId }
    : { status: 'pending', ownerUserId: null, ownerNameRaw: name, source: 'mapping_import', sourceRef: batchId };
}

export async function prepareOwnerMapRows({ tx, actor, rows }: {
  readonly tx: Stores; readonly actor: Actor; readonly rows: readonly ImportRow[];
}): Promise<readonly ImportRow[]> {
  const conflicts = conflictingOwnerMapPos(rows.map(ownerMapInput));
  const prepared: ImportRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const input = ownerMapInput(row);
    if (input === null) prepared.push(row);
    else if (conflicts.has(input.po)) prepared.push(withIssue(row, { action: 'conflict', code: 'OWNER_MAP_CONFLICTING_NAMES' }));
    else if (seen.has(input.po)) prepared.push(withIssue(row, { action: 'skip', code: 'KEY_DUPLICATE_IN_FILE' }));
    else {
      seen.add(input.po);
      prepared.push(await previewOf({ tx, actor, row, input }));
    }
  }
  return prepared;
}

async function previewOf({ tx, actor, row, input }: {
  readonly tx: Stores; readonly actor: Actor; readonly row: ImportRow; readonly input: OwnerMapInput;
}): Promise<ImportRow> {
  const targets = await ownerMapLines(tx, input.po);
  if (targets.length === 0) return withIssue(row, { action: 'skip', code: 'OWNER_MAP_ORDER_NOT_FOUND' });
  const target = await ownerMapOwner({ tx, name: input.name, batchId: row.importBatchId });
  const visible = [];
  let outsideScope = 0;
  for (const line of targets) {
    if (!canAssignOwner(actor, line)) {
      outsideScope += 1;
      continue;
    }
    visible.push(await linePreview({ tx, line, target }));
  }
  const withPreview = {
    ...row,
    parsed: { ...(isRecord(row.parsed) ? row.parsed : {}), mappingPreview: { ownerUserId: target.ownerUserId, lines: visible, outsideScope } },
    action: visible.every(({ outcome }) => outcome === 'keep') ? 'unchanged' as const : 'update' as const,
  };
  return outsideScope > 0 ? withIssue(withPreview, { action: 'conflict', code: 'OWNER_MAP_OUTSIDE_SCOPE' }) : withPreview;
}

async function linePreview({ tx, line, target }: { readonly tx: Stores; readonly line: OrderLine; readonly target: DesiredOwner }) {
  const current = await ownerAssignmentsOf(tx).findCurrent(line.id);
  const isKept = keepsOwnerAssignment(current, target);
  return {
    id: line.id, itemName: line.nameRaw, buyerUserId: line.buyerUserId, beforeRef: current?.id ?? null,
    beforeOwner: current?.ownerNameRaw ?? null, outcome: isKept ? 'keep' : target.status === 'assigned' ? 'assign' : 'pending',
  };
}

export async function assertOwnerMapPreview({ tx, row, current, target }: {
  readonly tx: Stores; readonly row: ImportRow; readonly current: readonly OrderLine[]; readonly target: DesiredOwner;
}): Promise<void> {
  const preview = isRecord(row.parsed) ? row.parsed.mappingPreview : undefined;
  if (preview === undefined) return;
  const lines = expectedLines(preview, target.ownerUserId);
  if (lines.length !== current.length) changed();
  for (const [index, line] of current.entries()) {
    if (!await sameLineAsPreview({ tx, line, prior: lines[index] })) changed();
  }
}

function expectedLines(value: unknown, ownerUserId: EntityId | null): readonly unknown[] {
  if (!isRecord(value) || !Array.isArray(value.lines) || value.ownerUserId !== ownerUserId) changed();
  return value.lines;
}

async function sameLineAsPreview({ tx, line, prior }: {
  readonly tx: Stores; readonly line: OrderLine; readonly prior: unknown;
}): Promise<boolean> {
  const assignment = await ownerAssignmentsOf(tx).findCurrent(line.id);
  return isRecord(prior) && prior.id === line.id && prior.buyerUserId === line.buyerUserId && prior.beforeRef === (assignment?.id ?? null);
}

function changed(): never {
  throw new StateConflictError('OWNER_MAP_PREVIEW_CHANGED');
}

type OwnerMapIssue = 'OWNER_MAP_CONFLICTING_NAMES' | 'OWNER_MAP_OUTSIDE_SCOPE' | 'OWNER_MAP_ORDER_NOT_FOUND' | 'KEY_DUPLICATE_IN_FILE';
function withIssue(row: ImportRow, { action, code }: { readonly action: 'skip' | 'conflict'; readonly code: OwnerMapIssue }): ImportRow {
  return { ...row, action, issues: [...row.issues, cellIssue({ code, raw: '' })], skipReason: action === 'skip' ? code : null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
