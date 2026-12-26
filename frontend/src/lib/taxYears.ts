import { getAvailableYears } from "./calculations/tax";

export const taxYears = getAvailableYears().available_years;
const calendarYear = new Date().getFullYear();
export const selectedTaxYear = taxYears.includes(calendarYear)
  ? calendarYear
  : Math.max(...taxYears);
