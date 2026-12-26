import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { apiClient } from "../lib/api/client";
import { suggestMidyearPeriods } from "../lib/calculations/periods";
import { IncomePage } from "./IncomePage";

vi.mock("../lib/api/client", () => ({
  apiClient: {
    listEmployers: vi.fn(),
    listPaychecks: vi.fn(),
    createEmployer: vi.fn(),
    updateEmployer: vi.fn(),
    createPaycheck: vi.fn(),
    deletePaycheck: vi.fn(),
  },
}));

describe("IncomePage", () => {
  it("saves a paycheck when the first employer is created with the form open", async () => {
    const { browserStore, taxTrackerDatabase } = await import("../lib/storage/browserStore");
    await taxTrackerDatabase.delete();
    await taxTrackerDatabase.open();
    vi.mocked(apiClient.listEmployers).mockImplementation(browserStore.listEmployers);
    vi.mocked(apiClient.listPaychecks).mockImplementation(browserStore.listPaychecks);
    vi.mocked(apiClient.createEmployer).mockImplementation(browserStore.createEmployer);
    vi.mocked(apiClient.createPaycheck).mockImplementation(browserStore.createPaycheck);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <IncomePage />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "+ Add paycheck" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add employer" }));
    fireEvent.change(screen.getByPlaceholderText("Employer name"), {
      target: { value: "Synthetic First Employer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add employer" }));
    await screen.findByRole("option", { name: "Synthetic First Employer" });
    fireEvent.change(screen.getByLabelText("Pay date"), { target: { value: "2026-06-15" } });
    fireEvent.change(screen.getByLabelText("Gross wages"), { target: { value: "1200" } });
    fireEvent.click(screen.getByRole("button", { name: "Save paycheck" }));
    await waitFor(async () =>
      expect(await browserStore.listPaychecks(2026)).toEqual([
        expect.objectContaining({
          gross_wages: "1200",
          employer: expect.objectContaining({ name: "Synthetic First Employer" }),
        }),
      ]),
    );
  });

  it("renders the empty paycheck workflow", async () => {
    vi.mocked(apiClient.listEmployers).mockResolvedValue([]);
    vi.mocked(apiClient.listPaychecks).mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <IncomePage />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { name: "W-2 Paychecks" })).toBeInTheDocument();
    expect(await screen.findByText(/No paychecks for/)).toBeInTheDocument();
  });
});

it("shows bonus-inclusive gross and pre-tax deductions beside federal taxable wages", async () => {
  const { browserStore, taxTrackerDatabase } = await import("../lib/storage/browserStore");
  await taxTrackerDatabase.delete();
  await taxTrackerDatabase.open();
  const employer = await browserStore.createEmployer({
    name: "Synthetic Bonus Corp",
    start_date: "2026-01-01",
  });
  const paycheck = await browserStore.createPaycheck({
    employer_id: employer.id,
    pay_date: "2026-01-15",
    gross_wages: "5000",
    bonus: "2000",
    deduction_401k: "700",
  });
  vi.mocked(apiClient.listEmployers).mockResolvedValue([employer]);
  vi.mocked(apiClient.listPaychecks).mockResolvedValue([paycheck]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IncomePage />
    </QueryClientProvider>,
  );
  await screen.findByText("Synthetic Bonus Corp");
  expect(screen.getByRole("columnheader", { name: "Gross including bonuses" })).toBeInTheDocument();
  expect(screen.getAllByText("$7,000.00")).toHaveLength(2);
  expect(screen.getAllByText("$2,000.00")).toHaveLength(2);
  expect(screen.getAllByText("$700.00")).toHaveLength(2);
  expect(screen.getAllByText("$6,300.00")).toHaveLength(4); // taxable and net pay in the row and total
});

it("flags inconsistent bonus withholding without changing the saved paycheck", async () => {
  const { browserStore, taxTrackerDatabase } = await import("../lib/storage/browserStore");
  await taxTrackerDatabase.delete();
  await taxTrackerDatabase.open();
  const employer = await browserStore.createEmployer({
    name: "Synthetic Review Corp",
    start_date: "2026-01-01",
  });
  const paycheck = await browserStore.createPaycheck({
    employer_id: employer.id,
    pay_date: "2026-01-15",
    gross_wages: "5000",
    bonus: "2000",
    medicare: "72.50",
    social_security: "310",
  });
  vi.mocked(apiClient.listEmployers).mockResolvedValue([employer]);
  vi.mocked(apiClient.listPaychecks).mockResolvedValue([paycheck]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IncomePage />
    </QueryClientProvider>,
  );
  await screen.findByText(/Check bonus or withholding entry:/);
  expect((await browserStore.listPaychecks(2026))[0].bonus).toBe("2000");
  expect((await browserStore.listPaychecks(2026))[0].gross_wages).toBe("5000");
});

it("sets and clears a saved employer schedule while keeping its paychecks", async () => {
  const { browserStore, taxTrackerDatabase } = await import("../lib/storage/browserStore");
  await taxTrackerDatabase.delete();
  await taxTrackerDatabase.open();
  const employer = await browserStore.createEmployer({
    name: "Synthetic Scheduled Corp",
    start_date: "2026-01-01",
  });
  const paycheck = await browserStore.createPaycheck({
    employer_id: employer.id,
    pay_date: "2026-06-12",
    gross_wages: "3000",
  });
  vi.mocked(apiClient.listEmployers).mockImplementation(browserStore.listEmployers);
  vi.mocked(apiClient.listPaychecks).mockImplementation(browserStore.listPaychecks);
  vi.mocked(apiClient.updateEmployer).mockImplementation(browserStore.updateEmployer);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IncomePage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit employer schedules" }));
  const start = screen.getByLabelText(/Synthetic Scheduled Corp start date/);
  const end = screen.getByLabelText(/Synthetic Scheduled Corp end date/);
  const cadence = screen.getByLabelText(/Synthetic Scheduled Corp pay frequency/);
  fireEvent.change(start, { target: { value: "2026-06-01" } });
  fireEvent.change(end, { target: { value: "2026-07-01" } });
  fireEvent.change(cadence, { target: { value: "weekly" } });
  fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
  expect(await screen.findByText("Schedule saved.")).toBeInTheDocument();
  expect((await browserStore.listEmployers())[0]).toMatchObject({
    start_date: "2026-06-01",
    end_date: "2026-07-01",
    pay_frequency: "weekly",
  });
  expect((await browserStore.listPaychecks(2026))[0].id).toBe(paycheck.id);
  const periodRequest = { tax_year: 2026, w2_pay_frequency: "biweekly" } as const;
  const asOf = "2026-06-12";
  expect(
    suggestMidyearPeriods(periodRequest, await browserStore.snapshot(2026), asOf)
      .remaining_pay_periods,
  ).toBe(2);

  const backup = await browserStore.exportBackup();
  fireEvent.change(end, { target: { value: "" } });
  fireEvent.change(cadence, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
  await waitFor(async () => {
    const [savedEmployer] = await browserStore.listEmployers();
    expect(savedEmployer.end_date).toBeNull();
    expect(savedEmployer.pay_frequency).toBeUndefined();
  });
  await browserStore.importBackup(backup);
  expect((await browserStore.listEmployers())[0].pay_frequency).toBe("weekly");
  await expect(
    browserStore.importBackup({
      ...backup,
      employers: [{ ...backup.employers[0], pay_frequency: "annually" }],
    }),
  ).rejects.toThrow(/employer pay frequency/i);
  expect((await browserStore.listEmployers())[0].pay_frequency).toBe("weekly");
});

it("can confirm the displayed CSV start date so older imports preserve it", async () => {
  const { browserStore, taxTrackerDatabase } = await import("../lib/storage/browserStore");
  await taxTrackerDatabase.delete();
  await taxTrackerDatabase.open();
  const importPaycheck = (date: string) => {
    const file = new File([], "paychecks.csv");
    Object.defineProperty(file, "text", {
      value: async () => `employer_name,pay_date,gross_wages\nExample Payroll,${date},4000`,
    });
    return browserStore.importCsv("paychecks", file);
  };
  await importPaycheck("2026-12-18");
  vi.mocked(apiClient.listEmployers).mockImplementation(browserStore.listEmployers);
  vi.mocked(apiClient.listPaychecks).mockImplementation(browserStore.listPaychecks);
  vi.mocked(apiClient.updateEmployer).mockImplementation(browserStore.updateEmployer);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IncomePage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Edit employer schedules" }));
  await act(async () => {
    await importPaycheck("2026-09-11");
    await client.invalidateQueries({ queryKey: ["employers"] });
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Example Payroll start date")).toHaveValue("2026-09-11"),
  );
  fireEvent.change(screen.getByLabelText("Example Payroll pay frequency"), {
    target: { value: "weekly" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
  await screen.findByText("Schedule saved.");
  await act(async () => {
    await importPaycheck("2026-08-14");
    await client.invalidateQueries({ queryKey: ["employers"] });
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Example Payroll start date")).toHaveValue("2026-08-14"),
  );

  fireEvent.click(
    screen.getByRole("checkbox", { name: "Keep this start date when importing older paychecks" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
  await screen.findByText("Schedule saved.");
  await importPaycheck("2026-06-19");

  await expect(browserStore.listEmployers()).resolves.toMatchObject([{ start_date: "2026-08-14" }]);
});
