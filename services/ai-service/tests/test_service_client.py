"""ServiceClient: which statuses are a success, and which calls may be tried again."""

import httpx
import pytest

from config import get_settings
from service_client import ServiceClient, ServiceError


def client_for(*outcomes) -> tuple[ServiceClient, list[httpx.Request]]:
    """Answers with the outcomes in order, then repeats the last one."""
    queued, requests = list(outcomes), []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        outcome = queued.pop(0) if len(queued) > 1 else queued[0]
        if isinstance(outcome, type):
            raise outcome("boom", request=request)
        return httpx.Response(outcome[0], content=outcome[1])

    client = ServiceClient(get_settings(), "http://service.test", httpx.MockTransport(handle))
    return client, requests


@pytest.fixture(autouse=True)
def three_tries(monkeypatch):
    monkeypatch.setenv("SERVICE_MAX_TRIES", "3")


@pytest.mark.parametrize(("status", "body"), [(200, b"{}"), (201, b'{"id": 1}'), (204, b"")])
@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE"])
def test_200_201_and_204_are_a_success(method, status, body):
    client, requests = client_for((status, body))
    assert client._request(method, "t", "/x") == body
    assert len(requests) == 1


@pytest.mark.parametrize("status", [202, 301, 400, 404])
def test_other_statuses_are_still_a_failure(status):
    client, requests = client_for((status, b""))
    with pytest.raises(ServiceError) as raised:
        client._request("GET", "t", "/x")
    assert raised.value.status == status
    assert len(requests) == 1


def test_a_failing_500_on_a_get_is_retried():
    client, requests = client_for((500, b""), (500, b""), (200, b"ok"))
    assert client._request("GET", "t", "/x") == b"ok"
    assert len(requests) == 3


@pytest.mark.parametrize("outcome", [(500, b""), httpx.ReadTimeout])
def test_a_get_is_tried_service_max_tries_times(outcome):
    client, requests = client_for(outcome)
    with pytest.raises(ServiceError):
        client._request("GET", "t", "/x")
    assert len(requests) == 3


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
@pytest.mark.parametrize("outcome", [(500, b""), (503, b""), httpx.ReadTimeout, httpx.ConnectError])
def test_a_write_that_fails_with_a_5xx_or_a_timeout_is_not_retried(method, outcome):
    client, requests = client_for(outcome)
    with pytest.raises(ServiceError):
        client._request(method, "t", "/x", json={"a": 1})
    assert len(requests) == 1
