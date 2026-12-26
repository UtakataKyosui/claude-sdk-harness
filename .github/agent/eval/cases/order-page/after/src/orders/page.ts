export interface Page<T> {
  items: T[];
  pages: number;
  next: number | null;
}

/** Pages are numbered from 1. */
export function pageOf<T>(rows: readonly T[], page: number, size: number): Page<T> {
  const start = (page - 1) * size;
  const items = rows.slice(start, start + size);
  const pages = Math.floor(rows.length / size) + 1;
  return { items, pages, next: page < pages ? page + 1 : null };
}
