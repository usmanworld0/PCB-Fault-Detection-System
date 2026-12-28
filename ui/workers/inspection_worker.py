from PySide6.QtCore import QThread, Signal


class InspectionWorker(QThread):
    completed = Signal(object, object, object, str, bool)
    failed = Signal(str)

    def __init__(self, use_case, detector, frame, name, confidence, update_input):
        super().__init__()
        self.use_case = use_case
        self.detector = detector
        self.frame = frame
        self.name = name
        self.confidence = confidence
        self.update_input = update_input

    def run(self):
        try:
            result, annotated = self.use_case.execute(self.detector, self.frame, self.confidence)
            self.completed.emit(self.frame, annotated, result, self.name, self.update_input)
        except Exception as exc:
            self.failed.emit(str(exc))
