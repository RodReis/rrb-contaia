import { describe, expect, it } from 'vitest';
import { compareReferenceDecisions, formatReferenceInstant } from './presentation';

describe('apresentação do plano referencial — SPEC-047', () => {
  it('formata a auditoria em São Paulo sem combinar opções incompatíveis do Intl', () => {
    expect(() => formatReferenceInstant('2026-12-31T02:30:00Z')).not.toThrow();
    expect(formatReferenceInstant('2026-12-31T02:30:00Z')).toContain('30/12/2026');
    expect(formatReferenceInstant('2026-12-31T02:30:00Z')).toContain('23:30:00');
  });

  it('compara base e exceções por identidade, incluindo justificativas e remoções', () => {
    const base = { accountCode: '1.1', centerCode: null, kind: 'MAPPED' as const,
      referenceCode: '1.01', reason: null };
    const exception = { ...base, centerCode: 'NORTE' };
    const current = { ...base, kind: 'NOT_APPLICABLE' as const, referenceCode: null, reason: 'Sem correspondência.' };
    const added = { ...base, accountCode: '2.1' };
    expect(compareReferenceDecisions([exception, base], [added, current])).toEqual([
      { accountCode: '1.1', centerCode: null, before: base, after: current, change: 'CHANGED' },
      { accountCode: '1.1', centerCode: 'NORTE', before: exception, after: null, change: 'REMOVED' },
      { accountCode: '2.1', centerCode: null, before: null, after: added, change: 'ADDED' },
    ]);
    expect(compareReferenceDecisions([base, exception], [exception, base])
      .every((row) => row.change === 'UNCHANGED')).toBe(true);
  });
});
