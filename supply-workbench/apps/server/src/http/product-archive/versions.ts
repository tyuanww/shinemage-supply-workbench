import { EntityIdSchema, ProductIdSchema, ProductVersionDetailSchema, ProductVersionListSchema, ProductVersionNumberSchema, RestoreProductVersionRequestSchema, RestoreProductVersionResponseSchema } from '@sw/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../app.js';
import { parse } from '../parse.js';
import { wire } from '../wire.js';
import type { ProductApi } from './api.js';

const base = '/api/v1/products/:id/versions';
const versionNumber = z.string().regex(/^[1-9]\d*$/u).transform(Number).pipe(ProductVersionNumberSchema);
const idParams = z.strictObject({ id: ProductIdSchema });
const versionParams = idParams.extend({ version: versionNumber });
const imageParams = versionParams.extend({ '*': z.string() });
const listQuery = z.strictObject({ before: versionNumber.optional() });

export function registerProductVersionRoutes(app: FastifyInstance, api: ProductApi['versions']): void {
  app.get(base, async (req) => {
    const actor = requireActor(req);
    const { id: productId } = parse(idParams, req.params);
    const { before } = parse(listQuery, req.query);
    return wire(ProductVersionListSchema, await api.list({ productId, before }, actor));
  });
  app.get(`${base}/:version`, async (req, reply) => {
    const actor = requireActor(req);
    const { id: productId, version } = parse(versionParams, req.params);
    reply.header('Cache-Control', 'private, no-store');
    return wire(ProductVersionDetailSchema, await api.get({ productId, version }, actor));
  });
  // 图片 ID 包含 SHA-256 和产品 ID，可能超过 Fastify 的常规参数长度。
  app.get(`${base}/:version/images/*`, async (req, reply) => {
    const actor = requireActor(req);
    const { id: productId, version, '*': segment } = parse(imageParams, req.params);
    if (segment === '' || segment.includes('/')) return reply.callNotFound();
    const imageId = parse(EntityIdSchema, segment);
    const image = await api.image({ productId, version, imageId }, actor);
    return reply.type(image.mime).header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff').send(Buffer.from(image.bytes));
  });
  app.post(`${base}/:version/restore`, async (req) => {
    const actor = requireActor(req);
    const { id: productId, version } = parse(versionParams, req.params);
    const { expectedVersion } = parse(RestoreProductVersionRequestSchema, req.body);
    return wire(RestoreProductVersionResponseSchema, await api.restore({ productId, version, expectedVersion }, actor));
  });
}
