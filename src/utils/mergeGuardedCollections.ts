type Row = Record<string, unknown>;
function same(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') return Object.fromEntries(
      Object.entries(value as Row).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, normalize(entry)])
    );
    return value;
  };
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

/** Reapply confirmed local row changes while retaining independently changed rows/fields. */
export function mergeGuardedCollection(base: unknown, local: unknown, remote: unknown, key: 'no' | 'id'): Row[] | null {
  if (!Array.isArray(base) || !Array.isArray(local) || !Array.isArray(remote)) return null;
  const indexed = (rows: unknown[]) => {
    const map = new Map<string, Row>();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
      const value = row as Row;
      const id = typeof value[key] === 'string' ? String(value[key]).trim() : '';
      if (!id || map.has(id)) return null;
      map.set(id, value);
    }
    return map;
  };
  const b = indexed(base), l = indexed(local), r = indexed(remote);
  if (!b || !l || !r) return null;
  // Simultaneous removal of an old ID plus new IDs on both sides can represent
  // two incompatible renames. Do not guess which new row is the old one.
  const bothRemoved = [...b.keys()].some((id) => !l.has(id) && !r.has(id));
  const localAdded = [...l.keys()].some((id) => !b.has(id));
  const remoteAdded = [...r.keys()].some((id) => !b.has(id));
  if (bothRemoved && localAdded && remoteAdded) return null;
  const result = new Map<string, Row>();
  const keys = new Set([...b.keys(), ...l.keys(), ...r.keys()]);
  for (const id of keys) {
    const before = b.get(id), mine = l.get(id), theirs = r.get(id);
    if (!before) {
      // Concurrent additions with the same key can be two different rows.
      // A broad overwrite confirmation must not silently collapse them.
      if (mine && theirs && !same(mine, theirs)) return null;
      if (mine || theirs) result.set(id, mine ?? theirs!);
      continue;
    }
    if (!mine) continue; // local deletion was explicitly confirmed
    if (!theirs) {
      if (!same(before, mine)) result.set(id, mine); // explicitly restore the edited row
      continue;
    }
    const row: Row = {};
    for (const field of new Set([...Object.keys(before), ...Object.keys(mine), ...Object.keys(theirs)])) {
      const value = same(before[field], mine[field]) ? theirs[field] : mine[field];
      if (value !== undefined) row[field] = value;
    }
    result.set(id, row);
  }
  const order = [...r.keys(), ...l.keys(), ...b.keys()];
  return [...new Set(order)].flatMap((id) => result.has(id) ? [result.get(id)!] : []);
}
