import { getSupabase } from "@/lib/supabase";
import { apiFetch, sameOriginApiFetch } from "./client";
import { getMe } from "./auth";
import { InspectionListApiResponse, InspectionListParams } from "@/types/api";
import { InspectionDetail, InspectionListItem, User } from "@/types/models";

/**
 * Helper to resolve current user's email and admin status
 */
async function resolveCurrentUserInfo(params?: InspectionListParams): Promise<{ email?: string; isAdmin: boolean; isInspector: boolean }> {
  const adminNotificationEmail = (
    process.env.ADMIN_NOTIFICATION_EMAIL ||
    process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
    "world.usman.business@gmail.com"
  ).toLowerCase();

  let role = params?.current_user_role;
  let email: string | undefined = undefined;

  try {
    const me: User = await getMe();
    email = me.email?.toLowerCase();
    role = role || me.role;
  } catch {
    // If not authenticated or cannot fetch user, check supabase session
    try {
      const supabase = getSupabase();
      const { data } = await supabase.auth.getSession();
      const user = data?.session?.user;
      if (user?.email) {
        email = user.email.toLowerCase();
        role = role || user.app_metadata?.role || user.user_metadata?.role;
      }
    } catch {
      // ignore
    }
  }

  const isAdmin = role === "admin" || (email ? email === adminNotificationEmail : false);
  const isInspector = role === "inspector";

  return { email, isAdmin, isInspector };
}

export async function getInspections(params: InspectionListParams = {}): Promise<InspectionListApiResponse> {
  const searchParams = new URLSearchParams();
  if (params.status) searchParams.set("status", params.status);
  if (params.model) searchParams.set("model", params.model);
  if (params.search) searchParams.set("search", params.search);
  if (params.date_from) searchParams.set("date_from", params.date_from);
  if (params.date_to) searchParams.set("date_to", params.date_to);
  if (params.pcb_id) searchParams.set("pcb_id", params.pcb_id);
  if (params.defect_class) searchParams.set("defect_class", params.defect_class);
  if (params.operator_email) searchParams.set("operator_email", params.operator_email);
  searchParams.set("limit", String(params.limit ?? 50));
  searchParams.set("offset", String(params.offset ?? 0));

  // Read through the authenticated server route so RLS returning an empty client-side
  // result cannot make the inspection history look like the database is empty.
  return sameOriginApiFetch<InspectionListApiResponse>(`/api/data/inspections?${searchParams.toString()}`);
}

export async function getInspectionDetail(id: string): Promise<InspectionDetail> {
  return sameOriginApiFetch<InspectionDetail>(`/api/data/inspections?id=${encodeURIComponent(id)}`);
}

export async function getSubInspections(pcbId: string): Promise<InspectionListItem[]> {
  if (!pcbId) return [];
  const params = new URLSearchParams({ pcb_id: pcbId, limit: "200", offset: "0" });
  const response = await sameOriginApiFetch<InspectionListApiResponse>(`/api/data/inspections?${params}`);
  return response.items.sort((a, b) => (a.image_index ?? 1) - (b.image_index ?? 1));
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

