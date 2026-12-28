"""SQLite adapter for the desktop inspection history."""
from core import store


class SQLiteInspectionRepository:
    def save(self, *args, **kwargs):
        return store.save(*args, **kwargs)

    def pending(self):
        return store.pending()

    def count(self):
        return store.count()
