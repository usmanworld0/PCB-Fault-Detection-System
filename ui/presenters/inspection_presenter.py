from PySide6.QtCore import QObject, Signal

from ui.workers.inspection_worker import InspectionWorker


class InspectionPresenter(QObject):
    """Coordinates inspection requests between the view and application use case."""
    completed = Signal(object, object, object, str, bool)
    failed = Signal(str)
    started = Signal()

    def __init__(self, use_case, parent=None):
        super().__init__(parent)
        self.use_case = use_case
        self._worker = None

    def inspect(self, detector, frame, name, confidence, update_input=True):
        if self._worker is not None and self._worker.isRunning():
            self.failed.emit("Inspection already running; wait for it to finish.")
            return False
        worker = InspectionWorker(
            self.use_case, detector, frame.copy(), name, confidence, update_input
        )
        self._worker = worker
        worker.completed.connect(self.completed.emit)
        worker.failed.connect(self.failed.emit)
        worker.start()
        self.started.emit()
        return True
