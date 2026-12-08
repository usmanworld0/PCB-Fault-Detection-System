import os
import sys
from pathlib import Path
from urllib.parse import urlparse

import cv2
import numpy as np

IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"}
ALLOWED_STREAM_SCHEMES = {"http", "https", "rtsp", "rtsps", "udp", "tcp"}


def read_image(path):
    """cv2.imread breaks on non-ASCII paths on Windows, this does not."""
    data = np.fromfile(str(path), dtype=np.uint8)
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def validate_stream_url(raw_url: str) -> str:
    """Validate and normalize a Wi-Fi / IP camera stream URL."""
    url = (raw_url or "").strip()
    if not url:
        raise ValueError("Please enter a Wi-Fi camera URL or address.")
    parsed = urlparse(url)
    if parsed.scheme.lower() not in ALLOWED_STREAM_SCHEMES or not parsed.netloc:
        raise ValueError(
            "Invalid camera URL. Include a valid protocol and address, e.g.\n"
            "http://192.168.1.50:8080/video or rtsp://user:pass@192.168.1.50:554/stream1"
        )
    return url


def stream_source_label(stream_url: str) -> str:
    """Return a safe display/storage label for a camera URL without leaking credentials."""
    parsed = urlparse(stream_url)
    host = parsed.hostname or "wifi-cam"
    return f"wifi:{host}"


class FolderSource:
    """Also used for a single image (a folder of one)."""

    def __init__(self, paths):
        self.paths = list(paths)
        self.i = 0

    @classmethod
    def from_folder(cls, folder):
        files = sorted(p for p in Path(folder).iterdir() if p.suffix.lower() in IMG_EXT)
        return cls(files)

    def __len__(self):
        return len(self.paths)

    def current(self):
        p = self.paths[self.i]
        return read_image(p), p.name

    def step(self, delta):
        self.i = (self.i + delta) % len(self.paths)
        return self.current()


class _BaseCaptureSource:
    """Shared OpenCV VideoCapture lifecycle for live camera sources."""

    def __init__(self, cap):
        self.cap = cap
        self._released = False

    def is_open(self):
        return not self._released and self.cap.isOpened()

    def read(self):
        if self._released or not self.cap.isOpened():
            return False, None
        return self.cap.read()

    def release(self):
        self._released = True
        try:
            if self.cap.isOpened():
                self.cap.release()
        except Exception:
            pass


class WebcamSource(_BaseCaptureSource):
    """Laptop or USB camera. If the OSEE camera shows up as a normal USB camera,
    this works for it too, just change the index."""

    def __init__(self, index=0, width=None, height=None):
        backend = cv2.CAP_DSHOW if sys.platform.startswith("win") else cv2.CAP_ANY
        cap = cv2.VideoCapture(index, backend)
        if width:
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
        if height:
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        super().__init__(cap)


class WifiCameraSource(_BaseCaptureSource):
    """Network / Wi-Fi IP camera stream (RTSP, HTTP MJPEG, etc.)."""

    def __init__(self, stream_url: str, open_timeout_ms: int = 5000, read_timeout_ms: int = 5000):
        self.stream_url = validate_stream_url(stream_url)
        timeout_us = max(int(open_timeout_ms), int(read_timeout_ms)) * 1000
        os.environ.setdefault(
            "OPENCV_FFMPEG_CAPTURE_OPTIONS",
            f"rtsp_transport;tcp|stimeout;{timeout_us}",
        )

        params = [
            cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, int(open_timeout_ms),
            cv2.CAP_PROP_READ_TIMEOUT_MSEC, int(read_timeout_ms),
        ]
        try:
            cap = cv2.VideoCapture(self.stream_url, cv2.CAP_FFMPEG, params)
        except TypeError:
            cap = cv2.VideoCapture(self.stream_url, cv2.CAP_FFMPEG)

        if cap.isOpened():
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        super().__init__(cap)


class IndustrialCamSource:
    """Placeholder for the real industrial camera. If it is not a plain USB camera,
    implement read() and release() with the vendor SDK here. The rest of the app
    does not need to change."""

    def __init__(self, *args, **kwargs):
        raise NotImplementedError("Add the vendor SDK code here when the camera arrives")
