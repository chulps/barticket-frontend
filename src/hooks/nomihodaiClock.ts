import type { NomihodaiTimer } from "../types/Ticket";

export function nextNomihodaiBoundary(timer: NomihodaiTimer): number {
  return timer.started_at_ms + (timer.base_minutes + timer.extension_count * timer.extension_minutes) * 60_000;
}
