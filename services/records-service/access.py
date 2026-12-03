"""Who may reach a patient. Every /patients/{patient_id} route depends on require_patient."""

from fastapi import Depends, HTTPException, Request

from auth import Principal, require_patient_access, require_role

# For owner-only routes: runs first, so a patient is refused before anything is read.
THERAPIST_ONLY = [Depends(require_role("therapist"))]

DYNAMODB_MAX_SORT_KEY_BYTES = 1024


def require_patient(
    patient_id: str, request: Request, principal: Principal = Depends(require_patient_access)
) -> dict:
    """The patient item, found under the token's therapist.

    require_patient_access has already limited a patient to their own id. An unknown patient and
    another therapist's patient get the same 403.
    """
    patient = None
    if len(patient_id.encode()) <= DYNAMODB_MAX_SORT_KEY_BYTES:
        patient = request.app.state.db.get_patient(principal.therapist_id, patient_id)
    if patient is None:
        raise HTTPException(403, "Forbidden")
    return patient
