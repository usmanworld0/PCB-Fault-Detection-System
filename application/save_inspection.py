"""Use case for persisting a completed inspection locally."""


class SaveInspection:
    def __init__(self, repository):
        self.repository = repository

    def execute(self, frame, annotated, result, source, operator_email, operator_role, pcb_id, image_index):
        return self.repository.save(
            frame, annotated, result, source,
            operator_email=operator_email,
            operator_role=operator_role,
            pcb_id=pcb_id,
            image_index=image_index,
        )
