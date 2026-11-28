export function settingsFormCss(): string {
  return `@media (max-width: 600px) {
    .settings-form .ant-form-item-label, .settings-form .ant-form-item-control {
      flex: 0 0 100% !important;
      max-width: 100% !important;
      min-width: 0;
    }
    .settings-form .ant-form-item-label { text-align: start; }
    .settings-form .ant-form-item-label > label:after { display: none; }
    .settings-form .ant-form-item-control-input-content, .settings-form .ant-slider { min-width: 0; }
  }`;
}
