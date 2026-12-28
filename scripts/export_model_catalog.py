"""Export the checked-in v2 model metrics for the web and mobile registries."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    catalog = []
    for folder in sorted((ROOT / "models").glob("*_v2")):
        metrics = json.loads((folder / "metrics.json").read_text(encoding="utf-8"))
        catalog.append({
            "id": folder.name,
            "name": folder.name,
            "arch": metrics.get("arch", "yolov8" if folder.name.startswith("yolo") else folder.name.removesuffix("_v2")),
            "dataset": metrics.get("test_split", "unified"),
            **{key: metrics.get(key) for key in ("map50", "map50_95", "precision", "recall", "f1")},
            "cpu_ms": None,
            "metrics_json": metrics,
            "uploaded_at": "",
        })
    for target in (ROOT / "web/src/lib/constants/model-catalog.json", ROOT / "mobile/assets/models/catalog.json"):
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
