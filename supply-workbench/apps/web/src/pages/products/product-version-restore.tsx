import { useRef, useState, type ComponentRef } from 'react';
import { Alert, Button, Modal } from 'antd';
import { RotateCcw } from 'lucide-react';
import { RestoreProductVersionResponseSchema } from '@sw/contracts';
import { useCan } from '../../shared/actor.js';
import { ApiError, apiErrorMessage, apiSend } from '../../shared/api/client.js';

type Confirmation =
  | { readonly kind: 'closed' }
  | { readonly kind: 'open'; readonly error: string | null }
  | { readonly kind: 'saving' };

type RestoreProps = {
  readonly path: string;
  readonly selected: number;
  readonly current: number;
  readonly onRestored: (version: number) => void;
  readonly onConflict: () => void;
};

export function ProductVersionRestore(props: RestoreProps) {
  const { selected, current } = props;
  const canMaintain = useCan('products.maintain');
  const { confirmation, open, confirm, cancel } = useRestoreConfirmation(props);
  const cancelButton = useRef<ComponentRef<typeof Button>>(null);
  const isSaving = confirmation.kind === 'saving';
  if (!canMaintain) return null;

  return <>
    <Button icon={<RotateCcw size={15} aria-hidden />} onClick={open}>恢复为新版本</Button>
    <Modal open={confirmation.kind !== 'closed'} title={`恢复第 ${selected} 版？`}
      destroyOnHidden mask={{ closable: false }} keyboard={!isSaving} closable={!isSaving}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
      afterOpenChange={isOpen => { if (isOpen) cancelButton.current?.focus(); }}
      onCancel={cancel}
      footer={[
        <Button key="cancel" ref={cancelButton} disabled={isSaving} onClick={cancel}>取消</Button>,
        <Button key="confirm" type="primary" loading={isSaving} onClick={() => { void confirm(); }}>确认恢复</Button>,
      ]}>
      <p>将第 {selected} 版的档案字段和包装图片保存为新版本，当前第 {current} 版仍会保留在历史中。</p>
      <p>采购、库存、组成物料和负责人不受影响。</p>
      {confirmation.kind === 'open' && confirmation.error !== null &&
        <Alert type="error" showIcon title={confirmation.error} />}
    </Modal>
  </>;
}

function useRestoreConfirmation({ path, selected, current, onRestored, onConflict }: RestoreProps) {
  const [confirmation, setConfirmation] = useState<Confirmation>({ kind: 'closed' });
  async function confirmRestore() {
    if (confirmation.kind !== 'open') return;
    setConfirmation({ kind: 'saving' });
    try {
      const response = await apiSend({
        path: `${path}/${selected}/restore`,
        method: 'POST',
        body: { expectedVersion: current },
        schema: RestoreProductVersionResponseSchema,
      });
      setConfirmation({ kind: 'closed' });
      onRestored(response.version);
    } catch (error: unknown) {
      if (isStaleVersion(error)) {
        setConfirmation({ kind: 'closed' });
        onConflict();
      } else {
        setConfirmation({ kind: 'open', error: apiErrorMessage(error) ?? '恢复没有完成，请重试。' });
      }
    }
  }

  return {
    confirmation,
    open: () => setConfirmation({ kind: 'open', error: null }),
    cancel: () => { if (confirmation.kind !== 'saving') setConfirmation({ kind: 'closed' }); },
    confirm: confirmRestore,
  };
}

function isStaleVersion(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== 'STATE_CONFLICT') return false;
  const { details } = error;
  return typeof details === 'object' && details !== null && 'state' in details && details.state === 'stale_product_version';
}
