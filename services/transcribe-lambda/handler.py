"""Transcribe Lambda entry point. M0 stub: the real pipeline is built in M7."""


def handler(event: dict, context: object) -> dict:
    return {"status": "stub", "records": len(event.get("Records", []))}
