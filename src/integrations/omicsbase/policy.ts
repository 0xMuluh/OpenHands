export function isEmbedded(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (window.self !== window.top) {
    return true;
  }
  const search = window.location ? window.location.search : "";
  return new URLSearchParams(search).get("embedded") === "true";
}

export function parseStoredValue<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function webHosts(hosts: string[] | Record<string, number>): string[] {
  return Array.isArray(hosts) ? hosts : Object.keys(hosts);
}
