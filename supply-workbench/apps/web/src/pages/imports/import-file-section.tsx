import { useId } from 'react';
import { Button, Flex, Typography, Upload } from 'antd';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';

export function ImportFileSection({ fileName, onFile, templates }: {
  readonly fileName: string | null;
  readonly templates: 'pilot' | 'factory' | 'none';
  readonly onFile: (file: File) => void;
}) {
  const id = useId();
  return (
    <SectionGroup title="选择文件" meta="支持 CSV 和 XLSX">
      <Flex vertical gap={space[1]}>
        <Upload.Dragger
          id={id}
          accept=".csv,.xlsx"
          maxCount={1}
          hasControlInside openFileDialogOnClick={false}
          showUploadList={false}
          beforeUpload={(file) => { onFile(file); return Upload.LIST_IGNORE; }}
        >
          <Flex vertical align="center" gap={space[1]}>
            <Button type={fileName === null ? 'primary' : 'default'} onClick={() => { document.getElementById(id)?.click(); }}>
              {fileName === null ? '选择文件' : '更换文件'}
            </Button>
            {fileName === null ? <Typography.Text type="secondary">也可以把文件拖到这里</Typography.Text>
              : <Typography.Text role="status" style={{ overflowWrap: 'anywhere' }}>已选文件 {fileName}</Typography.Text>}
          </Flex>
        </Upload.Dragger>
        {templates !== 'none' ? <Flex gap={space[1]} wrap className="import-template-links">
          {templates === 'pilot' ? <Button href="/api/v1/templates/po-master-v1.xlsx">下载采购订单总表模板</Button> : null}
          <Button href="/api/v1/templates/factory-progress-v1.xlsx">下载代工厂空白模板 v1</Button>
        </Flex> : null}
      </Flex>
    </SectionGroup>
  );
}
