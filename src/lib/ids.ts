import { uuidv7 } from "uuidv7";

/** New UUIDv7 primary key (time-ordered). */
export function newId(): string {
  return uuidv7();
}
