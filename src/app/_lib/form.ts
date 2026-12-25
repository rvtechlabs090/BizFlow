/** Reads a string field from FormData (never a File), bounded in length. Missing -> "". */
export function formString(fd: FormData, key: string, max = 1024): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.slice(0, max) : "";
}

/** First value of a (possibly repeated) search param. */
export function firstParam(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
