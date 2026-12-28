"""Use case for syncing queued local inspections."""


class SyncPendingInspections:
    def __init__(self, sync_gateway):
        self.sync_gateway = sync_gateway

    def execute(self):
        return self.sync_gateway.sync_pending()
