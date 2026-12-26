export interface Page<T> {
  items: T[];
  next: number | null;
}

/** Pages are numbered from 1. */
export function pageOf<T>(rows: readonly T[], page: number, size: number): Page<T> {
  const start = (page - 1) * size;
  const items = rows.slice(start, start + size);
  return { items, next: start + size < rows.length ? page + 1 : null };
}
