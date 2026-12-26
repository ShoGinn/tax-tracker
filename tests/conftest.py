"""Pytest configuration and reference calculation fixtures."""

import sys
from pathlib import Path

import pytest
from fixtures.irs_test_data import get_irs_test_data

from taxtracker.services.tax_calculator import TaxCalculator

tests_dir = Path(__file__).parent
sys.path.insert(0, str(tests_dir))


@pytest.fixture
def test_calculator() -> TaxCalculator:
    """Get a TaxCalculator with IRS-verified 2024 test data.

    Uses real IRS 2024 data for testing.
    Tests can verify calculations without depending on external JSON files.
    """
    brackets, fica = get_irs_test_data(2024)
    return TaxCalculator(tax_year=2024, tax_brackets=brackets, fica_limits=fica)


@pytest.fixture
def irs_2024_calculator() -> TaxCalculator:
    """Get a TaxCalculator with actual IRS 2024 data.

    Uses real IRS Publication 17 data for integration testing.
    """
    brackets, fica = get_irs_test_data(2024)
    return TaxCalculator(tax_year=2024, tax_brackets=brackets, fica_limits=fica)
