"""Compatibility checks for reference tool configuration."""

from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from pydantic import ValidationError

from taxtracker.core.config import Settings

if TYPE_CHECKING:
    from pathlib import Path


def test_legacy_dotenv_keeps_reference_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.delenv("W4_THRESHOLD", raising=False)
    data_dir = tmp_path / "reference-data"
    dotenv = tmp_path / ".env"
    dotenv.write_text(
        f"API_PORT=9000\nDEBUG=true\nDATA_DIR={data_dir}\nW4_THRESHOLD=725.00\n",
        encoding="utf-8",
    )
    settings = Settings()
    assert settings.data_dir == data_dir
    assert settings.w4_threshold == Decimal("725.00")

    dotenv.write_text("API_PORT=9000\nW4_THRESHOLD=not-a-number\n", encoding="utf-8")
    with pytest.raises(ValidationError, match="w4_threshold"):
        Settings()
