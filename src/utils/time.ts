function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** ISO 8601 with the local UTC offset, e.g. 2026-10-07T10:30:00+07:00. */
export function toLocalIso(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** Human readable local time, e.g. 2026-10-07 10:30:00. */
export function toDisplayTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** Converts a unix timestamp in seconds to local ISO, or null when implausible. */
export function unixSecondsToIso(seconds: number): string | null {
  // Facebook launched in 2004; anything outside 2004..(now + 1 day) is not a post time.
  const min = Date.UTC(2004, 0, 1) / 1000;
  const max = Date.now() / 1000 + 86_400;
  if (!Number.isFinite(seconds) || seconds < min || seconds > max) return null;
  return toLocalIso(new Date(seconds * 1000));
}
