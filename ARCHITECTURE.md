# Application Architecture

## Chosen approach

The system is a **modular monolith with Clean Architecture boundaries**. It runs as a desktop inspection client, a FastAPI service, and a Next.js web client, so forcing one MVC/MVVM pattern across all three would create awkward abstractions. Each UI keeps the interaction pattern natural to its framework; business rules and use cases stay outside UI code.

## Dependency direction

```text
Desktop UI (PySide) ─┐
Web UI (Next.js) ────┼──> Application use cases ──> Domain rules
API (FastAPI) ───────┘             │
                                   └──> Ports
Adapters: camera, detector, SQLite, Supabase/Postgres, file storage, email
```

Application and domain code must not import Qt, FastAPI, Next.js, Supabase clients, or SQLite. Adapters implement the I/O. UI code calls use cases and renders their results.

## Responsibilities

- **Desktop:** use MVP. `MainWindow` is the view; presenters coordinate UI actions; application use cases perform inspection and save workflows. Camera capture and inference run in workers. Workers communicate with the UI using signals and bounded/latest-value buffers.
- **Backend:** keep a modular monolith organized by feature (`inspections`, `defects`, `reports`, `users`, `notifications`). Routers handle HTTP and auth, application services implement workflows, repositories own persistence, and schemas translate at the API boundary.
- **Web:** organize by feature. Pages and components render state; hooks coordinate user interactions; `lib/api` is the API adapter. Avoid database queries directly inside visual components.
- **Persistence and sync:** local SQLite is the source of truth for a station’s immediate inspection history. A background sync adapter retries cloud writes. UI and inference never wait for network I/O.

## Current application layer

`application/inspect_frame.py`, `application/save_inspection.py`, and `application/sync_pending.py` are extracted use cases. Desktop presenters and workers call them and return results to the view. Backend routers now live in `backend/app/features/<feature>/router.py`; old `routers/` modules are compatibility imports. Move persistence and validation out of route modules as each feature is next maintained.

## Target structure

```text
application/
  inspect_frame.py
  save_inspection.py
  sync_pending.py
  ports.py
domain/
  inspection.py
  defect.py
  severity.py
adapters/
  camera/
  detector/
  persistence/sqlite/
  persistence/supabase/
  notifications/email/
ui/
  views/
  presenters/
backend/app/features/<feature>/
  router.py
  service.py
  repository.py
  schemas.py
web/src/features/<feature>/
```

Move code feature by feature, keeping the existing database contract stable during each move. Don’t create a generic repository or event bus until a real use case needs one.
