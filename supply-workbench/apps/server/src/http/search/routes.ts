import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SearchEverything } from '@sw/application';
import { SearchResultSchema } from '@sw/contracts';
import { requireActor } from '../app.js';
import { wire } from '../wire.js';

export type SearchApi = { readonly search: SearchEverything };

export function registerSearchRoutes(app: FastifyInstance, api: SearchApi): void {
  app.get('/api/v1/search', async (req) => {
    const { q, view } = queryOf(req);
    const found = await api.search({ q }, requireActor(req));
    if (view === 'records') return wire(SearchResultSchema, found);
    const parties = found.parties.map(({ kind, id, displayName }) => ({ kind, id, displayName }));
    return wire(SearchResultSchema, { ...found, parties });
  });
}

function queryOf(req: FastifyRequest): { readonly q: string; readonly view: unknown } {
  const raw = isRecord(req.query) ? req.query : {};
  return { q: typeof raw.q === 'string' ? raw.q : '', view: raw.view };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
