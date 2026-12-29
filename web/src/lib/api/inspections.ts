import { getSupabase } from "@/lib/supabase";
import { apiFetch, sameOriginApiFetch } from "./client";
import { InspectionListApiResponse, InspectionListParams } from "@/types/api";
import { InspectionDetail, InspectionListItem } from "@/types/models";

// Lists, details, and PCB frames share the same authenticated Supabase route.
export async function getInspections(
  params: InspectionListParams = {},
  signal?: AbortSignal,
): Promise<InspectionListApiResponse> {
  const query = new URLSearchParams();
  for (const key of ["status", "model", "search", "date_from", "date_to", "pcb_id", "defect_class", "operator_email"] as const) {
    if (params[key]?.trim()) query.set(key, params[key]!.trim());
  }
  query.set("limit", String(params.limit ?? 50));
  query.set("offset", String(params.offset ?? 0));
  return sameOriginApiFetch<InspectionListApiResponse>(`/api/data/inspections?${query}`, { signal });
}

export async function getInspectionDetail(id: string, signal?: AbortSignal): Promise<InspectionDetail> {
  return sameOriginApiFetch<InspectionDetail>(`/api/data/inspections?id=${encodeURIComponent(id)}`, { signal });
}

export async function getSubInspections(pcbId: string, signal?: AbortSignal): Promise<InspectionListItem[]> {
  if (!pcbId) return [];
  const items: InspectionListItem[] = [];
  let total: number;
  do {
    const page = await getInspections({ pcb_id: pcbId, limit: 200, offset: items.length }, signal);
    items.push(...page.items);
    total = page.total;
    if (page.items.length === 0) break;
  } while (items.length < total);
  return items.sort((a, b) => (a.image_index ?? 1) - (b.image_index ?? 1));
}

export async function deleteInspection(id: string): Promise<void> {
  try {
    const supabase = getSupabase();
    // 1. Delete associated defects
    await supabase.from("defects").delete().eq("inspection_id", id);
    // 2. Delete inspection record
    const { error } = await supabase.from("inspections").delete().eq("id", id);
    if (error) throw error;
  } catch (err: any) {
    if (err && err.message && !err.message.includes("fetch")) {
      throw err;
    }
    return apiFetch<void>(`/inspections/${id}`, {
      method: "DELETE",
    });
  }
}

export async function deletePcbInspections(pcbId: string): Promise<void> {
  if (!pcbId) return;
  try {
    const supabase = getSupabase();
    // Find all inspections for this PCB ID
    const { data: list } = await supabase
      .from("inspections")
      .select("id")
      .eq("pcb_id", pcbId);

    const ids = (list || []).map((x: any) => x.id);
    if (ids.length > 0) {
      await supabase.from("defects").delete().in("inspection_id", ids);
    }
    const { error } = await supabase.from("inspections").delete().eq("pcb_id", pcbId);
    if (error) throw error;
  } catch (err: any) {
    if (err && err.message && !err.message.includes("fetch")) {
      throw err;
    }
    return apiFetch<void>(`/inspections?pcb_id=${encodeURIComponent(pcbId)}`, {
      method: "DELETE",
    });
  }
}

