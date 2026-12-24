import type { Scope } from "../tenancy/context";

const order: readonly Scope[] = ["own", "department", "branch", "all"];

/** The wider of two data scopes; order is own < department < branch < all. */
export function widestScope(a: Scope, b: Scope): Scope {
  return order.indexOf(a) >= order.indexOf(b) ? a : b;
}
