import { useState, type ReactNode } from 'react';
import { Alert, Button, Image, Result, Skeleton, Table, Tag, type TableColumnsType } from 'antd';
import { Link } from 'react-router';
import type { ProductVersionDetail, ProductVersionImage } from '@sw/contracts';
import { imageSlotLabel } from '@sw/domain';
import { workbookReceiptPath } from './product-edit-url.js';
import { ProductVersionRestore } from './product-version-restore.js';
import { packagingSlots, sameVersionImages, slotImages, useProductVersionComparison, versionFields, versionImagePath, type ProductVersionDetails } from './product-version-data.js';

type SnapshotRow = {
  readonly key: string;
  readonly label: string;
  readonly changed: boolean;
  readonly selected: ReactNode;
  readonly current: ReactNode;
};

export function ProductVersionComparison({ details, selected, current, onRestored, onConflict }: {
  readonly details: ProductVersionDetails;
  readonly selected: number;
  readonly current: number;
  readonly onRestored: (version: number) => void;
  readonly onConflict: () => void;
}) {
  const { path } = details;
  const comparison = useProductVersionComparison({ details, selected, current });
  const isHistorical = selected !== current;
  const rows = comparison.state.kind === 'ready' ? versionRows({ path, ...comparison.state.value }) : [];
  const receipt = comparison.state.kind === 'ready' ? comparison.state.value.selected.workbookReceipt : undefined;
  const changedCount = rows.filter(row => row.changed).length;
  return <>
    <div className="dossier-version-comparison-heading">
      <p>{isHistorical ? `第 ${selected} 版与当前版本（第 ${current} 版）` : `第 ${current} 版 · 当前版本`}</p>
      {isHistorical && changedCount > 0 && <ProductVersionRestore key={`${selected}/${current}`}
        path={path} selected={selected} current={current} onRestored={onRestored} onConflict={onConflict} />}
    </div>
    {receipt !== undefined && <p><Link to={workbookReceiptPath(receipt)} target="_blank" rel="noopener">
      查看导入回执（新标签页）
    </Link></p>}
    {comparison.state.kind === 'loading' ? <Skeleton active paragraph={{ rows: 5 }} /> :
      comparison.state.kind === 'error' ? <Result status="error" title="快照没有读出来" subTitle={comparison.state.message} extra={
        <Button onClick={comparison.reload}>重试</Button>
      } /> :
      <VersionFields key={`${selected}/${current}`} rows={rows} selected={selected} current={current} changedCount={changedCount} />}
  </>;
}

function versionRows({ path, selected, current }: {
  readonly path: string;
  readonly selected: ProductVersionDetail;
  readonly current: ProductVersionDetail;
}): SnapshotRow[] {
  const rows: SnapshotRow[] = versionFields.map(([key, label]) => ({
    key, label, changed: selected.snapshot[key] !== current.snapshot[key],
    selected: fieldValue(selected.snapshot[key]), current: fieldValue(current.snapshot[key]),
  }));
  for (const slot of packagingSlots) {
    const selectedImages = slotImages(selected.snapshot.images, slot);
    const currentImages = slotImages(current.snapshot.images, slot);
    const label = imageSlotLabel(slot);
    rows.push({
      key: slot, label, changed: !sameVersionImages(selectedImages, currentImages),
      selected: <VersionImages path={path} version={selected.version} label={label} images={selectedImages} />,
      current: <VersionImages path={path} version={current.version} label={label} images={currentImages} />,
    });
  }
  return rows;
}

function VersionFields({ rows, selected, current, changedCount }: {
  readonly rows: readonly SnapshotRow[];
  readonly selected: number;
  readonly current: number;
  readonly changedCount: number;
}) {
  const isHistorical = selected !== current;
  const columns: TableColumnsType<SnapshotRow> = [
    { title: '字段', key: 'name', rowScope: 'row', width: '28%', render: (_, row) =>
      <div className="dossier-version-field-label">{row.label}{row.changed && <Tag color="primary">有变化</Tag>}</div> },
    { title: isHistorical ? `第 ${selected} 版` : '档案值', dataIndex: 'selected' },
    ...(isHistorical ? [{ title: `当前 · 第 ${current} 版`, dataIndex: 'current' }] : []),
  ];
  return <>
    {isHistorical && <Alert className="dossier-version-changes" type="info" showIcon title={changedCount === 0 ?
      '档案字段和包装图片一致，无需恢复。' : `共 ${changedCount} 项不同，已标记变化。`} />}
    <Table<SnapshotRow> className="dossier-version-fields" size="small" tableLayout="fixed" pagination={false}
      dataSource={rows} columns={columns} rowClassName={row => row.changed ? 'dossier-version-field-changed' : ''} />
  </>;
}

function fieldValue(value: string | null) {
  return value === null ? <span className="dossier-note">未填写</span> : value;
}

function VersionImages({ path, version, label, images }: {
  readonly path: string;
  readonly version: number;
  readonly label: string;
  readonly images: readonly ProductVersionImage[];
}) {
  if (images.length === 0) return <span className="dossier-note">无图片</span>;
  return <div className="dossier-version-images">
    <span>{images.length} 张</span>
    <div>
      {images.map((image, index) => <VersionThumbnail key={image.id} src={versionImagePath({ path, version, image })}
        label={`第 ${version} 版${label}第 ${index + 1} 张`} />)}
    </div>
  </div>;
}

function VersionThumbnail({ src, label }: { readonly src: string; readonly label: string }) {
  const [hasFailed, setFailed] = useState(false);
  return hasFailed ? <span className="dossier-note">图片无法读取</span> :
    <Image alt={label} src={src} loading="lazy" onError={() => setFailed(true)} width={48} height={48} />;
}
