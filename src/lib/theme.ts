export type Theme = "light" | "dark";
export const THEME_COOKIE = "bizos_theme";
export const THEME_MAX_AGE = 60 * 60 * 24 * 365;

/** Anything other than "dark" is light (cookie values are untrusted input). */
export function parseTheme(value: string | undefined): Theme {
  return value === "dark" ? "dark" : "light";
}
