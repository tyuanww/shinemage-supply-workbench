import { Button, Empty, Flex, Modal, Table, Typography } from 'antd';
import { useState } from 'react';
import type { ProductMaterials } from '@sw/contracts';
import { BOM_IMPORT_PATH } from '../../features/imports/index.js';
import { useCan } from '../../shared/actor.js';
import { space } from '../../theme/tokens.js';
import { ProductDrillLink } from './product-journey.js';
import { OwnerNameForm } from './product-owner-editor.js';
import { productSectionLabels } from './product-section.js';

type MaterialPart = Extract<ProductMaterials, { readonly parts: unknown }>['parts'][number];

export function MaterialsPanel({ productId, materials }: { readonly productId: string; readonly materials: ProductMaterials }) {
  const canMaintain = useCan('products.maintain');
  const canImport = useCan('imports.write');
  const [changed, setChanged] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [editing, setEditing] = useState<MaterialPart | null>(null);
  const importLink = canImport
    ? <div><ProductDrillLink to={BOM_IMPORT_PATH} tabLabel={productSectionLabels.materials}>导入 BOM</ProductDrillLink></div>
    : null;
  if (!('parts' in materials)) return <Flex vertical gap={space[2]}>
    {importLink}
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="本条码暂无 BOM。" />
  </Flex>;
  const rows = materials.parts.map((part, index) => ({
    ...part,
    ownerName: changed.has(part.partCodeRaw) ? changed.get(part.partCodeRaw) ?? null : part.ownerName ?? null,
    index,
  }));
  return <>
    {importLink}
    <Typography.Title level={2}>组成物料 · {materials.parts.length} 行子件</Typography.Title>
    <p className="dossier-note">按本条码的 BOM 核对子件。齐套情况需另查物料记录。</p>
    <Table size="small" pagination={false} dataSource={rows} rowKey="index" tableLayout="fixed" columns={[
      { title: '子件名称', key: 'partName', render: (_, part) => <>
        <span>{part.partName}</span>
        <div className="dossier-note dossier-material-code">{part.partCodeRaw}</div>
      </> },
      { title: '子件编码', dataIndex: 'partCodeRaw', responsive: ['sm'] },
      { title: '子件负责人', key: 'ownerName', render: (_, part) => <Flex align="center" wrap gap={space[1]}>
        <span>{part.ownerName ?? '未指定'}</span>
        {canMaintain && (part.partCodeRaw === '' ? <span className="dossier-note">补齐子件编码后可指定</span> : <Button type="link" className="dossier-assign-owner"
          aria-label={`${part.ownerName === null ? '指定' : '修改'}子件负责人 ${part.partCodeRaw}`}
          onClick={() => setEditing(part)}>{part.ownerName === null ? '指定' : '修改'}</Button>)}
      </Flex> },
    ]} />
    <MaterialOwnerDialog part={editing} productId={productId} onClose={() => setEditing(null)}
      onSave={(partCode, ownerName) => setChanged((previous) => new Map(previous).set(partCode, ownerName))} />
  </>;
}

function MaterialOwnerDialog({ part, productId, onClose, onSave }: {
  readonly part: MaterialPart | null;
  readonly productId: string;
  readonly onClose: () => void;
  readonly onSave: (partCode: string, ownerName: string | null) => void;
}) {
  const [isSaving, setSaving] = useState(false);
  return <Modal open={part !== null} title="编辑子件负责人" footer={null}
    closable={{ disabled: isSaving }} keyboard={!isSaving} mask={{ closable: !isSaving }}
    onCancel={() => { if (!isSaving) onClose(); }}>
    {part !== null && <>
      <p className="dossier-note">{part.partName} · {part.partCodeRaw}</p>
      <OwnerNameForm productId={productId} partCodeRaw={part.partCodeRaw} ownerName={part.ownerName ?? null}
        isSaving={isSaving} onSavingChange={setSaving} onSave={(ownerName) => onSave(part.partCodeRaw, ownerName)} />
    </>}
  </Modal>;
}
