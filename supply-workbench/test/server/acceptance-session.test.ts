import { expect, it } from 'vitest';
import { authProvider } from '../../apps/server/src/auth-provider.js';
import { authConfig, loadConfig } from '../../apps/server/src/config.js';
import { buildHttpApp, requireActor } from '../../apps/server/src/http/app.js';
import { aUser, createMemory } from '../../packages/testkit/src/index.js';

const secret = 'same-secret-for-the-three-synthetic-instances';
const code = 'synthetic-login';

it('正式、测试和恢复站在同一浏览器容器中各自读取和清除会话', async () => {
  const memory = createMemory();
  const user = aUser({ roles: ['admin'] });
  await memory.stores.users.save(user);
  const scopes = [undefined, '18080', '18081'];
  const apps = await Promise.all(scopes.map(scope => buildHttpApp({
    auth: authProvider({ directory: memory.directory, config: authConfig(loadConfig({
      AUTH_MODE: 'dev', ALLOW_DEV_LOGIN: 'enabled', DEV_ACCESS_CODE: code,
      DATABASE_URL: 'postgresql://localhost/synthetic', SESSION_SECRET: secret,
      ...(scope === undefined ? {} : { WORKBENCH_ACCEPTANCE_LABEL: 'enabled', WORKBENCH_ACCEPTANCE_SESSION_SCOPE: scope }),
    })) }),
    register: server => { server.get('/api/v1/me', req => requireActor(req).id); },
  })));
  try {
    const cookies = await Promise.all(apps.map(async app => {
      const result = await app.inject({ method: 'POST', url: '/api/v1/auth/dev/login', payload: { userId: user.id, accessCode: code } });
      expect(result.statusCode).toBe(200);
      return String(result.headers['set-cookie']).split(';')[0] ?? '';
    }));
    const names = cookies.map(cookie => cookie.split('=')[0]);
    expect(names).toEqual(['sw_session', 'sw_acceptance_session_18080', 'sw_acceptance_session_18081']);
    const all = cookies.join('; ');
    const get = (index: number, cookie: string) => apps[index]?.inject({ url: '/api/v1/me', headers: { cookie } });
    expect((await Promise.all(apps.map((_, index) => get(index, all)))).map(response => response?.statusCode)).toEqual([200, 200, 200]);
    for (const [index, cookie] of cookies.entries()) {
      const next = (index + 1) % apps.length;
      const renamed = names[next] + cookie.slice(cookie.indexOf('='));
      expect((await get(next, cookie))?.statusCode).toBe(401);
      expect((await get(next, renamed))?.statusCode).toBe(401);
    }
    const logout = await apps[1]?.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: all } });
    expect(logout?.statusCode).toBe(204);
    expect(logout?.headers['set-cookie']).toMatch(/^sw_acceptance_session_18080=;.*Max-Age=0/u);
    const remaining = [cookies[0], cookies[2]].join('; ');
    expect((await Promise.all(apps.map((_, index) => get(index, remaining)))).map(result => result?.statusCode)).toEqual([200, 401, 200]);
  } finally {
    await Promise.all(apps.map(app => app.close()));
  }
});
