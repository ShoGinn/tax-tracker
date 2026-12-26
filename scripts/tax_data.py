"""Read and validate the tax tables shared by the browser and data checks."""

from decimal import Decimal
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel, Field, field_validator

DATA_DIR = Path(__file__).resolve().parents[1] / "tax-data"


class FilingStatus(StrEnum):
    """Tax filing status options."""

    SINGLE = "single"
    MARRIED_FILING_JOINTLY = "married_filing_jointly"
    MARRIED_FILING_SEPARATELY = "married_filing_separately"
    HEAD_OF_HOUSEHOLD = "head_of_household"


class TaxBracket(BaseModel):
    """Individual tax bracket definition.

    Represents a single step in the progressive tax schedule.
    The threshold is the upper limit of this bracket (the income level where the rate applies up to)
    The rate applies to all income from the previous bracket's
    threshold up to this bracket's threshold
    For the highest bracket, threshold should be None.

    """

    threshold: Decimal | None = Field(
        None, description="Upper limit of this bracket (None for highest/infinite bracket)"
    )
    rate: Decimal = Field(..., ge=0, le=1, description="Tax rate as decimal (e.g., 0.22 for 22%)")


class StandardDeductions(BaseModel):
    """Standard deduction amounts by filing status."""

    amounts: dict[FilingStatus, Decimal]
    additional_age_65_plus: dict[str, Decimal]

    @field_validator("amounts", mode="after")
    @classmethod
    def validate_amount_keys(cls, value: dict[FilingStatus, Decimal]) -> dict[FilingStatus, Decimal]:
        """Ensure every filing status has a standard deduction."""

        missing_statuses = [status for status in FilingStatus if status not in value]
        if missing_statuses:
            missing_labels = ", ".join(status.value for status in missing_statuses)
            raise ValueError(f"Missing standard deductions for filing statuses: {missing_labels}")
        return value


class ChildTaxCredit(BaseModel):
    """Child tax credit configuration.

    IRS phase-out: credit is reduced by $50 for every $1,000 (or fraction thereof)
    of AGI over the phase-out threshold for the filing status.
    """

    amount_per_child: Decimal
    refundable_portion: Decimal
    phase_out_threshold: dict[FilingStatus, Decimal]
    phase_out_rate: Decimal = Field(
        default=Decimal(50),
        description="Reduction per $1,000 of AGI over threshold",
    )


class TaxBrackets(BaseModel):
    """Complete tax bracket data for a tax year."""

    tax_year: int
    last_updated: str
    source: str
    notes: str | None = None
    tax_brackets: dict[FilingStatus, list[TaxBracket]]
    standard_deductions: StandardDeductions
    child_tax_credit: ChildTaxCredit

    @field_validator("tax_brackets", mode="after")
    @classmethod
    def validate_bracket_keys(cls, value: dict[FilingStatus, list[TaxBracket]]) -> dict[FilingStatus, list[TaxBracket]]:
        """Ensure every filing status has a bracket set."""

        missing_statuses = [status for status in FilingStatus if status not in value]
        if missing_statuses:
            missing_labels = ", ".join(status.value for status in missing_statuses)
            raise ValueError(f"Missing tax brackets for filing statuses: {missing_labels}")
        return value


class SocialSecurityTax(BaseModel):
    """Social Security tax configuration."""

    employee_rate: Decimal
    employer_rate: Decimal
    total_rate: Decimal
    wage_base_limit: Decimal
    max_employee_tax: Decimal
    max_employer_tax: Decimal
    max_combined_tax: Decimal


class MedicareTax(BaseModel):
    """Medicare tax configuration."""

    employee_rate: Decimal
    employer_rate: Decimal
    total_rate: Decimal
    wage_base_limit: Decimal | None
    note: str


class AdditionalMedicareTax(BaseModel):
    """Additional Medicare tax for high earners."""

    rate: Decimal
    employer_match: bool
    thresholds: dict[str, Decimal]
    note: str


class FICALimits(BaseModel):
    """FICA (Social Security and Medicare) tax limits and rates."""

    tax_year: int
    last_updated: str
    source: str
    social_security: SocialSecurityTax
    medicare: MedicareTax
    additional_medicare: AdditionalMedicareTax
    combined_rates: dict[str, Decimal]


def get_available_years() -> list[int]:
    """List years with federal tax bracket files."""
    return sorted(int(path.stem.removeprefix("tax_brackets_")) for path in DATA_DIR.glob("tax_brackets_*.json"))


def load_tax_brackets_model(year: int) -> TaxBrackets:
    """Read and validate the federal tax brackets for the requested year."""
    path = DATA_DIR / f"tax_brackets_{year}.json"
    return TaxBrackets.model_validate_json(path.read_bytes())


def load_fica_limits_model(year: int) -> FICALimits:
    """Read and validate the payroll tax limits for the requested year."""
    path = DATA_DIR / f"fica_limits_{year}.json"
    return FICALimits.model_validate_json(path.read_bytes())
