import { sameOriginApiFetch } from "./client";
import { Stats } from "@/types/models";

export async function getStats(): Promise<Stats> {
  // Use the same authenticated server query as the history and archive pages.
  // Returning zeros after an RLS-filtered browser response hid database failures.
  return sameOriginApiFetch<Stats>("/api/data/stats");
}
