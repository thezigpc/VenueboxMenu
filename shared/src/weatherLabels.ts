// Hour and day labels for the forecast (times are already in the venue's zone).

/** "5 PM" from "2026-11-11T17:00". */
export function hourLabel(local: string): string {
  const h = Number(local.slice(11, 13));
  if (!Number.isFinite(h)) return local;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "Thu" (or "Thursday") from "2026-11-12". */
export function dayLabel(date: string, short = true): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (short ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"])[day];
}
