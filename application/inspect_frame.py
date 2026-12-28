"""Use case for running one PCB frame through the selected detector."""
import threading

from core.draw import draw_detections


class InspectFrame:
    """Coordinates inference and annotation without depending on a UI or DB."""

    def __init__(self):
        self._model_lock = threading.Lock()

    def execute(self, detector, frame, confidence):
        with self._model_lock:
            result = detector.predict(frame, confidence)
        return result, draw_detections(frame, result.detections)
