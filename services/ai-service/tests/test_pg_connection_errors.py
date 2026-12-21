"""A failed connection never shows the DSN or its password. No database needed."""

import traceback

import pytest

from pg_vector_store import PgVectorStore

FAKE_PASSWORD = "made-up pw with space 7731"


@pytest.mark.parametrize(
    "dsn",
    [
        f"postgresql://someone:{FAKE_PASSWORD}@db.invalid/none",  # malformed: a space in the password
        f"host=db.invalid user=someone password='{FAKE_PASSWORD}' port=notanumber",  # malformed keyword form
        f"postgresql://someone:{FAKE_PASSWORD.replace(' ', '-')}@127.0.0.1:1/none",  # well formed, refused
    ],
)
def test_a_connection_error_never_carries_the_password(dsn):
    store = PgVectorStore(dsn, 1, 1000)

    with pytest.raises(RuntimeError) as caught:
        store.patient_chunks("P1")

    error = caught.value
    assert str(error) == "vector database: cannot connect"
    assert error.__cause__ is None and error.__context__ is None
    shown = str(error) + repr(error) + "".join(traceback.format_exception(error))
    for part in (FAKE_PASSWORD, FAKE_PASSWORD.replace(" ", "-"), "someone", "db.invalid"):
        assert part not in shown
