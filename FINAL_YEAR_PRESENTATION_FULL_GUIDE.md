# PCB-Vision: complete final-year presentation and viva guide

Prepared from the current source tree, model metadata, and project documentation. Source code and checked-in model artifacts are the best evidence for implementation details. Older README/master-document claims are called out where they differ.

## 1. The project in one minute

PCB-Vision is a multi-platform automated optical inspection (AOI) system for finding and recording defects on printed circuit boards. A desktop inspection station accepts a still image, image folder, or camera source and runs object detection locally. It returns defect class, confidence, bounding box, severity, an annotated image, and a PASS/FAIL outcome. The station saves work to SQLite first so local inspection can continue while the network is unavailable. A sync path can later upload image files to Supabase Storage and inspection/defect metadata to PostgreSQL. A web portal and Flutter companion app expose inspection history, dashboards, alerts, model metrics, and administrative functions.

**Simple framing:** edge computer vision does the inspection; local storage protects operation; cloud services provide shared history and management.

### 30-second script

“PCB-Vision is an automated optical inspection platform for PCB defect detection. The desktop application runs object detection on incoming board images, localizes each defect, assigns a rule-based severity, and records an annotated result. It uses SQLite for offline persistence and syncs records and images to Supabase when connectivity is available. A FastAPI backend, Next.js web dashboard, and Flutter mobile app support shared inspection monitoring and administration. We compare YOLOv8 with Faster R-CNN and RetinaNet to study the accuracy, latency, and deployment trade-offs.”

## 2. Problem, aim, and scope

### Problem

PCB defects can be small, visually subtle, and costly if missed. Human inspection can be slow and inconsistent, while a defect label without a location is not very actionable. A factory workstation also cannot assume continuous internet connectivity.

### Aim

Build a computer-vision inspection workflow that detects and localizes PCB defects, records results for traceability, and makes those results available to quality and management users.

### Main objectives

1. Accept board images from desktop image, folder, and camera workflows.
2. Detect defect class and bounding boxes using trained object-detection models.
3. Show annotated images and a PASS/FAIL result to the operator.
4. Store inspections locally and queue records for later synchronization.
5. Store shared inspection metadata in a relational cloud database and images in object storage.
6. Provide web/mobile monitoring and role-limited administrative access.
7. Compare architectures using detection metrics and inference time.

### Scope boundaries

- The desktop station is the system’s inference client. The web and mobile applications are primarily monitoring/management clients.
- This is a software prototype and model benchmark; production line acceptance would require camera/lighting calibration, representative validation data, factory integration, security review, and measured on-device performance.
- PASS means the configured detector returned no detections at the selected threshold; it does not prove a board is defect-free.

## 3. Architecture

```text
Image / folder / camera
          |
          v
PySide6 desktop UI --> Inspection worker --> Detector in core/detector.py
          |                                       |
          |                         YOLO ONNX / Faster R-CNN / RetinaNet
          |                                       |
          +<-- annotated image + detections + PASS/FAIL
          |
          v
SQLite data/station.db + data/images (local-first)
          |
          +-- background sync --> Supabase Storage (pcb-vision bucket)
          |                       Supabase PostgREST / PostgreSQL
          |
          +-- FastAPI backend (separate API and upload path)
                         |
             Next.js web / Flutter mobile
```

### Main runtime flow

1. The desktop UI chooses a source and selected detector. Camera and inspection work are handled using UI workers/signals so inference does not need to run on the UI thread.
2. `application/inspect_frame.py` coordinates inference and annotation. `core/detector.py` returns detections with class, confidence, original-image pixel coordinates, and severity.
3. `application/save_inspection.py` routes the result to the SQLite adapter/store. `core/store.py` writes the source image and annotated image below `data/images/`, then inserts an inspection row with `synced=0`.
4. The sync worker calls the sync gateway. `core/sync.py` uploads both images to the `pcb-vision` bucket and inserts related rows in Supabase using REST/PostgREST. On success, it marks the local inspection synced. `local_id` supports duplicate detection/idempotency.
5. The FastAPI service is also implemented for authenticated REST operations. It can accept inspection ingestion, upload files to Supabase Storage, and fall back to backend-local upload storage if upload fails.
6. Web/mobile applications query cloud data to show inspections, trends, alerts, and model details. The mobile app has Supabase Realtime subscriptions for inspection/defect/notification changes when configured.

### Important architecture nuance

There are multiple implemented paths. The desktop sync code directly calls Supabase Storage and PostgREST; FastAPI also exposes its own API and storage upload flow. Do not claim that all traffic always passes through FastAPI. The web app has Supabase client/server helpers and API clients; explain the concrete route you demo rather than an idealized single route.

## 4. Computer-vision concepts

### Why object detection?

Image classification would say something like “defective board” but not where the problem is. Object detection predicts a class and a rectangular region for each candidate defect. This project needs location because an operator must inspect or repair the specific region.

### Detection result

For each detection, the application records:

- class name, such as `short`;
- confidence score from the model;
- box `(x1, y1, x2, y2)` in original-image pixel coordinates;
- rule-derived severity.

The inspection is `FAIL` if the detection list is non-empty, otherwise `PASS`.

### Current label sets

The current `*_v2` model folders have ten labels:

`open`, `short`, `mousebite`, `spur`, `copper`, `missing_hole`, `hole_breakout`, `conductor_scratch`, `conductor_foreign`, `base_foreign`.

Older README sections describe six classes and call the last class `pinhole`. Some non-v2 model folders can have different class metadata. Always quote the `classes.txt` belonging to the model you are presenting.

### Severity policy

Implemented in `core/severity.py`:

| Condition | Severity |
|---|---|
| `open` or `short`, confidence ≥ 0.60 | Critical |
| `open` or `short`, confidence < 0.60 | Moderate |
| Other defect, confidence ≥ 0.60 | Moderate |
| Other defect, confidence < 0.60 | Minor |

This is a transparent, configurable business rule after detection. Severity is not a separate neural-network output. The model confidence threshold used to retain detections (default code path often 0.25) and the 0.60 severity threshold have different jobs.

## 5. Models and architectures

### YOLOv8n and YOLOv8s

YOLO is a one-stage detector. A single model pass predicts candidate boxes and class scores. `ml/train.py` uses Ultralytics, evaluates the selected test split, exports ONNX, and writes class/metric metadata. The desktop’s `OnnxYoloDetector` loads `model.onnx` with OpenCV DNN; it does not require the Ultralytics training package at inference time.

- **YOLOv8n (Nano):** smallest/fastest candidate; useful when latency and compute are constrained.
- **YOLOv8s (Small):** larger capacity than Nano; candidate for a speed/accuracy balance.

### Faster R-CNN ResNet-50 FPN v2

Two-stage detector. A backbone/FPN produces features; a Region Proposal Network proposes likely object regions; ROI heads classify and refine boxes. This can provide strong localization but is comparatively computationally expensive. Training and inference use torchvision/PyTorch in `ml/train_tv.py` and `core/detector.py`.

### RetinaNet ResNet-50 FPN v2

One-stage dense detector with a feature pyramid and focal-loss design intended to address the imbalance between many background candidates and fewer foreground objects. It is an alternative accuracy/latency point. Training and inference use torchvision/PyTorch.

### Shared inference engine

`BaseDetector` handles image tiling, remapping tile boxes, class-aware NMS, and severity. Model subclasses implement `_infer`. `ModelLoader` reads model metadata and chooses ONNX or torchvision based on files in the model folder. Torch models are listed only when torch and torchvision are installed. A demo detector is available for UI exploration when no production model is loaded; its random-looking detections are fake and must never be presented as trained model output.

### Model comparison

`core/compare.py` runs each loaded model against the same input and returns runtime detection count/status/top class plus stored metrics. This makes a useful live demo, but one image is not a statistical benchmark; use held-out evaluation metrics for model claims.

## 6. Preprocessing and training pipeline

### Dataset sources and conversion

**DeepPCB — `ml/prepare_data.py`**

- Reads `trainval.txt` and `test.txt` from DeepPCB.
- Uses the defective `*_test.jpg` image variant associated with each pair.
- Keeps the official test split; shuffles the training list with a fixed seed and takes a 15% validation portion by default.
- Converts annotation boxes to YOLO format: `class_id x_center y_center width height`, with center and dimensions normalized by image width/height.
- Writes images and labels into `images/{train,val,test}` and `labels/{train,val,test}`, plus a dataset YAML file.

**PKU-Market-PCB — `ml/prepare_pku.py`**

- Pairs images with Pascal VOC XML annotations and maps source class aliases to the project label list.
- Skips rotated copies to avoid putting nearly identical rotated images across splits.
- Splits by board identity so variants of a board are less likely to leak between train/validation/test.
- Tiles large images into default 640×640 crops with overlap. It clips boxes to each tile and uses a minimum-visible-area rule. It can retain a limited number of empty tiles as negative examples.

**Dataset merging — `ml/merge_datasets.py`**

The script combines prepared dataset trees and reconciles class naming/labels into a unified dataset. Mention it as a pipeline utility only if that is the exact dataset used to produce the model metrics you show. A model’s `metrics.json` says `unified test split`; use the actual training record or data provenance to explain the exact mixture and split.

### Training

- YOLO: `ml/train.py`, Ultralytics training, best checkpoint selection, test-split validation, ONNX export, and `metrics.json` output.
- Faster R-CNN/RetinaNet: `ml/train_tv.py`, torchvision detection models with ResNet-50 FPN v2, train/validation selection and test evaluation; saves model weights and config.
- Evaluation tools: `ml/evaluate_all.py` and `ml/detmetrics.py` for detection metrics/benchmarking.

### Inference preprocessing in code

1. Input is an OpenCV BGR image.
2. For YOLO, `_letterbox` preserves aspect ratio, resizes to fit 640×640, and pads the remaining canvas with pixel value 114.
3. `cv2.dnn.blobFromImage` scales pixel values by `1/255` and swaps BGR to RGB.
4. The YOLO output is transposed into candidate rows, then the best class score per candidate is selected and filtered by the configured confidence threshold.
5. Box coordinates are unpadded/unscaled back to original image coordinates and clipped to image bounds.
6. Torchvision input converts BGR to RGB and scales float pixel values to `[0,1]`.
7. If `max(height,width) > 1.5 × model_size`, `BaseDetector` crops overlapping 640-pixel tiles with stride 80% of the tile size (20% overlap). Tile offsets are added to each local box.
8. OpenCV NMS filters same-class overlaps using the configured IoU threshold; class offsets ensure boxes of different classes do not suppress one another.
9. Severity policy is applied; annotated image and structured result are returned.

### Why tiling?

Tiny defects can disappear if a large board image is resized directly to 640×640. Tiling retains local pixel detail. Overlap helps defects near crop boundaries appear more fully in at least one tile. The cost is more inference calls and potentially duplicate boxes, which are combined with coordinate translation and NMS.

## 7. Metrics: what to say and what not to say

### Definitions

- **IoU:** intersection-over-union, overlap between predicted and true boxes.
- **Precision:** `TP / (TP + FP)`; among predicted detections, how many are correct.
- **Recall:** `TP / (TP + FN)`; among real defects, how many are found.
- **F1:** harmonic mean of precision and recall.
- **AP:** area under a precision-recall curve for one class under a given IoU matching criterion.
- **mAP@0.5:** mean AP across classes at IoU 0.50.
- **mAP@0.5:0.95:** mean AP averaged across IoU thresholds from 0.50 to 0.95, a stricter localization measure.
- **Latency:** time to run inference. State hardware, runtime, batch size, and whether preprocessing/postprocessing is included whenever known.

### Current checked-in `*_v2` metric files

| Folder / architecture | mAP@0.5 | mAP@0.5:0.95 | Precision | Recall | F1 | Reported GPU inference |
|---|---:|---:|---:|---:|---:|---:|
| `yolov8n_v2` / YOLOv8 Nano | 86.63% | 49.50% | 83.73% | 83.13% | 83.43% | 4.53 ms |
| `yolov8s_v2` / YOLOv8 Small | 86.03% | 48.87% | 85.82% | 80.26% | 82.95% | 11.45 ms |
| `fasterrcnn_v2` / Faster R-CNN R50-FPN v2 | 88.03% | 46.91% | 69.31% | 90.26% | 78.41% | 144.6 ms |
| `retinanet_v2` / RetinaNet R50-FPN v2 | 81.31% | 41.20% | 60.62% | 86.18% | 71.17% | 84.6 ms |

These values were read from the checked-in metric files. YOLO files say “unified test split”; the two torchvision v2 files say “unified test tiles (2211).” Do not compare the speed values as if measured on identical runtimes/hardware unless that is established. `gpu_inference_ms` is a training/evaluation metadata field, not guaranteed live desktop end-to-end latency. The README and old master document report different values. Do not use those older headline numbers without verifying the exact checkpoint, split, hardware, and evaluation settings.

### A defensible result statement

“On the test split recorded in the checked-in metadata, YOLOv8n_v2 reports 86.63% mAP@0.5, and YOLOv8s_v2 reports 86.03%. Faster R-CNN reports higher mAP@0.5 at 88.03% but substantially higher recorded GPU inference time. These are dataset-specific offline metrics; live deployment results depend on the workstation, camera, thresholds, and input distribution.”

## 8. Data stores and schema

### Local SQLite: `data/station.db`

Created/accessed by `core/store.py`; it ensures a local `data/images` folder exists. The actual table is:

| Column | Meaning |
|---|---|
| `id` | Local integer primary key; also used as sync identity (`local_id` in cloud) |
| `ts` | Capture timestamp text |
| `source` | Image/camera/source name |
| `model` | Detector name |
| `status` | PASS or FAIL |
| `defect_count` | Number of returned detections |
| `image_path` | Original image path on station |
| `annotated_path` | Annotated image path on station |
| `result_json` | Full serialized result/detections |
| `synced` | 0 pending, 1 synced |
| `operator_email`, `operator_role` | Operator attribution |
| `pcb_id`, `image_index` | Optional board identifier and image sequence |

SQLite does not have a separate local defects table in this implementation; defect details are held in `result_json`. The local inspection and image files are runtime data and should not be treated as source assets.

### Cloud PostgreSQL tables

SQLAlchemy definitions are in `backend/app/models.py`. Database provisioning is from the configured `DATABASE_URL`; Supabase is the configured cloud database/storage platform. At startup, `backend/app/main.py` calls `Base.metadata.create_all()` and can seed an initial admin and model records if tables are empty. Existing hosted schemas may also be maintained with SQL migrations. The ORM models include:

| Table | Main purpose and fields |
|---|---|
| `users` | UUID, email, password hash, role enum (`admin`, `engineer`, `viewer`), active flag, avatar URL, creation time |
| `inspections` | UUID, captured time, source, model, PASS/FAIL enum, raw/annotated image URLs, optional unique `local_id`, operator email/role, created time |
| `defects` | UUID, inspection foreign key (cascade delete), class, confidence, severity enum, x1/y1/x2/y2 coordinates |
| `models` | UUID, name, architecture, dataset label, mAP50/mAP50-95, precision, recall, F1, latency field, metrics JSON, upload time |
| `audit_logs` | Timestamp, user identity, action, entity/entity ID, description, optional details JSON |
| `notifications` | Category, title/message, severity, optional inspection ID, read flag, created time |
| `reports` | Title/type/format/status, summary JSON, optional content/file URL, creator identity, created time |
| `system_settings` | Key/value, description, update time, updater |

Relationships: one inspection has many defects; a defect references its inspection with cascade deletion. Image bytes are not stored in relational rows. The inspection row stores their URLs. The ORM schema does not define a `reviews` table or a `notification_preferences` table, though migrations and documentation refer to additional functionality. Verify the deployed schema before claiming those tables.

### Image bucket: Supabase Storage

- Config key is `SUPABASE_BUCKET`; default is **`pcb-vision`**.
- The direct station sync path places raw and annotated JPEGs below `inspections/`, with local row ID and filename-derived names.
- FastAPI’s upload handler uses keys such as `inspections/<inspection-uuid>.jpg` and `inspections/<inspection-uuid>_annotated.jpg`.
- The bucket contains binary image objects; PostgreSQL stores URLs and metadata.
- The storage implementation returns public object URLs. Bucket visibility and access policies are deployment configuration; do not assume private/signed access unless you have verified it.
- If backend Supabase upload fails, `backend/app/storage.py` writes a local fallback to `backend/static/uploads/`.

### Why both database and bucket?

Relational tables support filters, joins, summaries, user access, and defect analytics. Large image files are better stored as objects, with URL references in the database. Local SQLite gives the inspection station durable operation without cloud connectivity.

## 9. Authentication, authorization, and roles

### Authentication

The backend implements bearer-token authentication, password hashing with bcrypt/Passlib, and JWT creation/decoding with PyJWT. The web and mobile clients also use Supabase client authentication. Be precise: this repository contains both local backend auth logic and Supabase Auth client integration; deployments may configure the flow differently. Never show secrets or token contents in the presentation.

### Authorization / roles

The backend role enum and web permission map use `admin`, `engineer`, and `viewer`:

| Capability | Admin | Engineer / Quality Engineer | Viewer |
|---|---:|---:|---:|
| Read inspections/details | Yes | Yes | Yes |
| Read reports | Yes | Yes | Yes |
| Generate reports | Yes | Yes | No (read/download only in web permissions) |
| Read notifications | Yes | Yes | Yes |
| User list/manage/delete | Yes | No | No |
| Delete inspection | Yes | No | No |
| System administration/settings/audit | Admin-gated where implemented | No | No |

The exact protected routes can differ; the web permission map explicitly defines inspection read/delete, report read/generate, notification read, and user read/manage/delete. The API enforces some role restrictions with dependencies. Describe RBAC as role-based authorization, not just hiding buttons in the interface.

### Security talking points

- Passwords should be stored as hashes, not plaintext; the backend uses bcrypt via Passlib.
- API requests use bearer tokens and role checks.
- Supabase Storage and database access depend on service keys, auth tokens, and policies. A service-role secret belongs only in server-side environment configuration and must not be exposed to the browser or slides.
- Confirm actual RLS policies and bucket access rules before claiming strong row-level or private-object protection. The model code alone does not establish deployed policy correctness.

## 10. Tech stack and rationale

| Stack | Use in this project | Why it is a reasonable fit |
|---|---|---|
| Python 3.10+ | CV, desktop, ML scripts, backend | Shared language across OpenCV, NumPy, PyTorch and API code |
| OpenCV + NumPy | Image loading, transforms, box math, drawing, DNN | Efficient image/array operations and direct camera/image support |
| PySide6 / Qt | Desktop inspection UI | Native desktop interaction, signals/slots, worker-thread support, Python/OpenCV interoperability |
| Ultralytics YOLOv8 | YOLO training/export | Training workflow and ONNX export for edge deployment |
| ONNX + OpenCV DNN | YOLO station inference | Portable model format and inference without the full training stack |
| PyTorch + torchvision | Faster R-CNN/RetinaNet training and inference | Ready-made detection architectures and standard research toolkit |
| SQLite | Station’s local queue/history | Embedded, file-based, no server needed, survives network loss |
| PostgreSQL / Supabase | Shared cloud metadata | Relational integrity, queries/aggregations, managed Postgres platform |
| Supabase Storage | Raw and annotated images | Object storage separates large binary images from relational records |
| FastAPI + Uvicorn | Python API service | Python integration, request validation, route organization, OpenAPI docs |
| SQLAlchemy + Pydantic | ORM and API schemas | Structured persistence and typed request/response validation |
| Next.js 14 + React 18 | Web portal | Component-driven pages, routing, ecosystem and Vercel-compatible deployment |
| TypeScript + Tailwind CSS | Web type safety and styling | Catch many data-shape mistakes during development and build responsive UI |
| Recharts + Lucide | Charts and icons | Dashboard visualization and reusable interface symbols |
| Flutter + Dart + Supabase Flutter | Mobile monitoring app | Shared cross-platform UI code and Supabase integration |
| Git / SQL migration scripts | Versioning/schema changes | Track project history and explicit database changes |

### Alternatives / trade-off answers

- **Why not classification?** Detection gives locations and multiple defect instances.
- **Why not run everything in the cloud?** Local inference avoids sending every frame first and supports operation during network outages. Cloud remains useful for shared records and oversight.
- **Why SQLite plus PostgreSQL?** SQLite is operationally simple at the edge; PostgreSQL is better for concurrent shared queries, relations, and analytics.
- **Why ONNX?** It decouples the trained YOLO artifact from the training environment and can run with a lighter inference dependency.
- **Why FastAPI?** Python-native typed API framework with automatic OpenAPI docs; keep API code and CV ecosystem in the same language.
- **Why separate web/mobile from desktop?** Operators need a workstation workflow; managers need remote monitoring on browser/mobile. UI responsibilities differ.
- **Why compare detector types?** Models trade recall, precision, latency, and resource use; one model is not best for every deployment constraint.

## 11. API and platform capabilities

FastAPI routers are registered in `backend/app/main.py`. Feature routers cover:

- authentication (`features/auth`),
- inspection ingestion/list/detail (`features/inspections`),
- model registry (`features/models_router`),
- aggregate statistics (`features/stats`),
- user administration (`features/users`),
- audit trail (`features/audit`),
- notifications (`features/notifications`),
- reports (`features/reports`),
- system settings (`features/settings`).

The ingestion route accepts timestamp, source, JSON result, raw image, annotated image and optional local/operator identifiers. It validates result shape, checks duplicate `local_id`, stores files, writes inspection/defect rows, can create a critical notification, and schedules email alert work when configured. Avoid claiming every optional route has been exercised in production.

### Web portal

Current pages include dashboard, defects, inspections and detail, models, notifications, reports, users, profile, login/password flows, and access-denied handling. Components provide charts, tables, image viewers, badges, layout, and loading/error states. `web/src/lib` contains API clients, auth context, permission constants, Supabase clients, utilities, and types.

### Mobile app

Flutter screens include login, dashboard, inspections, inspection details, alerts, models, settings, and shell navigation. Services handle auth, Supabase data/realtime, local alert notifications, and report creation. The repo’s mobile README says closed-app push is not configured; don’t promise push delivery. Realtime in-app updates require an active Supabase connection and correct publication/table setup.

## 12. Code and folder structure

```text
repo/
├── app.py                         Desktop entry point
├── adapters/                      Repository and sync gateway adapters
├── application/                   Use cases: inspect, save, sync
├── core/                          Detector, store, sync, auth, severity, draw, compare
├── data/                          Runtime SQLite DB and local inspection images
├── deliverables/                  SAD document and architecture diagram
├── doc_builder/                   Scripts that assemble project documentation
├── ml/                            Dataset preparation, training, merging, evaluation
├── models/                        Model folders and metadata/artifacts
├── scripts/                       SQL migrations/helpers
├── ui/                            PySide6 windows, presenters, worker threads
├── backend/
│   ├── app/
│   │   ├── features/              Feature-oriented FastAPI routers
│   │   ├── routers/               Legacy/alternate router modules also present
│   │   ├── services/              Email service helpers
│   │   ├── auth.py, db.py, models.py, schemas.py, storage.py, main.py
│   ├── requirements.txt
│   └── Dockerfile / Procfile
├── web/
│   ├── src/app/                   Next.js pages and server routes
│   ├── src/components/            Reusable UI, dashboard, inspection, layout pieces
│   ├── src/lib/                   API clients, Supabase, auth, permissions, helpers
│   ├── src/types/                 TypeScript types
│   └── package.json
├── mobile/
│   ├── lib/screens/               Flutter screens
│   ├── lib/services/              Supabase/auth/report/alert services
│   ├── lib/models/                Dart data models
│   ├── lib/widgets/               Reusable widgets
│   ├── android/, ios/, web/, ...  Platform runners
│   └── pubspec.yaml
├── README.md
├── ARCHITECTURE.md
├── design.md
└── FYP_VIVA_MASTER_DOCUMENT.md    Older, broad defense document; verify claims
```

### Key files worth opening in a demo

| File | What it demonstrates |
|---|---|
| `app.py` | Desktop application startup |
| `ui/main_window.py` | Desktop workflow and controls |
| `ui/workers/inspection_worker.py` | Worker-based inspection execution |
| `core/detector.py` | Model loading, transforms, inference, tiling and NMS |
| `core/severity.py` | Severity rules |
| `core/store.py` | SQLite schema and local save/pending/sync state |
| `core/sync.py` | Storage upload and cloud metadata synchronization |
| `ml/prepare_data.py` | DeepPCB label conversion |
| `ml/prepare_pku.py` | PKU pairing, board split and tiling |
| `ml/train.py` / `ml/train_tv.py` | Training/export workflows |
| `backend/app/models.py` | Cloud ORM schema |
| `backend/app/features/inspections/router.py` | Ingestion and inspection API behavior |
| `web/src/lib/constants/permissions.ts` | Web role permission map |
| `mobile/lib/services/supabase_service.dart` | Mobile cloud queries and realtime |

## 13. Demo runbook for tomorrow

1. Start with the board-defect problem and show the system architecture slide.
2. Open the desktop UI and identify the selected model folder/name before inference.
3. Load one clear sample image. Show raw image, annotated boxes, class, confidence, severity, PASS/FAIL, and inference time.
4. Explain that the UI confidence slider filters detections; severity uses a separate threshold rule.
5. Open inspection history/sync status if available. Point out local save and pending/synced behavior.
6. Show the web dashboard or inspection detail to demonstrate shared monitoring. Explain the role you are logged in as.
7. Optionally show the mobile companion and describe it as monitoring, not the inference station.
8. Close with exact model metrics from the chosen model’s `metrics.json`, then limitations and next steps.

### Pre-demo checklist

- Know exact model folder, its ten/six class list, and matching metric file.
- Use one known sample with an obvious result; keep a backup image and screenshots.
- Check camera permissions, model availability, and network sync before presenting.
- Distinguish live measured latency from metadata benchmark latency.
- Do not show `.env` files, API keys, user passwords, database credentials, tokens, or personal data.
- If the network fails, demonstrate local inspection and explain that sync queues the result.

## 14. Limitations and future improvements

### Limitations to acknowledge

- Dataset-to-factory domain shift: lighting, optics, PCB finish, manufacturing process, and board variants can change detection behavior.
- Small/rare defects and class imbalance can reduce recall or produce false positives.
- Fixed 640 tile size and overlap increase compute and can still create missed/duplicated edge cases.
- Confidence and IoU thresholds influence precision/recall; current severity mapping is a simple rule.
- Reported GPU latency is not equivalent to workstation end-to-end latency; hardware/runtime and preprocessing matter.
- Current PASS/FAIL is detector-output-based and does not include a calibrated uncertainty or human approval step in the core inference rule.
- Cloud upload, database, storage bucket access, Supabase policies, and email depend on correct environment/deployment configuration.
- Desktop sync code and FastAPI upload flow coexist, so architecture/operations need clear ownership and observability.
- Mobile notifications are not equivalent to configured closed-app push delivery.

### Sensible next steps

- Validate on representative factory images and report per-class precision/recall and confusion cases.
- Calibrate confidence thresholds using the cost of false accept versus false reject.
- Capture latency and throughput on target inspection hardware, including full preprocessing/postprocessing.
- Add robust sync retry/backoff and an operator-visible failure queue; test idempotency and recovery.
- Enforce and audit Supabase RLS and Storage policies; use private buckets/signed URLs if required by deployment.
- Add model/version provenance to each inspection and monitor drift.
- Integrate calibrated industrial camera/lighting and a human review path for uncertain/critical cases.

## 15. Viva question bank with short answers

**What is the core contribution?** A connected PCB AOI workflow combining local defect localization, offline-first recording, cloud-backed history, and multi-platform quality monitoring.

**Why use a CNN detector?** PCB defect appearance is visual and spatial. A detector learns visual features and returns object locations/classes, which is more useful than manual rules or whole-image labels for this task.

**How does YOLO differ from Faster R-CNN?** YOLO predicts detections in one stage for speed. Faster R-CNN first proposes regions, then classifies/refines them, which often costs more compute. RetinaNet is a one-stage dense detector with focal-loss design.

**What is FPN?** A feature pyramid network combines features at multiple spatial scales so objects of different sizes can be represented. This is useful when defects vary in size.

**Why train at 640?** It is a practical resolution supported by the training/inference pipeline and balances local detail against compute. Tiling preserves detail for larger source images.

**What is letterboxing?** Resize the image while preserving aspect ratio, then pad to the required square input size. It avoids geometrically stretching a board and lets boxes be mapped back by reversing scale/padding.

**What is NMS?** Non-maximum suppression removes overlapping lower-confidence predictions. Class-aware NMS prevents a box of one defect class from suppressing a different class.

**Why 20% overlap in tiles?** It reduces the chance that a tiny defect lies across a crop boundary and is truncated. NMS then removes duplicate detections across neighboring tiles.

**What does 86% mAP@0.5 mean?** It is mean average precision across the evaluated classes when a predicted box is considered matched at IoU 0.5. It is not “86% of all boards are correct.”

**Why is mAP@0.5:0.95 lower?** It averages across stricter overlap thresholds up to 0.95, so approximate boxes that pass at 0.5 may fail at higher localization precision.

**Why might high recall be preferred?** Missing a real defect can be more costly than sending a false positive for human review. The actual operating point should be chosen from manufacturing cost/risk, not only a single metric.

**Why store images separately?** Image binaries are large; object storage is a better fit. PostgreSQL keeps structured metadata and URLs for querying.

**How does offline mode work?** Save to local SQLite and local image files first. A background worker later uploads unsynced items and marks successful rows synced.

**How do you avoid duplicate cloud records?** The sync payload includes the local station ID. The cloud inspection model has a unique `local_id`, and sync checks an existing local ID before considering a record complete.

**What happens if upload fails?** The station sync path reports failures and leaves work pending for retry. The FastAPI upload helper can fall back to local backend storage. Explain which path is being discussed.

**What does each role do?** Admin has administrative/user-management rights; engineer has quality operations and report generation; viewer reads inspection/report/notification information. Exact route enforcement is implementation-specific.

**Does the phone perform AI inference?** The current Flutter app is a monitoring client. The local desktop station is the inference workflow.

**What is the biggest technical risk?** Generalization to unseen factory conditions. A strong benchmark score on a prepared dataset does not guarantee production performance.

**How would you improve it?** Use more representative labelled production images, perform per-class error analysis, calibrate thresholds, measure on target hardware, and add robust monitoring and review for uncertain results.

## 16. Claim audit: documentation versus implementation

Use these cautions in your presentation:

1. **Metrics differ:** README/master-document tables quote older figures. Checked-in v2 `metrics.json` gives the table in section 7. Match your claim to exact folder and test split.
2. **Classes differ:** README describes six classes with `pinhole`; v2 artifacts list ten classes including `missing_hole` and four additional categories. Read the exact `classes.txt`.
3. **Data path differs by component:** station sync directly calls Supabase REST; FastAPI has a distinct ingestion path. Don’t draw one mandatory API route for every operation.
4. **Backend models vs optional migrations:** ORM lists eight tables above. SQL migration files refer to reviews, PCB identifiers and notification preferences/resolved state. Presence of a migration file does not prove it has been applied to the deployed database.
5. **Auth deployment nuance:** repository includes Supabase client auth and local FastAPI JWT logic. State the path your demo uses and do not imply every token has the same verification path.
6. **Storage exposure:** code constructs public object URLs. Confirm deployed bucket policies before saying images are private or protected by signed URLs.
7. **Latency context:** metadata field says GPU inference time. Desktop ONNX OpenCV runtime and hardware may differ. Don’t present it as a measured on-device full-pipeline guarantee.
8. **Alert claims:** backend ingestion can create critical notifications and schedule email work if configured. Mobile README says closed-app push notifications are not configured.
9. **Reviews:** older documents describe a human review workflow, while current ORM table list has no `reviews` entity and the migration `simplify_inspections_schema.sql` drops a reviews table. Verify the actual deployed UI/API before claiming a persistent review/audit workflow.

## 17. Last-minute one-page memory sheet

- **Problem:** small PCB defects are hard to inspect consistently.
- **Core method:** object detection = class + confidence + box.
- **Pipeline:** BGR image → 640 letterbox/tiles → model → coordinate restore → class-aware NMS → severity → annotate/save.
- **Models:** YOLOv8n/s ONNX for edge speed; Faster R-CNN and RetinaNet ResNet-50 FPN v2 for comparisons.
- **Classes in v2:** 10, including open, short, mousebite, spur, copper, missing_hole, hole_breakout, conductor_scratch, conductor_foreign, base_foreign.
- **Severity:** open/short ≥0.6 Critical; other ≥0.6 Moderate; lower confidence maps to Moderate/Minor respectively.
- **Local DB:** SQLite `data/station.db`, one inspections table, JSON detections, synced flag.
- **Cloud DB:** Supabase PostgreSQL with users, inspections, defects, models, audit_logs, notifications, reports, system_settings.
- **Image bucket:** Supabase Storage `pcb-vision`; raw and annotated images under `inspections/`.
- **Roles:** admin, engineer/quality engineer, viewer.
- **Metric caution:** v2 YOLOv8n 86.63% mAP50; YOLOv8s 86.03%; use exact test/hardware context.
- **Top limitation:** dataset and factory domain shift; benchmark metrics are not a production guarantee.
