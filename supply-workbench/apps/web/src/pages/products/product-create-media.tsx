import { ImagePlus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

type Slot = 'outer' | 'inner';
type ImageChange = (slot: Slot, file: File | undefined) => void;
type Preview = { readonly src: string; readonly fileName: string };
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const maxImageBytes = 10 * 1024 * 1024;

export function ProductCreateMedia({ onChange, disabled }: { readonly onChange: ImageChange; readonly disabled: boolean }) {
  return <section className="product-create-card product-create-media" data-slot="card" aria-label="包装图片">
    <header data-slot="card-header"><h2>包装图片</h2><p>每个位置可上传一张 JPG、PNG 或 WebP，单张最大 10 MB。</p></header>
    <div data-slot="card-content">
      <ImageSlot slot="outer" label="外包装图片" onChange={onChange} disabled={disabled} />
      <ImageSlot slot="inner" label="内包装图片" onChange={onChange} disabled={disabled} />
    </div>
  </section>;
}

function ImageSlot({ slot, label, onChange, disabled }: {
  readonly slot: Slot; readonly label: string; readonly onChange: ImageChange; readonly disabled: boolean;
}) {
  const inputId = useId();
  const { preview, error, select, remove } = useImageSelection({ slot, onChange });
  return <div className="product-image-slot">
    <h3>{label}</h3>
    <label className="product-image-dropzone" htmlFor={inputId} aria-disabled={disabled}
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        if (!disabled) select(event.dataTransfer.files);
      }}>
      <input id={inputId} type="file" accept={imageTypes.join(',')} aria-label={label} disabled={disabled}
        onChange={event => { select(event.currentTarget.files); event.currentTarget.value = ''; }} />
      {preview === null ? <><ImagePlus aria-hidden /><span>点击选择或拖入图片</span></>
        : <><img src={preview.src} alt={`${label}预览`} /><span>更换图片</span></>}
    </label>
    {preview !== null && <div className="product-image-selection">
      <span title={preview.fileName}>{preview.fileName}</span>
      <button type="button" disabled={disabled} onClick={remove}>移除<span className="product-create-visually-hidden">{label}</span></button>
    </div>}
    {error !== '' && <p className="product-create-field-error" role="status">{error}</p>}
  </div>;
}

function useImageSelection({ slot, onChange }: { readonly slot: Slot; readonly onChange: ImageChange }) {
  const url = useRef<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => { if (url.current !== null) URL.revokeObjectURL(url.current); }, []);

  function replace(file: File | undefined) {
    if (url.current !== null) URL.revokeObjectURL(url.current);
    const src = file === undefined ? null : URL.createObjectURL(file);
    url.current = src;
    setPreview(src === null || file === undefined ? null : { src, fileName: file.name });
    onChange(slot, file);
  }

  return { preview, error, select(files: FileList | null) {
    if (files === null || files.length === 0) return;
    const file = files[0];
    if (files.length !== 1 || file === undefined) { setError('每个位置仅支持一张图片。'); return; }
    if (!imageTypes.includes(file.type)) { setError('请选择 JPG、PNG 或 WebP 图片。'); return; }
    if (file.size === 0 || file.size > maxImageBytes) { setError('图片大小须大于 0 且不超过 10 MB。'); return; }
    setError('');
    replace(file);
  }, remove() {
    setError('');
    replace(undefined);
  } };
}
