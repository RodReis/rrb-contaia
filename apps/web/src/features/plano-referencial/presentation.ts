type ReferenceDecisionView = Readonly<{
  accountCode: string;
  centerCode: string | null;
  kind: 'MAPPED' | 'NOT_APPLICABLE';
  referenceCode: string | null;
  reason: string | null;
}>;
type ReferenceComparison = Readonly<{
  accountCode: string;
  centerCode: string | null;
  before: ReferenceDecisionView | null;
  after: ReferenceDecisionView | null;
  change: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
}>;

export const formatReferenceInstant = (value: string): string =>
  new Intl.DateTimeFormat('pt-BR', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    timeZone: 'America/Sao_Paulo', timeZoneName: 'short',
  }).format(new Date(value));

export const compareReferenceDecisions = (
  before: readonly ReferenceDecisionView[], after: readonly ReferenceDecisionView[],
): readonly ReferenceComparison[] => {
  const key = (entry: ReferenceDecisionView): string => `${entry.accountCode}\u0000${entry.centerCode ?? ''}`;
  const previous = new Map(before.map((entry) => [key(entry), entry]));
  const current = new Map(after.map((entry) => [key(entry), entry]));
  return [...new Set([...previous.keys(), ...current.keys()])].sort().map((id) => {
    const oldEntry = previous.get(id) ?? null;
    const newEntry = current.get(id) ?? null;
    const entry = newEntry ?? oldEntry;
    if (entry === null) throw new Error('REFERENCE_COMPARISON_ENTRY_MISSING');
    const change = oldEntry === null ? 'ADDED' : newEntry === null ? 'REMOVED'
      : oldEntry.kind === newEntry.kind && oldEntry.referenceCode === newEntry.referenceCode
        && oldEntry.reason === newEntry.reason ? 'UNCHANGED' : 'CHANGED';
    return { accountCode: entry.accountCode, centerCode: entry.centerCode, before: oldEntry, after: newEntry, change };
  });
};
