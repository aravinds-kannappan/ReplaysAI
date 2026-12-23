export function easternDate(date: Date) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

export function shiftMonth(month: string, delta: number) {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function refreshInterval(period: string, today: string) {
  return today.startsWith(period) ? 30_000 : false;
}

export function monthsFrom(today: string) {
  return Array.from({ length: 121 }, (_, i) => shiftMonth(today.slice(0, 7), -i));
}
