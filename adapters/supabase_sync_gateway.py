"""Cloud sync adapter used by the desktop application."""
from core.sync import sync_pending


class SupabaseSyncGateway:
    def sync_pending(self):
        return sync_pending()
