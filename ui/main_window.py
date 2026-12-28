import time
import threading
from pathlib import Path

import cv2
from PySide6.QtCore import Qt, QSettings, QThread, Signal
from PySide6.QtGui import QImage, QPixmap
from PySide6.QtWidgets import (QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFileDialog,
                               QHBoxLayout, QHeaderView, QLabel, QLineEdit, QMainWindow,
                               QPushButton, QSizePolicy, QSlider, QTableWidget,
                               QTableWidgetItem, QVBoxLayout, QWidget, QFrame, QMessageBox)

from core.detector import list_models
from application.inspect_frame import InspectFrame
from application.save_inspection import SaveInspection
from application.sync_pending import SyncPendingInspections
from adapters.sqlite_inspection_repository import SQLiteInspectionRepository
from adapters.supabase_sync_gateway import SupabaseSyncGateway
from ui.presenters.inspection_presenter import InspectionPresenter
from ui.workers.sync_worker import SyncWorker
from core.sources import (FolderSource, WifiCameraSource, read_image,
                          stream_source_label, validate_stream_url)
from core.models_sync import sync_models
from core.compare import compare_all
from core.auth import check_role_permission, clear_active_session, get_active_session
from ui.login_dialog import LoginDialog
from ui.confirmation_dialog import show_sync_confirmation

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"


class ImageView(QLabel):
    def __init__(self, title):
        super().__init__(title)
        self._title = title
        self.setAlignment(Qt.AlignCenter)
        self.setMinimumSize(300, 300)
        self.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Ignored)
        self.setStyleSheet("border: 1px solid #888;")
        self._pix = None

    def set_image(self, bgr):
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        h, w, _ = rgb.shape
        self._pix = QPixmap.fromImage(QImage(rgb.data, w, h, 3 * w, QImage.Format_RGB888).copy())
        self._refresh()

    def clear_image(self):
        self._pix = None
        self.clear()
        self.setText(self._title)

    def _refresh(self):
        if self._pix:
            self.setPixmap(self._pix.scaled(self.size(), Qt.KeepAspectRatio, Qt.SmoothTransformation))

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self._refresh()


class LiveWorker(QThread):
    """Capture frames off the UI thread and coalesce UI notifications."""
    frame_ready = Signal()
    status_changed = Signal(str)
    failed = Signal(str)

    def __init__(self, stream_url):
        super().__init__()
        self.stream_url = stream_url
        self._running = True
        self.source = None
        self._frame_lock = threading.Lock()
        self._latest_frame = None
        self._latest_frame_at = 0.0
        self._notification_pending = False
        self._last_emit_at = 0.0
        self._ui_fps_limit = 30.0

    def take_latest_frame(self):
        with self._frame_lock:
            frame = self._latest_frame
            frame_at = self._latest_frame_at
            self._notification_pending = False
        return frame, frame_at

    def run(self):
        try:
            self.status_changed.emit("Connecting to Wi-Fi camera...")
            self.source = WifiCameraSource(
                self.stream_url,
                open_timeout_ms=3000,
                read_timeout_ms=3000,
            )
            if not self.source.is_open():
                if self._running and not self.isInterruptionRequested():
                    self.failed.emit(
                        "Could not connect to Wi-Fi camera stream.\n"
                        "Check the stream URL/address, camera power, and Wi-Fi connection."
                    )
                return

            self.status_changed.emit(f"Live feed connected ({stream_source_label(self.stream_url)})")
            consecutive_failures = 0

            while self._running and not self.isInterruptionRequested():
                if not self.source:
                    break
                ok, frame = self.source.read()
                if not self._running or self.isInterruptionRequested():
                    break
                if not ok or frame is None:
                    consecutive_failures += 1
                    if consecutive_failures >= 15:
                        self.failed.emit("Wi-Fi camera stream timed out or disconnected.")
                        break
                    self.msleep(100)
                    continue

                consecutive_failures = 0
                if self._running and not self.isInterruptionRequested():
                    now = time.monotonic()
                    with self._frame_lock:
                        self._latest_frame = frame
                        self._latest_frame_at = now
                        interval = 1.0 / self._ui_fps_limit
                        if (not self._notification_pending and
                                now - self._last_emit_at >= interval):
                            self._notification_pending = True
                            self._last_emit_at = now
                            notify_ui = True
                        else:
                            notify_ui = False
                    if notify_ui:
                        self.frame_ready.emit()
        except Exception as e:
            if self._running and not self.isInterruptionRequested():
                self.failed.emit(f"Wi-Fi camera error: {e}")
        finally:
            if self.source:
                try:
                    self.source.release()
                except Exception:
                    pass
                self.source = None

    def request_stop(self):
        self._running = False
        self.requestInterruption()

    def stop(self, wait_ms=4000):
        self.request_stop()
        # Let FFmpeg read/open timeout unwind cleanly on the worker thread
        self.wait(wait_ms)


class WifiCameraDialog(QDialog):
    """Modal prompt asking the operator for a Wi-Fi / IP camera stream URL."""

    def __init__(self, initial_url: str = "", parent=None):
        super().__init__(parent)
        self.setWindowTitle("Connect Wi-Fi Camera")
        self.setMinimumWidth(460)
        self.stream_url = ""

        layout = QVBoxLayout(self)
        layout.setSpacing(8)

        lbl_prompt = QLabel("Enter Wi-Fi camera stream URL or address:")
        lbl_prompt.setStyleSheet("font-weight: bold;")
        layout.addWidget(lbl_prompt)

        self.url_input = QLineEdit(initial_url)
        self.url_input.setPlaceholderText("http://192.168.1.50:8080/video or rtsp://user:pass@192.168.1.50:554/stream1")
        layout.addWidget(self.url_input)

        lbl_examples = QLabel(
            "Common formats:\n"
            "• IP Webcam (Android): http://<phone-ip>:8080/video\n"
            "• ESP32-CAM: http://<device-ip>:81/stream\n"
            "• RTSP IP Camera: rtsp://username:password@<camera-ip>:554/stream1"
        )
        lbl_examples.setStyleSheet("color: #64748b; font-size: 11px;")
        layout.addWidget(lbl_examples)

        self.lbl_error = QLabel("")
        self.lbl_error.setStyleSheet("color: #dc2626; font-size: 11px;")
        self.lbl_error.setWordWrap(True)
        self.lbl_error.hide()
        layout.addWidget(self.lbl_error)

        buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        buttons.button(QDialogButtonBox.Ok).setText("Connect")
        buttons.accepted.connect(self._on_accept)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)

        self.url_input.selectAll()
        self.url_input.setFocus()

    def _on_accept(self):
        try:
            self.stream_url = validate_stream_url(self.url_input.text())
        except ValueError as e:
            self.lbl_error.setText(str(e))
            self.lbl_error.show()
            return
        self.accept()


class MainWindow(QMainWindow):
    def __init__(self, current_user: dict | None = None):
        super().__init__()
        self.setWindowTitle("PCB-Vision Inspection Station")
        self.resize(1400, 820)
        self.current_user = current_user or get_active_session() or {
            "email": "operator@station.local",
            "role": "engineer",
            "id": "operator-local",
        }
        self.models = list_models(MODELS_DIR)
        self.detector = None
        self.source = None
        self.worker = None
        self._retiring_workers = set()
        self._latest_live_frame = None
        self.inspection_presenter = InspectionPresenter(InspectFrame(), self)
        self.inspection_presenter.completed.connect(self.on_inspection_complete)
        self.inspection_presenter.failed.connect(self.on_inspection_failed)
        self.inspection_presenter.started.connect(lambda: self.statusBar().showMessage("Inspecting image…"))
        self.inspection_repository = SQLiteInspectionRepository()
        self.save_inspection = SaveInspection(self.inspection_repository)
        self.sync_inspections = SyncPendingInspections(SupabaseSyncGateway())
        self.sync_worker = None
        self._sync_context = None
        self.live_source_label = "live"
        self._settings = QSettings("PCB-Vision", "InspectionStation")
        self.current = None       # (frame, name)
        self.last = None          # (frame, annotated, result, name)
        self.last_autosave = 0.0
        self.current_pcb_id = ""
        self.current_pcb_image_count = 0
        self.model_lock = threading.Lock()
        self.logged_out = False

        # ---- Operator Identity Header Card (Left Panel) ----
        self.operator_card = QFrame()
        self.operator_card.setStyleSheet("""
            QFrame {
                background-color: #1e293b;
                border: 1px solid #334155;
                border-radius: 6px;
                padding: 6px;
            }
        """)
        op_layout = QVBoxLayout(self.operator_card)
        op_layout.setSpacing(2)

        lbl_op_title = QLabel("OPERATOR IDENTITY")
        lbl_op_title.setStyleSheet("font-size: 9px; font-mono; font-weight: bold; color: #94a3b8;")
        self.lbl_op_email = QLabel(self.current_user.get("email", "operator"))
        self.lbl_op_email.setStyleSheet("font-size: 11px; font-weight: bold; color: #ffffff;")
        self.lbl_op_role = QLabel(self.current_user.get("role", "viewer").upper())
        self.lbl_op_role.setStyleSheet("""
            font-size: 10px;
            font-weight: bold;
            font-family: monospace;
            color: #38bdf8;
            background-color: #0369a133;
            border: 1px solid #0284c755;
            border-radius: 3px;
            padding: 1px 4px;
            max-width: 140px;
        """)
        btn_user_row = QHBoxLayout()
        btn_user_row.setSpacing(4)

        self.btn_switch_user = QPushButton("Switch User")
        self.btn_switch_user.setCursor(Qt.PointingHandCursor)
        self.btn_switch_user.setStyleSheet("""
            QPushButton {
                background-color: #0f172a;
                color: #94a3b8;
                font-size: 10px;
                border: 1px solid #334155;
                border-radius: 3px;
                padding: 3px 6px;
            }
            QPushButton:hover {
                background-color: #334155;
                color: #ffffff;
            }
        """)
        self.btn_switch_user.clicked.connect(self.switch_operator)

        self.btn_sign_out = QPushButton("Sign Out")
        self.btn_sign_out.setCursor(Qt.PointingHandCursor)
        self.btn_sign_out.setStyleSheet("""
            QPushButton {
                background-color: #1e1e2e;
                color: #f87171;
                font-size: 10px;
                border: 1px solid #7f1d1d;
                border-radius: 3px;
                padding: 3px 6px;
            }
            QPushButton:hover {
                background-color: #991b1b;
                color: #ffffff;
            }
        """)
        self.btn_sign_out.clicked.connect(self.sign_out)

        btn_user_row.addWidget(self.btn_switch_user)
        btn_user_row.addWidget(self.btn_sign_out)

        op_layout.addWidget(lbl_op_title)
        op_layout.addWidget(self.lbl_op_email)
        op_layout.addWidget(self.lbl_op_role)
        op_layout.addLayout(btn_user_row)

        # --- PCB Identity Section ---
        pcb_frame = QFrame()
        pcb_frame.setStyleSheet("""
            QFrame {
                background-color: #0f172a;
                border: 1px solid #1e3a5f;
                border-radius: 6px;
                padding: 4px;
            }
        """)
        pcb_layout = QVBoxLayout(pcb_frame)
        pcb_layout.setSpacing(3)

        lbl_pcb_title = QLabel("PCB UNIQUE ID")
        lbl_pcb_title.setStyleSheet("font-size: 9px; font-weight: bold; color: #94a3b8;")

        self.pcb_id_input = QLineEdit()
        self.pcb_id_input.setPlaceholderText("e.g. PCB-2026-A001")
        self.pcb_id_input.setStyleSheet("""
            QLineEdit {
                background-color: #1e293b;
                color: #e2e8f0;
                border: 1px solid #334155;
                border-radius: 3px;
                padding: 4px 6px;
                font-family: monospace;
                font-size: 11px;
            }
            QLineEdit:focus {
                border-color: #3b82f6;
            }
        """)

        self.lbl_image_count = QLabel("Images for this PCB: 0")
        self.lbl_image_count.setStyleSheet("font-size: 10px; color: #64748b;")

        self.btn_new_pcb = QPushButton("New PCB / Reset")
        self.btn_new_pcb.setCursor(Qt.PointingHandCursor)
        self.btn_new_pcb.setStyleSheet("""
            QPushButton {
                background-color: #164e63;
                color: #a5f3fc;
                font-size: 10px;
                border: 1px solid #0e7490;
                border-radius: 3px;
                padding: 3px 6px;
            }
            QPushButton:hover { background-color: #0e7490; color: white; }
        """)

        pcb_layout.addWidget(lbl_pcb_title)
        pcb_layout.addWidget(self.pcb_id_input)
        pcb_layout.addWidget(self.lbl_image_count)
        pcb_layout.addWidget(self.btn_new_pcb)

        # left panel controls
        self.model_box = QComboBox()
        self.model_box.addItems(list(self.models))
        real_models = [m for m in self.models.keys() if m != "Demo (no model)"]
        if real_models:
            best_choice = next((m for m in real_models if "yolov8s" in m), real_models[0])
            idx = self.model_box.findText(best_choice)
            if idx >= 0:
                self.model_box.setCurrentIndex(idx)
        self.btn_live = QPushButton("Start live feed")
        self.btn_capture = QPushButton("Capture && Inspect")
        self.btn_capture.setEnabled(False)
        self.btn_capture.setStyleSheet("""
            QPushButton {
                background-color: #0284c7;
                color: #ffffff;
                font-weight: bold;
                padding: 6px;
                border-radius: 4px;
            }
            QPushButton:hover:enabled {
                background-color: #0369a1;
            }
            QPushButton:disabled {
                background-color: #cbd5e1;
                color: #64748b;
            }
        """)
        self.btn_image = QPushButton("Select image")
        self.btn_folder = QPushButton("Select folder")
        self.btn_prev = QPushButton("Previous")
        self.btn_next = QPushButton("Next")
        self.conf_label = QLabel("Confidence: 0.25")
        self.conf = QSlider(Qt.Horizontal)
        self.conf.setRange(5, 95)
        self.conf.setValue(25)
        self.chk_auto = QCheckBox("Auto-save frames with defects")
        self.btn_save = QPushButton("Save to DB")
        self.btn_sync = QPushButton("Sync to DB")
        self.btn_models_sync = QPushButton("Sync models")
        self.btn_compare = QPushButton("Compare all models")
        self.btn_compare.setEnabled(False)

        left = QVBoxLayout()
        left.addWidget(self.operator_card)
        left.addSpacing(6)
        left.addWidget(pcb_frame)
        left.addSpacing(6)
        for w in (QLabel("Model Architecture"), self.model_box, self.btn_live, self.btn_capture, self.btn_image, self.btn_folder,
                  self.btn_prev, self.btn_next, self.conf_label, self.conf, self.chk_auto,
                  self.btn_save, self.btn_sync, self.btn_models_sync, self.btn_compare):
            left.addWidget(w)
        left.addStretch()
        left_w = QWidget()
        left_w.setLayout(left)
        left_w.setFixedWidth(240)

        # centre
        self.view_in = ImageView("Input")
        self.view_out = ImageView("Detections")
        views = QHBoxLayout()
        views.addWidget(self.view_in)
        views.addWidget(self.view_out)
        self.status = QLabel("No image")
        self.status.setStyleSheet("font-size: 18px; font-weight: bold;")
        self.info = QLabel("")
        self.table = QTableWidget(0, 4)
        self.table.setHorizontalHeaderLabels(["Class", "Confidence", "Severity", "Box (x1,y1,x2,y2)"])
        self.table.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        self.table.setEditTriggers(QTableWidget.NoEditTriggers)
        self.table.setFixedHeight(170)
        centre = QVBoxLayout()
        centre.addLayout(views, 1)
        row = QHBoxLayout()
        row.addWidget(self.status)
        row.addStretch()
        row.addWidget(self.info)
        centre.addLayout(row)
        centre.addWidget(self.table)
        centre_w = QWidget()
        centre_w.setLayout(centre)

        root = QHBoxLayout()
        root.addWidget(left_w)
        root.addWidget(centre_w, 1)
        holder = QWidget()
        holder.setLayout(root)
        self.setCentralWidget(holder)

        self.btn_live.clicked.connect(self.toggle_live)
        self.btn_capture.clicked.connect(self.capture_and_inspect)
        self.btn_image.clicked.connect(self.open_image)
        self.btn_folder.clicked.connect(self.open_folder)
        self.btn_prev.clicked.connect(lambda: self.step(-1))
        self.btn_next.clicked.connect(lambda: self.step(1))
        self.conf.valueChanged.connect(self.on_conf)
        self.model_box.currentTextChanged.connect(self.load_model)
        self.btn_save.clicked.connect(self.save_current)
        self.btn_sync.clicked.connect(self.sync)
        self.btn_models_sync.clicked.connect(self.sync_models)
        self.btn_compare.clicked.connect(self.compare_models)
        self.btn_new_pcb.clicked.connect(self.reset_pcb_session)

        # Apply role permissions & load model
        self.apply_role_permissions()
        self.load_model(self.model_box.currentText())

    def apply_role_permissions(self):
        """Enforces Role-Based Access Control on station controls."""
        role = self.current_user.get("role", "viewer").lower()
        self.lbl_op_email.setText(self.current_user.get("email", "operator"))
        self.lbl_op_role.setText(role.upper())

        can_save = check_role_permission(role, "save")
        can_sync = check_role_permission(role, "sync")
        can_models_sync = check_role_permission(role, "sync_models")

        self.btn_save.setEnabled(can_save)
        if not can_save:
            self.btn_save.setToolTip("Viewer role: Read-only access. Saving boards requires Quality Engineer or Admin role.")
        else:
            self.btn_save.setToolTip("Save inspection frame and sync directly to database")

        self.btn_sync.setEnabled(can_sync)
        if not can_sync:
            self.btn_sync.setToolTip("Viewer role: Read-only access.")
        else:
            self.btn_sync.setToolTip("Synchronize local queue to Supabase database")

        self.btn_models_sync.setEnabled(can_models_sync)
        if not can_models_sync:
            self.btn_models_sync.setToolTip("Admin privilege required to sync models.")
        else:
            self.btn_models_sync.setToolTip("Upload model benchmark metrics to Supabase")

        self.chk_auto.setEnabled(can_save)

    def sign_out(self):
        """Signs out active station operator without requiring credentials."""
        reply = QMessageBox.question(
            self,
            "Sign Out",
            "Are you sure you want to sign out?",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply == QMessageBox.Yes:
            clear_active_session()
            self.logged_out = True
            self.stop_live()
            self.statusBar().showMessage("Operator signed out.")
            self.close()

    def switch_operator(self):
        """Prompts login dialog to switch active station operator."""
        dlg = LoginDialog(self)
        if dlg.exec() == QDialog.Accepted and dlg.authenticated_user:
            clear_active_session()
            self.current_user = dlg.authenticated_user
            self.apply_role_permissions()
            self.statusBar().showMessage(f"Active operator switched: {self.current_user['email']} ({self.current_user['role'].upper()})")

    def reset_pcb_session(self):
        """Resets the PCB session - clears PCB ID and image counter."""
        self.current_pcb_id = ""
        self.current_pcb_image_count = 0
        self.pcb_id_input.clear()
        self.lbl_image_count.setText("Images for this PCB: 0")
        self.statusBar().showMessage("PCB session reset. Enter a new PCB ID to begin.")

    # ---- model ----
    def load_model(self, label):
        try:
            new_detector = self.models[label]()
        except Exception as e:
            self.statusBar().showMessage(f"Could not load model: {e}")
            return
        with self.model_lock:
            self.detector = new_detector
        self.statusBar().showMessage(f"Model loaded: {label}")
        if self.current:
            self.run_on(*self.current, update_input=not bool(self.worker))

    def conf_value(self):
        return self.conf.value() / 100.0

    def on_conf(self):
        self.conf_label.setText(f"Confidence: {self.conf_value():.2f}")
        if self.current:
            self.run_on(*self.current, update_input=not bool(self.worker))

    # ---- sources ----
    def open_image(self):
        # Stop live feed and worker cleanly before invoking the native modal file dialog
        if self.worker:
            self.stop_live()
        path, _ = QFileDialog.getOpenFileName(self, "Select image", "",
                                              "Images (*.jpg *.jpeg *.png *.bmp *.tif *.tiff)")
        if path:
            self.source = FolderSource([Path(path)])
            self.run_on(*self.source.current())

    def open_folder(self):
        # Stop live feed and worker cleanly before invoking the native modal directory dialog
        if self.worker:
            self.stop_live()
        folder = QFileDialog.getExistingDirectory(self, "Select folder")
        if folder:
            src = FolderSource.from_folder(folder)
            if not len(src):
                self.statusBar().showMessage("No images in that folder")
                return
            self.source = src
            self.run_on(*self.source.current())

    def step(self, delta):
        if self.source and not self.worker and len(self.source) > 1:
            self.run_on(*self.source.step(delta))

    def prompt_wifi_camera_url(self) -> str | None:
        last_url = self._settings.value("wifi_camera_url", "", type=str)
        dlg = WifiCameraDialog(initial_url=last_url, parent=self)
        if dlg.exec() == QDialog.Accepted and dlg.stream_url:
            self._settings.setValue("wifi_camera_url", dlg.stream_url)
            return dlg.stream_url
        return None

    def toggle_live(self):
        if self.worker:
            self.stop_live()
            return
        stream_url = self.prompt_wifi_camera_url()
        if not stream_url:
            return
        self._latest_live_frame = None
        self.btn_capture.setEnabled(False)
        self.live_source_label = stream_source_label(stream_url)
        self.worker = LiveWorker(stream_url)
        self.worker.frame_ready.connect(self.on_live_frame)
        self.worker.status_changed.connect(self.statusBar().showMessage)
        self.worker.failed.connect(self.on_live_failed)
        self.worker.start()
        self.btn_live.setText("Stop live feed")

    def capture_and_inspect(self):
        if self._latest_live_frame is None:
            self.statusBar().showMessage("No live camera frame available to capture yet.")
            return
        captured = self._latest_live_frame.copy()
        self.run_on(captured, self.live_source_label, update_input=False)

    def on_live_failed(self, msg):
        if not self.worker or self.sender() is not self.worker:
            return
        self.stop_live()
        self.statusBar().showMessage(msg)
        QMessageBox.warning(self, "Wi-Fi Camera Error", msg)

    def clear_display(self):
        self.last = None
        self.current = None
        self.btn_compare.setEnabled(False)
        self.view_in.clear_image()
        self.view_out.clear_image()
        self.status.setText("No image")
        self.status.setStyleSheet("font-size: 18px; font-weight: bold;")
        self.info.setText("")
        self.table.setRowCount(0)

    def stop_live(self):
        if self.worker:
            w = self.worker
            self.worker = None
            for sig, slot in (
                (w.frame_ready, self.on_live_frame),
                (w.status_changed, self.statusBar().showMessage),
                (w.failed, self.on_live_failed),
            ):
                try:
                    sig.disconnect(slot)
                except (RuntimeError, TypeError):
                    pass
            w.request_stop()
            if w.isRunning():
                self._retiring_workers.add(w)
                w.finished.connect(lambda worker=w: self._retiring_workers.discard(worker))
            self._latest_live_frame = None
            self.btn_capture.setEnabled(False)
            self.btn_live.setText("Start live feed")
            self.clear_display()
            self.statusBar().showMessage("Live feed stopped")

    # ---- inference display ----
    def run_on(self, frame, name, update_input=True):
        if frame is None:
            self.statusBar().showMessage(f"Could not read {name}")
            return
        self.current = (frame, name)
        self.btn_compare.setEnabled(True)
        self.inspection_presenter.inspect(
            self.detector, frame, name, self.conf_value(), update_input
        )

    def on_inspection_complete(self, frame, annotated, result, name, update_input):
        self.last = (frame, annotated, result, name)
        if update_input:
            self.view_in.set_image(frame)
        self.view_out.set_image(annotated)
        color = "#c62828" if result.status == "FAIL" else "#2e7d32"
        self.status.setText(f"{result.status}  ({len(result.detections)} defects)")
        self.status.setStyleSheet(f"font-size: 18px; font-weight: bold; color: {color};")
        self.info.setText(f"{name}   |   {result.model}   |   {result.ms:.0f} ms")
        self.table.setRowCount(len(result.detections))
        for i, detection in enumerate(result.detections):
            values = [detection.cls, f"{detection.conf:.2f}", detection.severity,
                      ", ".join(str(int(v)) for v in detection.box)]
            for j, value in enumerate(values):
                self.table.setItem(i, j, QTableWidgetItem(value))
        self.statusBar().showMessage("Inspection complete")
        if self.chk_auto.isChecked() and result.detections:
            self.save_current()

    def on_inspection_failed(self, message):
        self.statusBar().showMessage(f"Inspection failed: {message}")

    def on_live_frame(self):
        if not self.worker or self.sender() is not self.worker:
            return
        frame, frame_at = self.worker.take_latest_frame()
        if frame is None:
            return
        self._latest_live_frame = frame
        # Keep the full-resolution frame for capture, but avoid converting and
        # painting a multi-megapixel image on every preview update.
        preview = frame
        max_width, max_height = 1280, 720
        height, width = frame.shape[:2]
        scale = min(max_width / width, max_height / height, 1.0)
        if scale < 1.0:
            preview = cv2.resize(frame, (int(width * scale), int(height * scale)), interpolation=cv2.INTER_AREA)
        self.view_in.set_image(preview)
        age_ms = max(0.0, (time.monotonic() - frame_at) * 1000)
        self.statusBar().showMessage(f"Live preview · frame age {age_ms:.0f} ms · 30 FPS cap")
        if not self.btn_capture.isEnabled():
            self.btn_capture.setEnabled(True)

    # ---- history and sync ----
    def save_current(self):
        if not self.last:
            QMessageBox.information(self, "No Image", "Please select an image or start a camera feed first.")
            return

        # Enforce RBAC
        role = self.current_user.get("role", "viewer")
        if not check_role_permission(role, "save"):
            QMessageBox.warning(
                self,
                "Permission Denied",
                f"Operator '{self.current_user.get('email')}' has '{role.upper()}' role (Read-Only).\n"
                "Saving inspection records to the database requires Quality Engineer or Admin privileges."
            )
            return

        # Validate PCB ID
        pcb_id = self.pcb_id_input.text().strip()
        if not pcb_id:
            QMessageBox.warning(
                self,
                "PCB ID Required",
                "Please enter the PCB Unique ID before saving.\n"
                "Each PCB must have a unique identifier (e.g. PCB-2026-A001)."
            )
            self.pcb_id_input.setFocus()
            return

        # Increment image index for this PCB session
        if pcb_id != self.current_pcb_id:
            # New PCB ID entered
            self.current_pcb_id = pcb_id
            self.current_pcb_image_count = 0

        self.current_pcb_image_count += 1
        image_index = self.current_pcb_image_count
        self.lbl_image_count.setText(f"Images for this PCB: {image_index}")

        frame, annotated, result, name = self.last
        operator_email = self.current_user.get("email", "operator")
        operator_role = self.current_user.get("role", "engineer")

        # 1. Save locally with operator attribution
        rid = self.save_inspection.execute(
            frame, annotated, result, name, operator_email, operator_role, pcb_id, image_index
        )
        self._sync_context = {
            "kind": "save", "local_id": rid, "source": name, "result": result,
            "operator_email": operator_email, "operator_role": operator_role,
            "pcb_id": pcb_id, "image_index": image_index,
        }
        self.start_sync_worker()
        self.statusBar().showMessage(f"Inspection #{rid} saved locally; syncing in background…")

    def start_sync_worker(self):
        if self.sync_worker and self.sync_worker.isRunning():
            self.statusBar().showMessage("A cloud sync is already running; the local inspection is safely queued.")
            return False
        self.sync_worker = SyncWorker(self.sync_inspections)
        self.sync_worker.completed.connect(self.on_sync_completed)
        self.sync_worker.failed.connect(self.on_sync_failed)
        self.sync_worker.start()
        return True

    def on_sync_completed(self, outcome):
        sent, failed, msg, details = outcome
        context = self._sync_context
        self._sync_context = None
        if context and context.get("kind") == "save":
            total, unsynced = self.inspection_repository.count()
            local_id = context["local_id"]
            synced_row = next((row for row in details if row.get("local_id") == local_id), None)
            show_sync_confirmation(
                parent=self, local_id=local_id,
                cloud_id=synced_row.get("id") if synced_row else None,
                source=context["source"], model=context["result"].model,
                status=context["result"].status,
                defects_count=len(context["result"].detections),
                operator_email=context["operator_email"],
                operator_role=context["operator_role"], synced=bool(synced_row), msg=msg,
            )
            if synced_row:
                self.statusBar().showMessage(f"✓ PCB {context['pcb_id']} Image #{context['image_index']} synced ({total} total)")
            else:
                self.statusBar().showMessage(f"PCB {context['pcb_id']} Image #{context['image_index']} saved locally ({unsynced} queued)")
            return
        if sent > 0:
            QMessageBox.information(self, "Database Sync Completed", f"Successfully synchronized {sent} inspection(s).")
        elif failed > 0:
            QMessageBox.warning(self, "Database Sync Warning", f"Sync completed with issues: {sent} sent, {failed} failed.\n{msg}")
        else:
            QMessageBox.information(self, "Database Synchronized", "All local inspection runs are already synchronized.")
        self.statusBar().showMessage(f"Sync: {sent} sent, {failed} failed ({msg})")

    def on_sync_failed(self, message):
        context = self._sync_context
        self._sync_context = None
        if context and context.get("kind") == "save":
            total, unsynced = self.inspection_repository.count()
            show_sync_confirmation(
                parent=self, local_id=context["local_id"], cloud_id=None,
                source=context["source"], model=context["result"].model,
                status=context["result"].status,
                defects_count=len(context["result"].detections),
                operator_email=context["operator_email"],
                operator_role=context["operator_role"], synced=False, msg=message,
            )
            self.statusBar().showMessage(f"Saved locally ({total} total, {unsynced} queued); cloud sync failed.")
        else:
            QMessageBox.warning(self, "Database Sync Error", message)

    def sync(self):
        role = self.current_user.get("role", "viewer")
        if not check_role_permission(role, "sync"):
            QMessageBox.warning(
                self,
                "Permission Denied",
                f"Operator '{self.current_user.get('email')}' has '{role.upper()}' role.\n"
                "Database synchronization requires Quality Engineer or Admin privileges."
            )
            return

        self._sync_context = {"kind": "manual"}
        self.start_sync_worker()
        self.statusBar().showMessage("Syncing pending inspections in background…")

    def sync_models(self):
        role = self.current_user.get("role", "viewer")
        if not check_role_permission(role, "sync_models"):
            QMessageBox.warning(
                self,
                "Permission Denied",
                f"Model registry sync requires ADMIN role.\nCurrent role: {role.upper()}"
            )
            return
        sent, failed, msg = sync_models()
        QMessageBox.information(
            self,
            "Model Registry Sync",
            f"Model Sync Outcome:\n{sent} models uploaded to Supabase, {failed} failed.\n({msg})"
        )
        self.statusBar().showMessage(f"Model sync: {sent} sent, {failed} failed ({msg})")

    def compare_models(self):
        if not self.current:
            return
        frame, _ = self.current
        try:
            rows = compare_all(self.models, frame, self.conf_value())
        except Exception as e:
            self.statusBar().showMessage(f"Model comparison failed: {e}")
            return
        dialog = QDialog(self)
        dialog.setWindowTitle("Compare all models")
        table = QTableWidget(len(rows), 8, dialog)
        table.setHorizontalHeaderLabels(["Model", "Defects", "Top class", "Status", "ms", "mAP50", "Precision", "Recall"])
        table.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        table.setEditTriggers(QTableWidget.NoEditTriggers)
        for row_index, row in enumerate(rows):
            values = [row["model"], str(row["defects"]), row["top_class"], row["status"],
                      f'{row["ms"]:.1f}', f'{row["map50"]:.3f}', f'{row["precision"]:.3f}', f'{row["recall"]:.3f}']
            for column, value in enumerate(values):
                table.setItem(row_index, column, QTableWidgetItem(value))
        layout = QVBoxLayout(dialog)
        layout.addWidget(table)
        dialog.resize(900, 300)
        dialog.exec()

    def closeEvent(self, e):
        self.stop_live()
        for w in list(self._retiring_workers):
            w.wait(4000)
        self._retiring_workers.clear()
        super().closeEvent(e)
