"use client";

import React, { useMemo, useState } from "react";
import { Search, ShieldAlert, CircuitBoard } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { DEFECT_COLORS, DEFECT_LABELS, SEVERITY_RULES } from "@/lib/constants/defects";

const descriptions: Record<string, string> = {
  open: "A break or discontinuity in a copper trace that interrupts the intended electrical path.",
  short: "Unintended copper contact between separate conductors, creating an electrical connection where none should exist.",
  mousebite: "A small bite-shaped edge defect, often left by breakaway tabs during panel separation.",
  spur: "An unwanted projection of copper extending from a trace or pad, which can reduce spacing to nearby conductors.",
  copper: "Excess or misplaced copper material outside the intended trace, pad, or copper pour boundary.",
  missing_hole: "A missing drilled hole where the board design requires an opening.",
  hole_breakout: "A drilled hole that breaks through the edge of its surrounding copper pad.",
  conductor_scratch: "A scratch or gouge in a copper conductor that can reduce its width or continuity.",
  conductor_foreign: "Foreign material on a copper conductor or pad that can affect electrical performance.",
  base_foreign: "Foreign material on the insulating board substrate outside the intended copper features.",
};

export default function DefectsPage() {
  const [search, setSearch] = useState("");
  const defects = useMemo(() => Object.entries(DEFECT_LABELS).map(([id, name]) => ({
    id,
    name,
    description: descriptions[id] || "A detected deviation from the expected PCB design.",
    severity: SEVERITY_RULES.criticalClasses.includes(id) ? "Critical" : "Moderate",
  })).filter((defect) => `${defect.name} ${defect.id} ${defect.description}`.toLowerCase().includes(search.toLowerCase())), [search]);

  return <AppShell>
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-bold tracking-tight text-[#2D3748]">PCB Defect Catalog</h1>
          <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-teal-700">{Object.keys(DEFECT_LABELS).length} defect types</span>
        </div>
        <p className="mt-1 text-xs font-semibold text-[#A0AEC0]">Definitions and default severity classifications used by the inspection system.</p>
      </div>

      <label className="flex max-w-md items-center gap-2 rounded-[12px] border border-gray-200/80 bg-white px-3 py-2.5 text-[#A0AEC0] shadow-[0px_3.5px_5.5px_rgba(0,0,0,0.02)]">
        <Search className="h-4 w-4 shrink-0" />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search defect types..." className="w-full bg-transparent text-xs text-[#2D3748] outline-none placeholder:text-[#A0AEC0]" />
      </label>

      {defects.length ? <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {defects.map((defect) => <article key={defect.id} className="rounded-[15px] border border-gray-200/70 bg-white p-5 shadow-[0px_3.5px_5.5px_rgba(0,0,0,0.02)]">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-[12px]" style={{ color: DEFECT_COLORS[defect.id], backgroundColor: `${DEFECT_COLORS[defect.id]}14` }}><CircuitBoard className="h-5 w-5" /></div>
              <div><h2 className="text-sm font-bold text-[#2D3748]">{defect.name}</h2><p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#A0AEC0]">{defect.id}</p></div>
            </div>
            <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${defect.severity === "Critical" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-amber-200 bg-amber-50 text-amber-700"}`}><ShieldAlert className="h-3 w-3" />{defect.severity}</span>
          </div>
          <p className="mt-4 text-xs leading-5 text-[#718096]">{defect.description}</p>
          <div className="mt-4 border-t border-gray-100 pt-3 text-[10px] font-semibold text-[#A0AEC0]">Default classification · {defect.severity}</div>
        </article>)}
      </div> : <div className="rounded-[15px] border border-gray-200/70 bg-white p-8 text-center text-xs text-[#718096]">No defect types match “{search}”.</div>}
    </div>
  </AppShell>;
}
