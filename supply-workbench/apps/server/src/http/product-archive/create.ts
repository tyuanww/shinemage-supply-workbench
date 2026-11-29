import multipart, { type MultipartFile, type MultipartValue } from '@fastify/multipart';
import { can, type CreateProductInput } from '@sw/application';
import { CreateProductRequestSchema, CreateProductResponseSchema } from '@sw/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireActor } from '../app.js';
import { parse } from '../parse.js';
import { HttpError } from '../plugins/errors.js';
import { wire } from '../wire.js';
import type { ProductApi } from './api.js';

const OVERHEAD = 1024 * 1024;
const IMAGE_PART_COUNT = 2;
const FIELD_COUNT = Object.keys(CreateProductRequestSchema.shape).length;
const MULTIPART_SYNTAX = /^(Multipart: Boundary not found|Unexpected end of multipart data|(?:Part|Header) terminated early due to unexpected end of multipart data)$/iu;
type ProductImages = CreateProductInput['images'];
type ImageParts = { -readonly [Slot in keyof ProductImages]: ProductImages[Slot] };

export function registerProductCreate({ app, api, attachmentMaxBytes }: { readonly app: FastifyInstance; readonly api: ProductApi; readonly attachmentMaxBytes: number }): void {
  app.register(async (scope) => {
    if (!scope.hasContentTypeParser('multipart/form-data')) await scope.register(multipart);
    scope.post('/api/v1/products', { bodyLimit: IMAGE_PART_COUNT * attachmentMaxBytes + OVERHEAD }, async (req, reply) => {
      const actor = requireActor(req);
      if (!can(actor, 'products.maintain')) throw new HttpError({ code: 'FORBIDDEN', message: '角色不允许', details: { action: 'products.maintain' } });
      const input = await readProduct(req, attachmentMaxBytes).catch((error: unknown) => { throw uploadError(error); });
      const result = await api.create(input, actor);
      return reply.code(201).send(wire(CreateProductResponseSchema, result));
    });
  });
}

async function readProduct(req: FastifyRequest, fileSize: number): Promise<CreateProductInput> {
  if (!req.isMultipart()) throw inputError('请用表单提交产品资料');
  const fields = new Map<string, string>();
  const images: ImageParts = {};
  const limits = { fileSize: fileSize + 1, files: IMAGE_PART_COUNT, fields: FIELD_COUNT, parts: FIELD_COUNT + IMAGE_PART_COUNT + 1, fieldSize: 64 * 1024 };
  for await (const part of req.parts({ limits })) {
    if (part.type === 'file') await readImagePart(part, images);
    else readFieldPart(part, fields);
  }
  return { ...parse(CreateProductRequestSchema, Object.fromEntries(fields)), images };
}

async function readImagePart(part: MultipartFile, images: ImageParts): Promise<void> {
  const name = part.fieldname;
  if ((name !== 'outer' && name !== 'inner') || images[name] !== undefined) {
    part.file.resume();
    throw inputError('外包装和内包装各可上传一张图片');
  }
  images[name] = { bytes: await part.toBuffer(), fileName: part.filename, mime: part.mimetype };
}

function readFieldPart(part: MultipartValue, fields: Map<string, string>): void {
  if (part.fieldnameTruncated || part.valueTruncated || typeof part.value !== 'string' || fields.has(part.fieldname)) {
    throw inputError('产品字段重复、过长或格式错误');
  }
  fields.set(part.fieldname, part.value);
}

function inputError(message: string): HttpError {
  return new HttpError({ code: 'VALIDATION_FAILED', message });
}

function uploadError(error: unknown): unknown {
  if (error instanceof Error && MULTIPART_SYNTAX.test(error.message)) return inputError('产品表单上传不完整');
  if (typeof error !== 'object' || error === null || !('code' in error)) return error;
  if (error.code === 'FST_REQ_FILE_TOO_LARGE') return new HttpError({ code: 'FILE_TOO_LARGE', message: '超过大小上限', details: { kind: 'attachment' } });
  if (error.code === 'FST_FILES_LIMIT' || error.code === 'FST_FIELDS_LIMIT' || error.code === 'FST_PARTS_LIMIT') return inputError('产品表单字段或图片过多');
  return error;
}
