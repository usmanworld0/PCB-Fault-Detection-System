import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";
import { normalizeDefectClass } from "@/lib/constants/defects";

export const dynamic = "force-dynamic";

async function handleData(request: NextRequest, bearer: string | null) {
  const resource = request.nextUrl.pathname.split("/").pop();
  if (!bearer) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  if (!process.env.SUPABASE_SERVICE_KEY) {
    return NextResponse.json({ error: "SUPABASE_SERVICE_KEY is not configured on the web server." }, { status: 503 });
  }

  try {
    const supabase = getSupabaseServer();
    const { data: authData, error: authError } = await supabase.auth.getUser(bearer);
    const authUser = authData.user;
    if (authError || !authUser?.email) {
      return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
    }
    const email = authUser.email.toLowerCase();
    const { data: profile } = await supabase.from("users").select("role, is_active").eq("id", authUser.id).maybeSingle();
    if (profile?.is_active === false) return NextResponse.json({ error: "Account is inactive." }, { status: 403 });
    const role = profile?.role || authUser.app_metadata?.role || authUser.user_metadata?.role || "engineer";
    const isAdmin = role === "admin";
    const params = request.nextUrl.searchParams;

    if (resource === "inspections") {
      let query = supabase.from("inspections").select("*, defects(*)", { count: "exact" });
      if (role === "inspector" && !isAdmin) query = query.ilike("operator_email", email);
      if (params.has("operator_email")) query = query.ilike("operator_email", params.get("operator_email")!);
      if (params.has("status")) query = query.eq("status", params.get("status")!);
      if (params.has("model")) query = query.eq("model", params.get("model")!);
      if (params.has("date_from")) query = query.gte("captured_at", params.get("date_from")!);
      if (params.has("date_to")) query = query.lte("captured_at", params.get("date_to")!);
      if (params.has("pcb_id")) query = query.eq("pcb_id", params.get("pcb_id")!);
      if (params.has("search")) {
        const term = params.get("search")!.replace(/[(),]/g, " ").trim();
        query = query.or(`source.ilike.%${term}%,model.ilike.%${term}%,pcb_id.ilike.%${term}%`);
      }
      const limit = Math.min(200, Math.max(1, Number(params.get("limit") || 20)));
      const offset = Math.max(0, Number(params.get("offset") || 0));
      const { data, count, error } = await query.order("captured_at", { ascending: false }).range(offset, offset + limit - 1);
      if (error) throw error;
      let rows = (data || []).map((row: any) => ({
        id: row.id,
        captured_at: row.captured_at,
        model: row.model || "yolov8s",
        status: row.status,
        defect_count: Array.isArray(row.defects) ? row.defects.length : (row.defect_count ?? 0),
        image_url: row.image_url || row.image_path || "",
        annotated_url: row.annotated_url || row.annotated_image_path || row.image_url || "",
        source: row.source || row.source_image_name || "capture.jpg",
        operator_email: row.operator_email,
        operator_role: row.operator_role,
        pcb_id: row.pcb_id || undefined,
        image_index: row.image_index ?? 1,
      }));
      if (params.has("defect_class")) {
        const cls = normalizeDefectClass(params.get("defect_class")!);
        rows = rows.filter((row: any, index: number) => (data?.[index]?.defects || []).some((d: any) =>
          normalizeDefectClass(d.class || d.cls || "") === cls));
      }
      return NextResponse.json({ items: rows, total: count ?? rows.length });
    }

    if (resource === "reports") {
      let query = supabase.from("reports").select("*");
      if (!isAdmin) query = query.ilike("created_by_email", email);
      const { data, error } = await query.order("created_at", { ascending: false });
      if (error) throw error;
      return NextResponse.json(data || []);
    }

    if (resource === "notifications") {
      let query = supabase.from("notifications").select("*").order("created_at", { ascending: false });
      if (params.get("unread_only") === "true") query = query.eq("is_read", false);
      const { data, error } = await query;
      if (error) throw error;
      const items = data || [];
      return NextResponse.json({ items, total: items.length, unread_count: items.filter((n: any) => !n.is_read).length });
    }

    return NextResponse.json({ error: "Unknown data resource." }, { status: 404 });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Could not load data from Supabase." }, { status: 502 });
  }
}

export async function GET(request: NextRequest) {
  return handleData(request, request.headers.get("x-session-token"));
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    return handleData(request, typeof body.session_token === "string" ? body.session_token : null);
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
}
