import type { DataSourcesResponse } from '@sw/application';
import { FIRST_ROUND_EXCEL_TEMPLATES } from '@sw/domain';
import { z } from 'zod';
import { ImportCoverageSchema } from './enums.js';
import { nullable, strictObject } from './shape.js';
import { LocalDateSchema } from './values.js';

export const DataSourcesResponseSchema: z.ZodType<DataSourcesResponse> = strictObject({
  sources: z.array(strictObject({
    template: z.enum(FIRST_ROUND_EXCEL_TEMPLATES),
    lastPublication: nullable(strictObject({
      batchId: z.string(),
      committedAt: z.iso.datetime(),
      coverage: ImportCoverageSchema,
      factoryName: nullable(z.string()),
      reportDay: LocalDateSchema.optional(),
    })),
  })),
});

export type { DataSourcesResponse, DataSourceView } from '@sw/application';
