/** Canonical form of an email for lookup/uniqueness: trimmed, NFKC-normalized, lowercased. */
export function normalizeEmail(raw: string): string {
  return raw.trim().normalize("NFKC").toLowerCase();
}
