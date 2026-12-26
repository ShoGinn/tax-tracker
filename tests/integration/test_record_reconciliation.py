"""Exercise record reconciliation with typed inputs and reference tax tables."""

from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING

import pytest

from taxtracker.models.browser_records import ReconciliationSnapshot
from taxtracker.services.record_tax_calculator import calculate_taxes_from_records
from taxtracker.services.tax_calculator import TaxCalculator

if TYPE_CHECKING:
    from taxtracker.models.tax_data import TaxReconciliationResponse

pytestmark = pytest.mark.integration


def _calculate(snapshot: dict, calculator: TaxCalculator) -> TaxReconciliationResponse:
    return calculate_taxes_from_records(
        ReconciliationSnapshot.model_validate(snapshot), calculator.tax_year, calculator
    )


def test_reconciles_browser_records(test_calculator: TaxCalculator) -> None:
    data = _calculate(
        {
            "employers": [{"id": 1, "name": "Local Corp", "start_date": "2024-01-01"}],
            "paychecks": [
                {
                    "id": 1,
                    "employer_id": 1,
                    "pay_date": "2024-01-15",
                    "gross_wages": "50000",
                    "deduction_401k": "5000",
                    "federal_withholding": "5000",
                    "social_security": "3100",
                    "medicare": "725",
                }
            ],
            "pensions": [
                {
                    "id": 1,
                    "pay_date": "2024-01-01",
                    "gross_amount": "12000",
                    "pretax_deductions": "1000",
                    "federal_withholding": "1000",
                }
            ],
            "non_taxable_income": [{"id": 1, "pay_date": "2024-01-01", "amount": "6000"}],
            "config": {"filing_status": "single", "age_65_plus": False},
            "options": {
                "filing_status": "single",
                "num_children": 0,
                "use_standard_deduction": True,
                "itemized_deduction_amount": "0",
            },
        },
        test_calculator,
    )
    assert data.w2_gross == 50000
    assert data.w2_pretax_deductions == 5000
    assert data.pension_taxable == 11000
    assert data.non_taxable_income == 6000
    assert data.total_federal_withheld == 6000


def test_reconciliation_uses_explicit_age_and_itemized_options(test_calculator: TaxCalculator) -> None:
    snapshot = {
        "employers": [{"id": 1, "name": "Local Corp", "start_date": "2024-01-01"}],
        "paychecks": [
            {
                "id": 1,
                "employer_id": 1,
                "pay_date": "2024-01-15",
                "gross_wages": "80000",
                "federal_withholding": "10000",
            }
        ],
        "pensions": [],
        "non_taxable_income": [],
        "config": {"filing_status": "single", "age_65_plus": False},
    }
    standard = _calculate(
        {
            **snapshot,
            "options": {
                "filing_status": "single",
                "age_65_plus": True,
                "use_standard_deduction": True,
            },
        },
        test_calculator,
    )
    itemized = _calculate(
        {
            **snapshot,
            "options": {
                "filing_status": "single",
                "age_65_plus": False,
                "use_standard_deduction": False,
                "itemized_deduction_amount": "30000",
            },
        },
        test_calculator,
    )

    assert standard.deduction_amount == 16550
    assert itemized.deduction_amount == 30000


@pytest.mark.parametrize(
    ("withheld", "expected", "status"), [("7204", "1300", "REFUND"), ("5204", "-700", "OWED"), ("5904", "0", "EVEN")]
)
def test_2026_federal_balance_excludes_payroll_taxes(withheld: str, expected: str, status: str) -> None:
    """IRS RP 2025-32: MFJ $90,000 taxable -> $2,480 + $7,824; less two $2,200 credits."""

    result = _calculate(
        {
            "paychecks": [
                {
                    "id": 1,
                    "employer_id": 1,
                    "pay_date": "2026-01-15",
                    "gross_wages": "110000",
                    "bonus": "12200",
                    "deduction_401k": "10000",
                    "federal_withholding": withheld,
                    "social_security": "1",
                    "medicare": "1",
                }
            ],
            "pensions": [{"id": 1, "pay_date": "2026-01-01", "gross_amount": "12000", "pretax_deductions": "2000"}],
            "non_taxable_income": [{"id": 1, "pay_date": "2026-01-01", "amount": "6000"}],
            "options": {"filing_status": "married_filing_jointly", "num_children": 2},
        },
        TaxCalculator(tax_year=2026),
    )
    # $122,200 + $12,000 - $10,000 - $2,000 - $32,200 = $90,000.
    assert result.taxable_income == 90000
    assert result.federal_tax_owed == 10304
    assert result.total_tax_liability == 5904
    assert result.refund_or_owed == Decimal(expected)
    assert result.result_status == status
    assert sum(Decimal(str(b["taxable_amount"])) for b in result.breakdown_by_bracket) == 90000
    assert sum(Decimal(str(b["tax_amount"])) for b in result.breakdown_by_bracket) == 10304
