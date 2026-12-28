from contextlib import asynccontextmanager
import json
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from .auth import hash_password
from .config import get_settings
from .db import Base, SessionLocal, engine
from .models import Model, User, UserRole
from .features.audit.router import router as audit
from .features.auth.router import router as auth
from .features.inspections.router import router as inspections
from .features.models_router.router import router as models_router
from .features.notifications.router import router as notifications
from .features.reports.router import router as reports
from .features.settings.router import router as settings_router
from .features.stats.router import router as stats
from .features.users.router import router as users


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    settings = get_settings()
    with SessionLocal() as db:
        # Seed initial admin user using configured ADMIN_NOTIFICATION_EMAIL if no users exist
        if db.scalar(select(User.id).limit(1)) is None:
            admin_target = (settings.admin_notification_email or "world.usman.business@gmail.com").lower()
            db.add(
                User(
                    email=admin_target,
                    password_hash="supabase_auth_managed",
                    role=UserRole.admin,
                    is_active=True,
                )
            )
            db.commit()

        # Refresh current checkpoint metrics even when older models are registered.
        models_dir = Path(__file__).resolve().parent.parent.parent / "models"
        for model_dir in sorted(models_dir.glob("*_v2")):
            metrics_path = model_dir / "metrics.json"
            if not metrics_path.is_file():
                continue
            data = json.loads(metrics_path.read_text(encoding="utf-8"))
            name = model_dir.name
            model = db.scalar(select(Model).where(Model.name == name))
            if model is None:
                model = Model(name=name)
                db.add(model)
            model.arch = data.get("arch", "yolov8" if name.startswith("yolo") else name.removesuffix("_v2"))
            model.dataset = data.get("test_split", "unified")
            for field in ("map50", "map50_95", "precision", "recall", "f1"):
                setattr(model, field, data.get(field))
            model.cpu_ms = data.get("cpu_ms_median", data.get("cpu_ms"))
            model.metrics_json = data
        db.commit()

    yield


app = FastAPI(title="PCB Vision API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Static files for local uploads fallback
static_dir = Path(__file__).resolve().parent.parent / "static"
static_dir.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")

# Mount all routers
app.include_router(auth)
app.include_router(inspections)
app.include_router(models_router)
app.include_router(stats)
app.include_router(users)
app.include_router(audit)
app.include_router(notifications)
app.include_router(reports)
app.include_router(settings_router)
