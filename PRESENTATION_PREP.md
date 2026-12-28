# PCB-Vision: final presentation and viva prep

This guide follows the current repository implementation. Keep the repo's README and older master viva document in mind as background, but use the cautions below when claims differ.

## 30-second explanation

PCB-Vision is a computer-vision inspection system for locating defects on printed circuit boards. The PySide6 desktop station runs object detection locally on an image, folder, or camera frame, marks defect locations, and stores the result on the workstation. A local SQLite queue supports offline operation; when connected, the station can sync inspection metadata and raw/annotated images to Supabase. A Next.js web portal and Flutter mobile app provide dashboards and inspection monitoring, while a FastAPI service provides authenticated APIs for inspections, users, reports, metrics, and administration.

## System flow

1. Operator signs in and loads an image, folder, or camera source in the desktop app.
2. `core/detector.py` loads a model from `models/`. The current implementation supports YOLO ONNX through OpenCV DNN and Faster R-CNN/RetinaNet checkpoints through PyTorch/torchvision.
3. The detector letterboxes input to 640×640, runs inference, maps boxes back into the source image, then applies class-aware NMS and severity rules.
4. UI shows the original and annotated image, defect class, confidence, bounding box, severity, and PASS/FAIL result.
5. `core/store.py` writes the inspection row and both images locally. `ui/workers/sync_worker.py` invokes background sync so the UI does not need to block.
6. `core/sync.py` uploads raw and annotated images to Supabase Storage bucket `pcb-vision`, then posts inspection and defect records to Supabase PostgREST. The backend also has an upload path and falls back to `backend/static/uploads` if cloud upload fails.
7. Web/mobile clients display inspection history and aggregate statistics; authorized roles can manage or review the available data.

## Databases and image storage

| Store | What it holds | Where / why |
|---|---|---|
| SQLite | Local inspection queue, result JSON, source/model/status, operator info, PCB/image identifiers, paths, synced flag | `data/station.db`; zero-service local persistence for offline inspection |
| Supabase PostgreSQL | Cloud users, inspections, defects, model metrics, notifications, reports, settings, audit logs | Shared relational records for web/mobile/API access |
| Supabase Storage | Raw and annotated JPEG inspection images | Bucket defaults to `pcb-vision`; object keys are under `inspections/` |
| Backend local files | Uploaded-file fallback when cloud upload is unavailable | `backend/static/uploads/` |

SQLite's actual station table is one `inspections` table; it stores a JSON result payload rather than a separate local `defects` table. In cloud PostgreSQL, `Inspection` and `Defect` are separate related tables. Image bytes live in object storage, while their URLs are stored in inspection records. Never put DB passwords or service keys on slides.

## User roles

The backend enum and web permissions define three roles:

- **Admin**: user management and delete/admin actions, in addition to inspection, report, and notification access.
- **Engineer / Quality Engineer**: reads inspections, generates/reviews reports and sees notifications; no user administration.
- **Viewer**: read-only inspection, reports, and notifications.

Explain RBAC as a least-privilege rule: authentication identifies a user; role checks decide which operations are allowed. The desktop login also records operator email/role on local inspection records.

## AI models and architecture

| Model family | Architecture | Runtime in this repo | Trade-off |
|---|---|---|---|
| YOLOv8n / YOLOv8s (and other YOLO folders) | One-stage detector: predicts boxes and class scores in one forward pass | ONNX through OpenCV DNN | Fast, compact, suitable for edge use |
| Faster R-CNN | Two-stage detector; ResNet-50 + FPN v2 backbone, region proposals then box/class refinement | PyTorch/torchvision | Strong localization/accuracy benchmark, heavier/slower |
| RetinaNet | One-stage dense detector; ResNet-50 + FPN v2 and focal loss design | PyTorch/torchvision | Handles foreground/background imbalance, benchmark alternative |

`BaseDetector` centralizes tiling, coordinate translation, NMS, and severity. `OnnxYoloDetector` and `TorchvisionDetector` implement model-specific inference. YOLO is convenient for deployment; the two torchvision models provide comparative baselines. The `*_v2` folders contain 10 class labels (including `hole_breakout`, `conductor_scratch`, `conductor_foreign`, `base_foreign`), so don’t describe every currently shipped model as six-class.

## Preprocessing and training

- **DeepPCB**: `ml/prepare_data.py` reads the official train/test lists, makes a seeded 15% validation split from training, converts boxes to normalized YOLO center-x/center-y/width/height labels, and maps class IDs.
- **PKU-Market-PCB**: `ml/prepare_pku.py` reads Pascal VOC XML, maps label aliases, skips rotated copies, splits by board to reduce near-duplicate leakage, and tiles large images (default 640 pixels, with overlap). It preserves partial boxes only when enough of the object is visible and can retain some empty tiles as negatives.
- **Model training**: `ml/train.py` trains a selected Ultralytics YOLO model, evaluates on test split, exports ONNX, and writes `classes.txt` and `metrics.json`. `ml/train_tv.py` trains torchvision Faster R-CNN/RetinaNet. `ml/evaluate_all.py` and `ml/detmetrics.py` support evaluation.
- **Inference preprocessing**: BGR image → aspect-preserving resize/letterbox to 640 with padding value 114 → RGB channel order and divide pixel values by 255 for YOLO. Large images over 1.5× model size are processed as 640×640 tiles with 20% overlap. Tile boxes are offset back into original-image coordinates; NMS suppresses overlapping boxes within a class while preserving different classes.
- **Severity**: open/short at confidence ≥0.6 = Critical; below that = Moderate. Other classes at ≥0.6 = Moderate; below that = Minor. Any detection means FAIL; no detections means PASS. This is a rule-based policy, not another ML model.

## Metrics: quote carefully

The checked-in `models/yolov8s_v2/metrics.json` says: **mAP@0.5 0.8603 (86.03%)**, mAP@0.5:0.95 0.4887, precision 0.8582, recall 0.8026, F1 0.8295, and reported GPU inference 11.45 ms. Its test split is labelled “unified test split.” These values differ from the README table (87.60% mAP@50 / 10.1 ms) and the master document. Quote the metric file for this exact model folder and state the split/hardware context; do not claim it as a universal system accuracy. The checked-in inference path uses OpenCV DNN on CPU by default unless explicitly configured otherwise, so GPU training/evaluation latency is not necessarily live station latency.

## Tech stack and rationale

| Technology | Role | Why it fits |
|---|---|---|
| Python, OpenCV, NumPy | Image pipeline and inference | Mature computer-vision tools; integrates with ONNX and PyTorch |
| PySide6 / Qt | Desktop station UI, signals/workers | Native desktop workflow and background work for camera/inference/sync |
| ONNX + OpenCV DNN | YOLO deployment | Portable model artifact and straightforward local inference |
| PyTorch / torchvision | Training and alternative detectors | Standard ecosystem for Faster R-CNN and RetinaNet |
| FastAPI + Uvicorn + Pydantic + SQLAlchemy | REST API, validation, persistence | Typed request models, interactive API docs, Python integration |
| PostgreSQL / Supabase | Shared cloud DB, auth/storage services | Relational metadata plus managed object storage and client APIs |
| SQLite | Local durable cache/queue | Embedded, zero-config, works without network |
| Next.js 14, React, TypeScript, Tailwind, Recharts | Web dashboard | Component UI, typed frontend, responsive styling, charting |
| Flutter / Dart | Mobile companion | One codebase for supported mobile targets; Supabase client integration |

## Folder map

- `app.py`: desktop entry point.
- `ui/`: PySide6 windows, presenters, and worker threads.
- `core/`: detector, drawing, severity, local store, auth, sync, and model comparison.
- `application/`: use-case orchestration (inspect, save, sync).
- `adapters/`: SQLite repository and Supabase sync gateway adapters.
- `models/`: model artifacts plus class/config/metric metadata.
- `ml/`: dataset preparation, training, merging, and evaluation scripts.
- `backend/app/`: FastAPI config, auth, SQLAlchemy models, storage and feature routers.
- `web/src/`: Next.js pages, UI components, API clients, auth and permissions.
- `mobile/lib/`: Flutter screens, services, models, widgets and theme.
- `scripts/`: schema migration helpers.
- `data/`: runtime SQLite DB and local inspection images (not source code).
- `deliverables/`: design document and architecture diagram.

## Likely viva questions

**Why object detection instead of image classification?** The operator needs defect location and class on a board, not only one label for the whole image; bounding boxes provide actionable localization.

**Why tile?** Board images can be much larger than model input. Resizing the full image to 640 can erase tiny defects. Overlapping crops preserve detail and reduce misses at tile edges; coordinate remapping and NMS combine results.

**Why local SQLite and cloud DB?** The inspection station must keep operating without network. SQLite records immediately; later sync makes results available to remote dashboards.

**Why compare multiple models?** Accuracy, speed, and deployment footprint differ. YOLO is a practical edge candidate; Faster R-CNN and RetinaNet provide architecture comparisons. Selection should be based on validation/test results and hardware constraints.

**What does mAP@0.5 mean?** Mean average precision across classes at an IoU matching threshold of 0.5. Precision is the share of predicted detections that are correct; recall is the share of ground-truth defects found. mAP@0.5:0.95 averages over stricter IoU thresholds too.

**What are limitations?** Dataset domain shift (lighting, camera, board variants), tiny/occluded defects, threshold choices, and hardware-dependent latency. A production system needs controlled imaging, representative test data, monitoring, and human review for uncertain/critical decisions.

## Be precise about implementation

- The code has more than one cloud route: desktop `core/sync.py` directly calls Supabase Storage/PostgREST; the FastAPI backend also exposes services and its own upload fallback. Describe both; avoid saying every client always goes through FastAPI.
- The README and `FYP_VIVA_MASTER_DOCUMENT.md` include older or broader claims. Confirm model metrics from each checked-in `metrics.json` and live functionality from code before quoting features such as email, reviews, or push notifications.
- Dataset labels are not perfectly uniform: older docs refer to `pinhole`, while the current `*_v2` model metadata uses `missing_hole` and additional classes. Say which model/dataset version you mean.
- `data/station.db` and local image files are runtime artifacts. Keep those and all environment credentials out of slides/repository exports.

## Suggested 6-slide order

1. Problem and objective: PCB defects are small; manual inspection is slow and inconsistent.
2. Proposed solution and end-to-end architecture: edge inference + offline queue + cloud visibility.
3. CV pipeline: classes, preprocessing, tiling, NMS, severity, annotated output.
4. Model comparison: architectures, metrics from the exact model metadata, speed/accuracy trade-off.
5. Platform and persistence: SQLite, PostgreSQL, Storage bucket, API, web/mobile, roles.
6. Results, limitations, and future work: quote test protocol, domain shift, camera integration, confidence review, deployment hardening.
