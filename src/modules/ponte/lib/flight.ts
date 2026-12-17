/** One bridge flight per leaf: a second `@side` in the same tab while one is
 * in progress is refused with a notice (parallel leaves are independent). */
const flights = new Set<number>();

export function startFlight(leafId: number): boolean {
  if (flights.has(leafId)) return false;
  flights.add(leafId);
  return true;
}

export function endFlight(leafId: number): void {
  flights.delete(leafId);
}

export function hasFlight(leafId: number): boolean {
  return flights.has(leafId);
}
