import { getSupabase } from "@/lib/supabase";
import { apiFetch, sameOriginApiFetch } from "./client";
import { DEFECT_LABELS, normalizeDefectClass } from "@/lib/constants/defects";
import { Stats, TrendItem } from "@/types/models";

export async function getStats(): Promise<Stats> {
  try {
    const supabase = getSupabase();

    // 1. Total Inspections & Status Counts
    const { count: totalInspections, error: inspErr } = await supabase
      .from("inspections")
      .select("*", { count: "exact", head: true });
    if (inspErr) throw inspErr;

    const { count: passCount } = await supabase
      .from("inspections")
      .select("*", { count: "exact", head: true })
      .eq("status", "PASS");

    const total = totalInspections || 0;
    const passed = passCount || 0;
    const failed = Math.max(0, total - passed);
    const yieldRate = total > 0 ? (passed / total) * 100 : 100;

    // 2. Defects Aggregation
    const { data: defects } = await supabase
      .from("defects")
      .select("class, severity");

    const defectsList = defects || [];
    const totalDefects = defectsList.length;
    let criticalDefects = 0;
    const defectsByClass: Record<string, number> = Object.fromEntries(Object.keys(DEFECT_LABELS).map((name) => [name, 0]));
    const defectsBySeverity: Record<string, number> = {
      Critical: 0,
      Moderate: 0,
      Minor: 0,
    };

    for (const d of defectsList as any[]) {
      const cls = normalizeDefectClass(d.class || d.cls || "");
      if (d.severity === "Critical") criticalDefects++;
      if (cls && defectsByClass[cls] !== undefined) {
        defectsByClass[cls]++;
      } else if (cls) {
        defectsByClass[cls] = (defectsByClass[cls] || 0) + 1;
      }
      if (d.severity && defectsBySeverity[d.severity] !== undefined) {
        defectsBySeverity[d.severity]++;
      }
    }

    // 3. Active Alerts
    const { count: activeAlerts } = await supabase
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("is_read", false);

    // 5. 30-Day Trend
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
      const dateStr = d.toISOString().slice(0, 10);
      trendMap[dateStr] = { inspections: 0, defects: 0 };
    }

    for (const row of (recentInspections || []) as any[]) {
      const dateStr = (row.captured_at || "").slice(0, 10);
      if (trendMap[dateStr]) {
        trendMap[dateStr].inspections++;
        trendMap[dateStr].defects += Array.isArray(row.defects) ? row.defects.length : 0;
      }
    }

    const trendLast30Days: TrendItem[] = Object.entries(trendMap).map(([date, val]) => ({
      date,
      inspections: val.inspections,
      defects: val.defects,
    }));

    return {
      total_inspections: total,
      pass_count: passed,
      fail_count: failed,
      yield_rate: yieldRate,
      total_defects: totalDefects,
      critical_defects: criticalDefects,
      active_alerts: activeAlerts || 0,
      trend_last_30_days: trendLast30Days,
      defects_by_class: defectsByClass,
      defects_by_severity: defectsBySeverity,
    };
  } catch (err) {
    try {
      try {
        return await sameOriginApiFetch<Stats>("/api/data/stats");
      } catch {
        return await apiFetch<Stats>("/stats");
      }
    } catch {
      // If backend service is not running, return zeroed stats structure rather than crashing dashboard
      return {
        total_inspections: 0,
        pass_count: 0,
        fail_count: 0,
        yield_rate: 100,
        total_defects: 0,
        critical_defects: 0,
        active_alerts: 0,
        trend_last_30_days: [],
        defects_by_class: {},
        defects_by_severity: {},
      };
    }
  }
}
