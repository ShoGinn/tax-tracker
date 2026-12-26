"""Exercise explicit projection scenarios with the reference tax calculator."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest

from taxtracker.models.tax_data import FilingStatus
from taxtracker.services.projections import project_from_ytd

if TYPE_CHECKING:
    from taxtracker.services.tax_calculator import TaxCalculator

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    ("is_current_year", "w2", "pension", "benefits", "withholding"),
    [(True, 20000, 6000, 2000, 2700), (False, 5000, 2000, 1000, 700)],
)
def test_projects_each_recorded_income_and_withholding_stream(
    test_calculator: TaxCalculator,
    *,
    is_current_year: bool,
    w2: int,
    pension: int,
    benefits: int,
    withholding: int,
) -> None:
    result = project_from_ytd(
        test_calculator,
        year=2024,
        filing_status=FilingStatus.SINGLE,
        num_children=0,
        age_65_plus=False,
        use_standard_deduction=True,
        itemized_deduction_amount=Decimal(0),
        ytd_w2_gross=Decimal(5000),
        ytd_w2_pretax=Decimal(0),
        ytd_pension_gross=Decimal(2000),
        ytd_pension_pretax=Decimal(100),
        ytd_va_income=Decimal(1000),
        ytd_w2_federal_withheld=Decimal(600),
        ytd_pension_federal_withheld=Decimal(100),
        paycheck_count=1,
        pension_count=1,
        non_taxable_count=1,
        remaining_pay_periods=3,
        remaining_pension_periods=2,
        remaining_non_taxable_periods=1,
        is_current_year=is_current_year,
        as_of_date=date(2024, 10, 1),
    )
    projected = result["projected"]
    assert Decimal(result["ytd"]["federal_withheld"]) == 700
    assert Decimal(projected["w2_gross"]) == w2
    assert Decimal(projected["pension_gross"]) == pension
    assert Decimal(projected["pension_taxable"]) == pension * Decimal("0.95")
    assert Decimal(projected["va_income"]) == benefits
    assert Decimal(projected["estimated_withholding"]) == withholding
    assert Decimal(projected["estimated_refund_or_owed"]) == withholding - Decimal(projected["federal_tax_liability"])
