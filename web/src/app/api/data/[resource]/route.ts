import { NextRequest, NextResponse } from "next/server";
import { getSupabaseForToken } from "@/lib/supabaseServer";
import { MAX_SUPABASE_ACCESS_TOKEN_LENGTH } from "@/lib/auth/tokenSize";
import { findInspection, InspectionQueryError, listInspections } from "@/lib/server/inspectionRepository";
import { DEFECT_LABELS, normalizeDefectClass } from "@/lib/constants/defects";

export const dynamic = "force-dynamic";

async function handleData(request: NextRequest, bearer: string | null) {
  const resource = request.nextUrl.pathname.split("/").pop();
  if (!bearer) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  if (bearer.length > MAX_SUPABASE_ACCESS_TOKEN_LENGTH) {
    return NextResponse.json({
      error: "Your Supabase session is too large to load records. Contact an administrator to check your account metadata.",
    }, { status: 431 });
  }

  try {
    const supabase = getSupabaseForToken(bearer);
    const { data: authData, error: authError } = await supabase.auth.getUser(bearer);
    const authUser = authData?.user;
    if (authError) {
      // A temporary Auth API/network failure is not an expired user session.
      // Returning 401 here makes the browser discard a valid refreshable session.
      const status = Number((authError as any).status);
      if (![400, 401, 403].includes(status)) {
        return NextResponse.json({ error: "Supabase authentication is temporarily unavailable." }, { status: 503 });
      }
      return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
    }
    if (!authUser?.email) {
      return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
    }
    const email = authUser.email.toLowerCase();
    const { data: profile, error: profileError } = await supabase.from("users").select("role, is_active").eq("email", email).maybeSingle();
    if (profileError) throw profileError;
    if (profile?.is_active === false) return NextResponse.json({ error: "Account is inactive." }, { status: 403 });
    const role = profile?.role || authUser.app_metadata?.role || "viewer";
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
      const operatorEmail = role === "inspector" && !isAdmin ? email : undefined;
      const id = params.get("id");
      const result = params.has("id")
        ? await findInspection(supabase, id || "", operatorEmail)
        : await listInspections(supabase, params, operatorEmail);
      return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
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
    if (error instanceof InspectionQueryError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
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
