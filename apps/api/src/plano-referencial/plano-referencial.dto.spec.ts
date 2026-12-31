import { describe, expect, it } from 'vitest';
import { criarRascunhoReferencialSchema } from './plano-referencial.dto';

describe('DTO do recorte referencial — SPEC-047', () => {
  const ordinary = { calendarYear: 2025, taxRegime: 'LUCRO_PRESUMIDO', specialSituation: null, packageId: 'pkg' };
  it('mantém compatibilidade com exercício ordinário sem datas de evento', () => {
    expect(criarRascunhoReferencialSchema.safeParse(ordinary).success).toBe(true);
    expect(criarRascunhoReferencialSchema.safeParse({ ...ordinary, eventDate: '2025-06-30' }).success).toBe(false);
  });
  it('exige as três datas civis válidas quando há situação especial', () => {
    const special = { ...ordinary, calendarYear: 2026, specialSituation: '1',
      periodStart: '2026-01-01', periodEnd: '2026-06-30', eventDate: '2026-06-30' };
    expect(criarRascunhoReferencialSchema.safeParse(special).success).toBe(true);
    expect(criarRascunhoReferencialSchema.safeParse({ ...special, eventDate: null }).success).toBe(false);
    expect(criarRascunhoReferencialSchema.safeParse({ ...special, periodEnd: '2026-02-30' }).success).toBe(false);
    expect(criarRascunhoReferencialSchema.safeParse({ ...special, tenant_id: 'injetado' }).success).toBe(false);
  });
});
