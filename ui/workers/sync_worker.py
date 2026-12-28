from PySide6.QtCore import QThread, Signal


class SyncWorker(QThread):
    completed = Signal(object)
    failed = Signal(str)

    def __init__(self, use_case):
        super().__init__()
        self.use_case = use_case

    def run(self):
        try:
            self.completed.emit(self.use_case.execute())
        except Exception as exc:
            self.failed.emit(str(exc))
