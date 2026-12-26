import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.protocol import SUPPORTED_LANGUAGE_CODES
from app.funasr.adapter import FakeStreamingAdapter
from app.main import create_app


WEB_DIR = Path(__file__).parents[1] / "app" / "web"


@pytest.mark.parametrize(
    ("path", "content_type"),
    [
        ("/", "text/html"),
        ("/style.css", "text/css"),
        ("/app.js", "javascript"),
        ("/transcript.js", "javascript"),
        ("/pcm-worklet.js", "javascript"),
    ],
)
def test_web_client_files_are_served(path: str, content_type: str):
    client = TestClient(create_app(adapter=FakeStreamingAdapter()))

    response = client.get(path)

    assert response.status_code == 200
    assert content_type in response.headers["content-type"]


def test_web_client_does_not_shadow_the_api():
    client = TestClient(create_app(adapter=FakeStreamingAdapter()))

    assert client.get("/health").json()["backend_ready"] is True


def test_web_client_languages_match_the_protocol():
    source = (WEB_DIR / "app.js").read_text()
    declaration = re.search(r"const LANGUAGES = \[(.*?)\];", source, re.DOTALL)

    assert declaration is not None
    assert set(re.findall(r'"(\w+)"', declaration.group(1))) == SUPPORTED_LANGUAGE_CODES
