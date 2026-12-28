export const DEFECT_LABELS: Record<string, string> = {
  open: "Open Circuit",
  short: "Short Circuit",
  mousebite: "Mouse Bite",
  spur: "Spur",
  copper: "Copper",
  missing_hole: "Missing Hole",
  hole_breakout: "Hole Breakout",
  conductor_scratch: "Conductor Scratch",
  conductor_foreign: "Conductor Foreign Object",
  base_foreign: "Base Material Foreign Object",
};

export const DEFECT_COLORS: Record<string, string> = {
  open: "#EF4444",      // Red
  short: "#F97316",     // Orange-red
  mousebite: "#F59E0B", // Amber
  spur: "#8B5CF6",      // Purple
  copper: "#10B981",    // Emerald
  missing_hole: "#06B6D4",
  hole_breakout: "#EC4899",
  conductor_scratch: "#6366F1",
  conductor_foreign: "#A855F7",
  base_foreign: "#64748B",
};

export const SEVERITY_RULES = {
  criticalClasses: ["open", "short"],
  highConfThreshold: 0.60,
};

export function normalizeDefectClass(defectClass: string): string {
  const normalized = defectClass.toLowerCase().trim().replace(/[\s-]+/g, "_");
  const aliases: Record<string, string> = {
    pinhole: "missing_hole", missing_holes: "missing_hole",
    open_circuit: "open", short_circuit: "short", mouse_bite: "mousebite",
    spurious_copper: "copper", conductor_foreign_object: "conductor_foreign",
    base_material_foreign_object: "base_foreign",
  };
  return aliases[normalized] || normalized;
}

export function getDefectLabel(defectClass: string): string {
  const normalized = normalizeDefectClass(defectClass);
  return DEFECT_LABELS[normalized] || defectClass;
}

export function getSeverityBadgeClass(severity: string): string {
  switch (severity?.toLowerCase()) {
    case "critical":
      return "bg-rose-500/10 text-rose-400 border border-rose-500/30";
    case "moderate":
      return "bg-amber-500/10 text-amber-400 border border-amber-500/30";
    case "minor":
      return "bg-sky-500/10 text-sky-400 border border-sky-500/30";
    default:
      return "bg-slate-500/10 text-slate-400 border border-slate-500/30";
  }
}

export function getStatusBadgeClass(status: string): string {
  switch (status?.toUpperCase()) {
    case "PASS":
      return "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30";
    case "FAIL":
      return "bg-rose-500/10 text-rose-400 border border-rose-500/30";
    case "PENDING":
    case "REVIEW":
      return "bg-amber-500/10 text-amber-400 border border-amber-500/30";
    default:
      return "bg-slate-500/10 text-slate-400 border border-slate-500/30";
  }
}
