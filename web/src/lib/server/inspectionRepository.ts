import type { SupabaseClient } from "@supabase/supabase-js";
import type { InspectionListApiResponse } from "@/types/api";
import type { Defect, InspectionDetail, InspectionListItem } from "@/types/models";
import { DEFECT_LABELS, normalizeDefectClass } from "@/lib/constants/defects";

type Row = Record<string, any>;

export class InspectionQueryError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

function pageNumber(params: URLSearchParams, key: string, fallback: number, min: number, max: number) {
  const raw = params.get(key);
  const value = raw === null ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new InspectionQueryError(`${key} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function toInspectionItem(row: Row): InspectionListItem {
  return {
    id: String(row.id),
    captured_at: row.captured_at || row.created_at,
    model: row.model || "Unknown",
    status: row.status,
    defect_count: Array.isArray(row.defects) ? row.defects.length : (row.defect_count ?? 0),
    image_url: row.image_url || row.image_path || "",
    annotated_url: row.annotated_url || row.annotated_image_path || row.image_url || row.image_path || "",
    source: row.source || row.source_image_name || "",
    operator_email: row.operator_email || undefined,
    operator_role: row.operator_role || undefined,
    pcb_id: row.pcb_id || undefined,
    image_index: row.image_index ?? 1,
  };
}

export function toInspectionDetail(row: Row): InspectionDetail {
  const item = toInspectionItem(row);
  return {
    ...item,
    source: item.source || "",
    annotated_url: item.annotated_url || "",
    local_id: row.local_id ?? undefined,
    created_at: row.created_at || row.captured_at,
    defects: (row.defects || []).map((defect: Row): Defect => {
      const box = defect.box_2d || defect.box || [0, 0, 0, 0];
      return {
        id: String(defect.id),
        class: normalizeDefectClass(defect.class || defect.cls || "defect"),
        confidence: defect.confidence ?? 0,
        severity: defect.severity || "Moderate",
        box_x1: defect.box_x1 ?? box[0] ?? 0,
        box_y1: defect.box_y1 ?? box[1] ?? 0,
        box_x2: defect.box_x2 ?? box[2] ?? 0,
        box_y2: defect.box_y2 ?? box[3] ?? 0,
      };
    }),
  };
}

function defectClassNames(value: string): string[] {
  const canonical = normalizeDefectClass(value);
  if (!DEFECT_LABELS[canonical]) throw new InspectionQueryError("Unknown defect category.");
  const names = [canonical, DEFECT_LABELS[canonical], "pinhole", "missing holes", "spurious copper",
    "conductor foreign object", "base material foreign object"];
  return Array.from(new Set(names.filter((name) => name && normalizeDefectClass(name) === canonical)
    .flatMap((name) => [name, name.replace(/ /g, "_"), name.replace(/_/g, " ")])
    .map((name) => name.toLowerCase())));
}

/** All filters run in PostgREST before count/range, including defect category. */
export async function listInspections(
  supabase: SupabaseClient,
  params: URLSearchParams,
  operatorEmail?: string,
): Promise<InspectionListApiResponse> {
  const limit = pageNumber(params, "limit", 50, 1, 200);
  const offset = pageNumber(params, "offset", 0, 0, Number.MAX_SAFE_INTEGER - limit);
  const defectClass = params.get("defect_class")?.trim();
  const select = defectClass
    ? "*, defects(*), matching_defects:defects!inner(class)"
    : "*, defects(*)";
  let query = supabase.from("inspections").select(select, { count: "exact" });
  if (operatorEmail) query = query.eq("operator_email", operatorEmail);
  for (const column of ["status", "model", "pcb_id", "operator_email"] as const) {
    const value = params.get(column)?.trim();
    if (value) query = query.eq(column, value);
  }
  for (const [key, operator] of [["date_from", "gte"], ["date_to", "lte"]] as const) {
    const value = params.get(key);
    if (!value) continue;
    if (!Number.isFinite(Date.parse(value))) throw new InspectionQueryError(`${key} must be a valid date.`);
    const date = new Date(value);
    if (key === "date_to" && /^\d{4}-\d{2}-\d{2}$/.test(value)) date.setUTCHours(23, 59, 59, 999);
    query = query[operator]("captured_at", date.toISOString());
  }
  const term = params.get("search")?.replace(/[(),"\\%*]/g, " ").trim();
  if (term) {
    const pattern = term.replace(/_/g, "\\_");
    const filters = ["source", "model", "pcb_id"].map((column) => `${column}.ilike.%${pattern}%`);
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(term)) {
      filters.push(`id.eq.${term}`);
    }
    query = query.or(filters.join(","));
  }
  if (defectClass) {
    const names = defectClassNames(defectClass);
    query = query.or(names.map((name) => `class.ilike.${name}`).join(","), { referencedTable: "matching_defects" });
  }
  const { data, count, error } = await query
    .order("captured_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) throw error;
  return { items: (data || []).map(toInspectionItem), total: count ?? 0 };
}

export async function findInspection(supabase: SupabaseClient, id: string, operatorEmail?: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new InspectionQueryError("Invalid inspection ID.");
  }
  let query = supabase.from("inspections").select("*, defects(*)").eq("id", id);
  if (operatorEmail) query = query.eq("operator_email", operatorEmail);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) throw new InspectionQueryError("Inspection not found.", 404);
  return toInspectionDetail(data);
}
