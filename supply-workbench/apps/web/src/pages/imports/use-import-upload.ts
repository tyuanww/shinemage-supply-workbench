import { useLayoutEffect, useRef, useState } from 'react';
import { DetectResponseSchema, type DetectResponse } from '@sw/contracts';
import type { TemplateId } from '@sw/domain';
import { recommendedTemplate, type ImportTypeChoice } from '../../features/imports/index.js';
import { apiUpload } from '../../shared/api/client.js';
import type { DedicatedImport } from './dedicated-import.js';
import { importErrorMessage, startImportPreview } from './import-start.js';

type FileRequest = { readonly fileName: string };
type Draft = {
  readonly detected: DetectResponse;
  readonly choice: ImportTypeChoice;
  readonly factoryPartyId: string;
  readonly factoryAttestation: string;
};
type SelectedFile =
  | { readonly kind: 'detecting' }
  | { readonly kind: 'detect-failed'; readonly message: string }
  | { readonly kind: 'no-match'; readonly detected: DetectResponse }
  | { readonly kind: 'ready'; readonly draft: Draft; readonly message?: string }
  | { readonly kind: 'starting'; readonly template: TemplateId; readonly isAutomatic: boolean };

export type ImportUpload = { readonly kind: 'idle' } | (SelectedFile & { readonly request: FileRequest });

export function useImportUpload({ dedicated, onPreview }: {
  readonly dedicated: DedicatedImport | null;
  readonly onPreview: (path: string) => void;
}) {
  const [upload, setUpload] = useState<ImportUpload>({ kind: 'idle' });
  const current = useRef<FileRequest | null>(null);
  const openPreview = useRef(onPreview);
  useLayoutEffect(() => { openPreview.current = onPreview; }, [onPreview]);
  useLayoutEffect(() => () => { current.current = null; }, []);

  async function preview(input: { readonly request: FileRequest; readonly draft: Draft; readonly template: TemplateId; readonly factoryPartyId: string; readonly isAutomatic: boolean }) {
    const { request, draft, template, factoryPartyId, isAutomatic } = input;
    if (current.current !== request) return;
    setUpload({ kind: 'starting', request, template, isAutomatic });
    const result = await startImportPreview({ detected: draft.detected, template, factoryPartyId, factoryAttestation: draft.factoryAttestation });
    if (current.current !== request) return;
    if (result.kind === 'opened') openPreview.current(result.path);
    else setUpload({ kind: 'ready', request, draft, message: result.message });
  }

  async function selectFile(file: File) {
    const request: FileRequest = { fileName: file.name };
    current.current = request;
    setUpload({ kind: 'detecting', request });
    const detected = await detectFile(file);
    if (current.current !== request) return;
    if (detected.kind === 'failed') {
      setUpload({ kind: 'detect-failed', request, message: detected.message });
      return;
    }
    const next = classifyFile({ request, detected: detected.value, dedicated });
    if (next.kind !== 'ready' || !isAutomaticPreview(next.draft.choice, dedicated)) return setUpload(next);
    return preview({ request, draft: next.draft, template: 'po-master-v1', factoryPartyId: '', isAutomatic: true });
  }

  function editDraft(update: (draft: Draft) => Draft) {
    setUpload((value) => value.kind === 'ready' ? { kind: 'ready', request: value.request, draft: update(value.draft) } : value);
  }

  const manualPreview = (template: TemplateId, factoryPartyId: string) => upload.kind === 'ready'
    ? preview({ request: upload.request, draft: upload.draft, template, factoryPartyId, isAutomatic: false }) : undefined;
  return { upload, selectFile, editDraft, manualPreview };
}

function isAutomaticPreview(choice: ImportTypeChoice, dedicated: DedicatedImport | null): boolean {
  return dedicated === null && choice.kind === 'selected' && choice.template === 'po-master-v1';
}

function classifyFile({ request, detected, dedicated }: { readonly request: FileRequest; readonly detected: DetectResponse; readonly dedicated: DedicatedImport | null }) {
  const hasMatch = dedicated === null
    ? detected.candidates.some((candidate) => candidate.score > 0)
    : detected.candidates.some((candidate) => candidate.template === dedicated.template && candidate.score === 100);
  if (!hasMatch) return { kind: 'no-match', request, detected } as const;
  const choice: ImportTypeChoice = dedicated === null ? recommendedTemplate(detected.candidates) : { kind: 'selected', template: dedicated.template };
  const draft: Draft = { detected, choice, factoryPartyId: '', factoryAttestation: '' };
  return { kind: 'ready', request, draft } as const;
}

async function detectFile(file: File): Promise<{ readonly kind: 'detected'; readonly value: DetectResponse } | { readonly kind: 'failed'; readonly message: string }> {
  const body = new FormData();
  body.set('file', file);
  try {
    const value = await apiUpload({ path: '/api/v1/imports/detect', body, schema: DetectResponseSchema });
    return { kind: 'detected', value };
  } catch (error) {
    return { kind: 'failed', message: importErrorMessage(error, '文件没有识别成功。请换一份 CSV 或 XLSX 再试。') };
  }
}
