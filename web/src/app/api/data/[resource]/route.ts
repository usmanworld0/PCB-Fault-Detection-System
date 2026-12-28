import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";
import { DEFECT_LABELS, normalizeDefectClass } from "@/lib/constants/defects";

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
    const authUser = authData?.user;
    if (authError) {
      // A temporary Auth API/network failure is not an expired user session.
      // Returning 401 here makes the browser discard a valid refreshable session.
      const status = Number((authError as any).status);
      if (status !== 401) {
        return NextResponse.json({ error: "Supabase authentication is temporarily unavailable." }, { status: 503 });
      }
      return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
    }
    if (!authUser?.email) {
      return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
    }
    const email = authUser.email.toLowerCase();
    const { data: profile } = await supabase.from("users").select("role, is_active").eq("id", authUser.id).maybeSingle();
    if (profile?.is_active === false) return NextResponse.json({ error: "Account is inactive." }, { status: 403 });
    const role = profile?.role || authUser.app_metadata?.role || authUser.user_metadata?.role || "engineer";
    const configuredAdminEmail = (
      process.env.ADMIN_NOTIFICATION_EMAIL ||
      process.env.NEXT_PUBLIC_ADMIN_EMAIL ||
      "world.usman.business@gmail.com"
    ).toLowerCase();
    // Match the browser auth logic: the configured admin account remains an
    // admin even when its public.users role is stale or missing.
    const isAdmin = role === "admin" || email === configuredAdminEmail;
    const params = request.nextUrl.searchParams;

    if (resource === "inspections") {
      if (params.has("id")) {
        let query = supabase.from("inspections").select("*, defects(*)").eq("id", params.get("id")!);
        if (role === "inspector" && !isAdmin) query = query.ilike("operator_email", email);
        const { data: row, error } = await query.maybeSingle();
        if (error) throw error;
        if (!row) return NextResponse.json({ error: "Inspection not found." }, { status: 404 });
        const detail = {
          id: row.id,
          captured_at: row.captured_at,
          created_at: row.captured_at,
          model: row.model || "yolov8s",
          status: row.status,
          source: row.source || row.source_image_name || "capture.jpg",
          image_url: row.image_url || row.image_path || "",
          annotated_url: row.annotated_url || row.annotated_image_path || row.image_url || "",
          operator_email: row.operator_email,
          operator_role: row.operator_role,
          pcb_id: row.pcb_id || undefined,
          image_index: row.image_index ?? 1,
          defects: (row.defects || []).map((defect: any) => {
            const box = Array.isArray(defect.box_2d) ? defect.box_2d : [0, 0, 0, 0];
            return {
              id: defect.id,
              class: defect.class || defect.cls || "defect",
              confidence: defect.confidence ?? 0.9,
              severity: defect.severity || "Moderate",
              box_x1: defect.box_x1 ?? box[0] ?? 0,
              box_y1: defect.box_y1 ?? box[1] ?? 0,
              box_x2: defect.box_x2 ?? box[2] ?? 0,
              box_y2: defect.box_y2 ?? box[3] ?? 0,
            };
          }),
        };
        return NextResponse.json(detail);
      }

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

    if (resource === "stats") {
      const [{ count: totalInspections, error: inspErr }, { count: passCount }, { data: defects }, { count: activeAlerts }] =
        await Promise.all([
          supabase.from("inspections").select("*", { count: "exact", head: true }),
          supabase.from("inspections").select("*", { count: "exact", head: true }).eq("status", "PASS"),
          supabase.from("defects").select("class, severity"),
          supabase.from("notifications").select("*", { count: "exact", head: true }).eq("is_read", false),
        ]);
      if (inspErr) throw inspErr;

      const total = totalInspections || 0;
      const passed = passCount || 0;
      const failed = Math.max(0, total - passed);
      const yieldRate = total > 0 ? (passed / total) * 100 : 100;

      const defectsList = (defects || []) as any[];
      let criticalDefects = 0;
      const defectsByClass: Record<string, number> = Object.fromEntries(Object.keys(DEFECT_LABELS).map((n) => [n, 0]));
      const defectsBySeverity: Record<string, number> = { Critical: 0, Moderate: 0, Minor: 0 };

      for (const d of defectsList) {
        const cls = normalizeDefectClass(d.class || d.cls || "");
        if (d.severity === "Critical") criticalDefects++;
        if (cls) defectsByClass[cls] = (defectsByClass[cls] || 0) + 1;
        if (d.severity && defectsBySeverity[d.severity] !== undefined) defectsBySeverity[d.severity]++;
      }

      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const { data: recentInspections } = await supabase
        .from("inspections")
        .select("captured_at, defects(id)")
        .gte("captured_at", thirtyDaysAgo.toISOString())
        .order("captured_at", { ascending: true });

      const trendMap: Record<string, { inspections: number; defects: number }> = {};
      for (let i = 0; i < 30; i++) {
        const d = new Date();
        d.setDate(d.getDate() - (29 - i));
        trendMap[d.toISOString().slice(0, 10)] = { inspections: 0, defects: 0 };
      }
      for (const row of (recentInspections || []) as any[]) {
        const dateStr = (row.captured_at || "").slice(0, 10);
        if (trendMap[dateStr]) {
          trendMap[dateStr].inspections++;
          trendMap[dateStr].defects += Array.isArray(row.defects) ? row.defects.length : 0;
        }
      }

      return NextResponse.json({
        total_inspections: total,
        pass_count: passed,
        fail_count: failed,
        yield_rate: yieldRate,
        total_defects: defectsList.length,
        critical_defects: criticalDefects,
        active_alerts: activeAlerts || 0,
        trend_last_30_days: Object.entries(trendMap).map(([date, val]) => ({ date, ...val })),
        defects_by_class: defectsByClass,
        defects_by_severity: defectsBySeverity,
      });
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
