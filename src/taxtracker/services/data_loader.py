"""Data loader service for tax brackets and FICA limits."""

import json
from typing import Any

from taxtracker.core.config import DataFileType, settings
from taxtracker.core.exceptions import DataLoadError
from taxtracker.models.tax_data import FICALimits, TaxBrackets


def _load_json_file(file_type: DataFileType, year: int) -> dict[str, Any]:
    """Generic function to load a JSON data file.

    Args:
        file_type: Type of data file to load
        year: Tax year

    Returns:
        Data dictionary from JSON file

    Raises:
        DataLoadError: If file not found or invalid JSON
    """
    filepath = settings.get_data_file(file_type, year)

    if not filepath.exists():
        raise DataLoadError(
            f"{file_type.value} file not found for {year}",
            details={"year": year, "expected_path": str(filepath)},
        )

    try:
        with filepath.open() as f:
            data: dict[str, Any] = json.load(f)
            return data
    except json.JSONDecodeError as e:
        raise DataLoadError(
            f"Invalid JSON in {file_type.value} file for {year}",
            details={"year": year, "error": str(e)},
        ) from e


def load_tax_brackets(year: int) -> dict[str, Any]:
    """Load tax brackets for a given year.

    Args:
        year: Tax year

    Returns:
        Tax brackets data dictionary

    Raises:
        DataLoadError: If file not found or invalid
    """
    return _load_json_file(DataFileType.TAX_BRACKETS, year)


def load_fica_limits(year: int) -> dict[str, Any]:
    """Load FICA limits for a given year.

    Args:
        year: Tax year

    Returns:
        FICA limits data dictionary

    Raises:
        DataLoadError: If file not found or invalid
    """
    return _load_json_file(DataFileType.FICA_LIMITS, year)


def get_available_years() -> list[int]:
    """Get list of years with available tax data.

    Returns:
        Sorted list of years with tax bracket files
    """
    data_dir = settings.data_dir
    tax_files = list(data_dir.glob("tax_brackets_*.json"))
    return sorted([int(f.stem.split("_")[-1]) for f in tax_files])


def load_tax_brackets_model(year: int) -> TaxBrackets:
    """Load and validate tax brackets for a given year.

    This is the primary entry point for loading tax bracket data.
    It loads the JSON file, validates the structure, and returns
    a TaxBrackets model instance.

    Args:
        year: Tax year

    Returns:
        Validated TaxBrackets object

    Raises:
        DataLoadError: If file not found or validation fails
    """
    data = load_tax_brackets(year)
    try:
        return TaxBrackets(**data)
    except Exception as e:
        raise DataLoadError(
            f"Failed to construct TaxBrackets model for {year}: {e}",
            details={"year": year, "error": str(e)},
        ) from e


def load_fica_limits_model(year: int) -> FICALimits:
    """Load and validate FICA limits for a given year.

    This is the primary entry point for loading FICA limits data.
    It loads the JSON file, validates the structure, and returns
    a FICALimits model instance.

    Args:
        year: Tax year

    Returns:
        Validated FICALimits object

    Raises:
        DataLoadError: If file not found or validation fails
    """
    data = load_fica_limits(year)
    try:
        return FICALimits(**data)
    except Exception as e:
        raise DataLoadError(
            f"Failed to construct FICALimits model for {year}: {e}",
            details={"year": year, "error": str(e)},
        ) from e
