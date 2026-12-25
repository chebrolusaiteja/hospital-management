import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import app as hms


def test_csrf_required_on_api_post():
    client = hms.app.test_client()
    res = client.post("/api/logout")
    assert res.status_code == 403
    assert "CSRF" in res.get_json()["error"]


def test_unauthenticated_api_returns_401():
    client = hms.app.test_client()
    res = client.get("/api/patients")
    assert res.status_code == 401


def test_login_page_has_all_4_portals():
    client = hms.app.test_client()
    res = client.get("/login")
    assert res.status_code == 200
    html = res.get_data(as_text=True)
    for portal in ("Admin Portal", "Doctor Portal", "Patient Portal", "Receptionist Portal"):
        assert portal in html
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"


def test_input_validation_bounds():
    import pytest
    with pytest.raises(ValueError):
        hms.parse_age(-5)
    with pytest.raises(ValueError):
        hms.parse_fee(-10)
    with pytest.raises(ValueError):
        hms.parse_priority(15)
    assert hms.parse_age("30") == 30
    assert hms.parse_fee("50.5") == 50.5
    assert hms.parse_priority("3") == 3
