export const PAGE_SIZE = 20;

export function getNextPageParam(lastPage: unknown[], pages: unknown[][]) {
  return lastPage.length === PAGE_SIZE ? pages.length + 1 : undefined;
}

export function flattenPages<T extends { id: string }>(pages: T[][]): T[] {
  const seen = new Set<string>();
  return pages.flat().filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
