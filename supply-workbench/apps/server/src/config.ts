import { z } from 'zod';

const devAccessMessage = 'AUTH_MODE=dev 时必须设置 DEV_ACCESS_CODE';
const devLoginMessage = 'AUTH_MODE=dev 时必须设置 ALLOW_DEV_LOGIN=enabled';
const feishuLoginMessage = 'ALLOW_DEV_LOGIN 只允许 enabled';
const feishuIdMessage = 'AUTH_MODE=feishu 时必须设置 FEISHU_APP_ID';
const feishuSecretMessage = 'AUTH_MODE=feishu 时必须设置 FEISHU_APP_SECRET';
const feishuRedirectMessage = 'AUTH_MODE=feishu 时必须设置 FEISHU_REDIRECT_URI';
const sessionSecretMessage = '必须设置 SESSION_SECRET';
const coverageSecretMessage = 'IMPORT_COVERAGE_HMAC_SECRET 至少 32 个字符';

function requiredText(message: string) {
  return z.string({ error: message }).min(1, { error: message });
}

const shared = {
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().default(8080),
  WORKBENCH_LISTEN_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('0.0.0.0'),
  TZ_BUSINESS: z.string().default('Asia/Shanghai'),
  SESSION_SECRET: z.string({ error: sessionSecretMessage }).min(32, { error: 'SESSION_SECRET 至少 32 个字符' }),
  UPLOAD_DIR: z.string().default('/data/uploads'),
  PUBLIC_BASE_URL: z.string().optional(),
  FEISHU_REPORT_FOLDER_TOKEN: z.string().optional(),
  IMPORT_COVERAGE_HMAC_SECRET: z.string({ error: coverageSecretMessage }).min(32, { error: coverageSecretMessage }).optional(),
  IMPORT_COVERAGE_ALLOWED_ISSUERS: z.string().optional(),
  WEEKLY_REPORT_CRON: z.string().optional(),
  DEVELOPMENT_SCHEDULE_DIR: z.string().optional(),
  SERVE_WEB_DIR: z.string().optional(),
  WORKBENCH_ACCEPTANCE_LABEL: z.enum(['enabled', 'disabled']).default('disabled'),
  WORKBENCH_ACCEPTANCE_SESSION_SCOPE: z.string().regex(/^[a-z0-9-]{1,24}$/u, '测试会话范围只能包含小写字母、数字和连字符').optional(),
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_ID: z.string().optional(),
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_SECRET: z.string().optional(),
  WORKBENCH_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN: z.string().optional(),
};

const base = z.object(shared);

const devLogin = base.extend({
  AUTH_MODE: z.literal('dev'),
  DEV_ACCESS_CODE: requiredText(devAccessMessage),
  ALLOW_DEV_LOGIN: z.literal('enabled', { error: devLoginMessage }).optional(),
  FEISHU_APP_ID: z.string().optional(),
  FEISHU_APP_SECRET: z.string().optional(),
  FEISHU_REDIRECT_URI: z.string().url().optional(),
});

const feishuLogin = base.extend({
  AUTH_MODE: z.literal('feishu'),
  DEV_ACCESS_CODE: z.string().optional(),
  FEISHU_APP_ID: requiredText(feishuIdMessage),
  FEISHU_APP_SECRET: requiredText(feishuSecretMessage),
  FEISHU_REDIRECT_URI: z.string({ error: feishuRedirectMessage }).url({ error: feishuRedirectMessage }),
  ALLOW_DEV_LOGIN: z.literal('enabled', { error: feishuLoginMessage }).optional(),
});

export function coverageIssuers(value: string | undefined): string[] {
  return value?.split(',').map((issuer) => issuer.trim()).filter((issuer) => issuer !== '') ?? [];
}

const EnvSchema = z.discriminatedUnion('AUTH_MODE', [devLogin, feishuLogin]).transform(({
  ALLOW_DEV_LOGIN, IMPORT_COVERAGE_HMAC_SECRET: secret, IMPORT_COVERAGE_ALLOWED_ISSUERS: raw, ...config
}, ctx) => {
  if (config.AUTH_MODE === 'dev' && ALLOW_DEV_LOGIN === undefined) {
    ctx.addIssue({ code: 'custom', message: devLoginMessage, path: ['ALLOW_DEV_LOGIN'] });
  }
  if (!isValidTimeZone(config.TZ_BUSINESS)) {
    ctx.addIssue({ code: 'custom', message: `无效业务时区 ${config.TZ_BUSINESS}`, path: ['TZ_BUSINESS'] });
  }
  const issuers = coverageIssuers(raw);
  if (secret === undefined ? nonEmpty(raw) !== undefined : issuers.length === 0) {
    ctx.addIssue({ code: 'custom', message: '导入覆盖声明必须同时设置 HMAC secret 和 issuer allowlist', path: ['IMPORT_COVERAGE_ALLOWED_ISSUERS'] });
  }
  return { ...config, coverageAttestation: secret === undefined ? undefined : { secret, issuers } };
});

export type AppConfig = z.output<typeof EnvSchema>;

export type AuthConfig = (
  | { readonly mode: 'dev'; readonly accessCode: string; readonly secret: string }
  | { readonly mode: 'feishu'; readonly appId: string; readonly appSecret: string; readonly redirectUri: string; readonly secret: string }
) & { readonly acceptanceSessionScope?: string };

export type FeishuApp = {
  readonly appId: string;
  readonly appSecret: string;
  readonly folderToken: string;
};

type FeishuReportConfig = Partial<Pick<AppConfig,
  | 'FEISHU_APP_ID' | 'FEISHU_APP_SECRET' | 'FEISHU_REPORT_FOLDER_TOKEN'
  | 'WORKBENCH_ACCEPTANCE_LABEL'
  | 'WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_ID'
  | 'WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_SECRET'
  | 'WORKBENCH_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN'
>>;

function acceptanceReport(config: FeishuReportConfig) {
  return {
    appId: nonEmpty(config.WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_ID?.trim()),
    appSecret: nonEmpty(config.WORKBENCH_ACCEPTANCE_FEISHU_REPORT_APP_SECRET?.trim()),
    folderToken: nonEmpty(config.WORKBENCH_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN?.trim()),
  };
}

export function feishuApp(config: FeishuReportConfig): FeishuApp | undefined {
  const acceptance = acceptanceReport(config);
  if (config.WORKBENCH_ACCEPTANCE_LABEL === 'enabled') {
    if (nonEmpty(config.FEISHU_REPORT_FOLDER_TOKEN) !== undefined) return undefined;
    return configuredFeishuApp(acceptance);
  }
  if (Object.values(acceptance).some((value) => value !== undefined)) return undefined;
  return configuredFeishuApp({ appId: config.FEISHU_APP_ID, appSecret: config.FEISHU_APP_SECRET, folderToken: config.FEISHU_REPORT_FOLDER_TOKEN });
}

function configuredFeishuApp(config: { readonly [K in keyof FeishuApp]: FeishuApp[K] | undefined }): FeishuApp | undefined {
  const appId = nonEmpty(config.appId);
  const appSecret = nonEmpty(config.appSecret);
  const folderToken = nonEmpty(config.folderToken);
  if (appId === undefined || appSecret === undefined || folderToken === undefined) return undefined;
  return { appId, appSecret, folderToken };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => issue.message).join('；'));
  return parsed.data;
}

export function authConfig(config: AppConfig): AuthConfig {
  const session = {
    secret: config.SESSION_SECRET,
    ...(config.WORKBENCH_ACCEPTANCE_LABEL === 'enabled'
      ? { acceptanceSessionScope: config.WORKBENCH_ACCEPTANCE_SESSION_SCOPE ?? String(config.PORT) } : {}),
  };
  if (config.AUTH_MODE === 'dev') return { mode: 'dev', accessCode: config.DEV_ACCESS_CODE, ...session };
  return { mode: 'feishu', appId: config.FEISHU_APP_ID, appSecret: config.FEISHU_APP_SECRET, redirectUri: config.FEISHU_REDIRECT_URI, ...session };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  return value;
}
