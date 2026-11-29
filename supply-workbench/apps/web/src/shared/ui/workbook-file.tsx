import { FileSpreadsheet } from 'lucide-react';
import './workbook-file.css';

export function WorkbookFile({ name, description }: { readonly name: string; readonly description?: string }) {
  return <div className="workbook-file">
    <FileSpreadsheet aria-hidden="true" size={18} />
    <div>
      <strong>{name}</strong>
      {description === undefined ? null : <small>{description}</small>}
    </div>
  </div>;
}
