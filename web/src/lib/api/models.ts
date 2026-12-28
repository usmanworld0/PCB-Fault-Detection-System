import { getSupabase } from "@/lib/supabase";
import { apiFetch } from "./client";
import { ModelMetric } from "@/types/models";
import catalog from "@/lib/constants/model-catalog.json";

export async function getModels(): Promise<ModelMetric[]> {
  let registered: ModelMetric[] = [];
  try {
    const { data, error } = await getSupabase().from("models").select("*").order("map50", { ascending: false });
    if (error) throw error;
    registered = data || [];
  } catch {
    try { registered = await apiFetch<ModelMetric[]>("/models"); } catch { /* Use the exported checkpoint metrics when offline. */ }
  }
  return catalog.map((entry) => {
    const stored = registered.find((model) => model.name === entry.name);
    return { ...entry, cpu_ms: entry.cpu_ms ?? undefined, id: stored?.id || entry.id, uploaded_at: stored?.uploaded_at || "" };
  }).sort((a, b) => (b.map50 ?? 0) - (a.map50 ?? 0));
}
