from handler import handler


def test_stub_counts_records_and_does_nothing_else():
    event = {"Records": [{"s3": {}}, {"s3": {}}]}
    assert handler(event, None) == {"status": "stub", "records": 2}
