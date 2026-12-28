/// Class names used by the v2 checkpoints and aliases from older inspections.
const defectLabels = <String, String>{
  'open': 'Open Circuit',
  'short': 'Short Circuit',
  'mousebite': 'Mouse Bite',
  'spur': 'Spur',
  'copper': 'Copper',
  'missing_hole': 'Missing Hole',
  'hole_breakout': 'Hole Breakout',
  'conductor_scratch': 'Conductor Scratch',
  'conductor_foreign': 'Conductor Foreign Object',
  'base_foreign': 'Base Material Foreign Object',
};

String normalizeDefectClass(String value) {
  final name = value.trim().toLowerCase().replaceAll(RegExp(r'[\s-]+'), '_');
  const aliases = {
    'pinhole': 'missing_hole',
    'missing_holes': 'missing_hole',
    'open_circuit': 'open',
    'short_circuit': 'short',
    'mouse_bite': 'mousebite',
    'spurious_copper': 'copper',
    'conductor_foreign_object': 'conductor_foreign',
    'base_material_foreign_object': 'base_foreign',
  };
  return aliases[name] ?? name;
}

String defectLabel(String value) =>
    defectLabels[normalizeDefectClass(value)] ?? value;
