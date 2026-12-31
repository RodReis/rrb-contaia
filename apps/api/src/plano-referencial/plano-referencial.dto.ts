import { z } from 'zod';

const periodFields = {
  periodStart: z.iso.date().nullish(),
  periodEnd: z.iso.date().nullish(),
  eventDate: z.iso.date().nullish(),
};

export const consultaPlanoReferencialSchema = z.object({
  calendarYear: z.coerce.number().int().min(1900).max(2200),
  taxRegime: z.enum(['LUCRO_PRESUMIDO', 'SIMPLES_NACIONAL']),
  specialSituation: z.string().trim().min(1).max(80).optional(),
  ...periodFields,
  accountSearch: z.string().trim().max(240).optional(),
  accountClass: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE', 'COMPENSATION', 'OTHER']).optional(),
  coverage: z.enum(['MAPPED', 'NOT_APPLICABLE', 'PENDING']).optional(),
  centerCode: z.string().trim().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).max(1000000).optional(),
});

export const criarRascunhoReferencialSchema = z.object({
  calendarYear: z.number().int().min(1900).max(2200),
  taxRegime: z.enum(['LUCRO_PRESUMIDO', 'SIMPLES_NACIONAL']),
  specialSituation: z.string().trim().min(1).max(80).nullable(),
  packageId: z.string().trim().min(1).max(120),
  ...periodFields,
}).strict().superRefine((input, ctx) => {
  const dates = [input.periodStart, input.periodEnd, input.eventDate];
  if (input.specialSituation === null
    ? dates.some((value) => value !== null && value !== undefined)
    : dates.some((value) => value === null || value === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['periodStart'], message: 'Informe o período e a data do evento somente para uma situação especial.' });
  }
});

export const atualizarDecisoesReferencialSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  decisions: z.array(z.object({
    accountCode: z.string().trim().min(1).max(120),
    centerCode: z.string().trim().min(1).max(120).nullable(),
    kind: z.enum(['MAPPED', 'NOT_APPLICABLE']),
    referenceCode: z.string().trim().min(1).max(120).nullable(),
    reason: z.string().trim().max(1000).nullable(),
  }).strict()).max(10000),
}).strict();

export const publicarReferencialSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
}).strict();

export const previaCsvReferencialSchema = z.object({
  expectedRevision: z.coerce.number().int().nonnegative(),
}).strict();

export const confirmarCsvReferencialSchema = z.object({
  previewId: z.uuid(),
  fileHash: z.string().regex(/^[0-9a-f]{64}$/u),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
