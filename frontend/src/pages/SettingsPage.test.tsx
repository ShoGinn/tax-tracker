import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../lib/api/client";
import { browserStore, taxTrackerDatabase } from "../lib/storage/browserStore";
import { SettingsPage } from "./SettingsPage";

vi.mock("../lib/api/client", () => ({
  apiClient: { getConfig: vi.fn(), updateConfig: vi.fn() },
}));

const config = {
  filing_status: "single" as const,
  num_children: 0,
  use_standard_deduction: true,
  itemized_deduction_amount: "0",
  age_65_plus: false,
  w2_pay_frequency: "monthly" as const,
};

describe("SettingsPage", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([{ sha: "0123456789abcdef0123456789abcdef01234567" }, { sha: undefined }])(
    "shows the build label only when a commit is supplied ($sha)",
    async ({ sha }) => {
      vi.stubEnv("VITE_BUILD_SHA", sha);
      vi.mocked(apiClient.getConfig).mockResolvedValue(config);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <SettingsPage />
        </QueryClientProvider>,
      );

      await screen.findByRole("heading", { name: "Browser Data" });
      const buildLabel = screen.queryByText(/^Build /);
      if (sha) {
        const abbreviation = buildLabel?.textContent?.slice("Build ".length) ?? "";
        expect(abbreviation).toMatch(/^[0-9a-f]{7,}$/);
        expect(abbreviation.length).toBeLessThan(sha.length);
        expect(sha.startsWith(abbreviation)).toBe(true);
      } else {
        expect(buildLabel).not.toBeInTheDocument();
      }
    },
  );

  it("requires confirmation before replacing browser records and supports keyboard selection", async () => {
    const user = userEvent.setup();
    await taxTrackerDatabase.delete();
    await taxTrackerDatabase.open();
    const emptyBackup = await browserStore.exportBackup();
    const employer = await browserStore.createEmployer({
      name: "Newer employer",
      start_date: "2026-01-01",
    });
    await browserStore.createPaycheck({
      employer_id: employer.id,
      pay_date: "2026-01-15",
      gross_wages: "1000",
    });
    const snapshot = await browserStore.snapshot();
    vi.mocked(apiClient.getConfig).mockResolvedValue(config);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <SettingsPage />
      </QueryClientProvider>,
    );
    const file = new File([], "older.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: async () => JSON.stringify(emptyBackup) });
    const exportButton = await screen.findByRole("button", { name: "Export Backup" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const openPicker = vi.spyOn(input, "click");
    exportButton.focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Choose Backup" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(openPicker).toHaveBeenCalledOnce();
    await user.upload(input, file);

    const replace = await screen.findByRole("button", { name: "Replace Local Data" });
    expect(screen.getByText(/older\.json/)).toBeInTheDocument();
    expect(replace).toHaveAccessibleDescription(/deletes the records and settings/i);
    await expect(browserStore.snapshot()).resolves.toEqual(snapshot);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(browserStore.snapshot()).resolves.toEqual(snapshot);

    await user.upload(input, file);
    await screen.findByRole("button", { name: "Replace Local Data" });
    await user.click(screen.getByRole("button", { name: "Replace Local Data" }));
    expect(await screen.findByText("Backup restored in this browser.")).toBeInTheDocument();
    await expect(browserStore.listPaychecks()).resolves.toEqual([]);
    expect(replace).not.toBeInTheDocument();
  });

  it("accepts one backup selection while a file is being read", async () => {
    await taxTrackerDatabase.delete();
    await taxTrackerDatabase.open();
    const backup = await browserStore.exportBackup();
    vi.mocked(apiClient.getConfig).mockResolvedValue(config);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <SettingsPage />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Export Backup" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    let finishRead!: (input: string) => void;
    const reading = new Promise<string>((resolve) => {
      finishRead = resolve;
    });
    const first = new File([], "first.json", { type: "application/json" });
    const later = new File([], "later.json", { type: "application/json" });
    Object.defineProperty(first, "text", { value: () => reading });
    const readLater = vi.fn(async () => JSON.stringify(backup));
    Object.defineProperty(later, "text", { value: readLater });

    fireEvent.change(input, { target: { files: [first] } });
    expect(screen.getByRole("button", { name: "Choose Backup" })).toBeDisabled();
    fireEvent.change(input, { target: { files: [later] } });
    finishRead(JSON.stringify(backup));
    expect(await screen.findByText(/first\.json/)).toBeInTheDocument();
    expect(readLater).not.toHaveBeenCalled();
    expect(screen.queryByText(/later\.json/)).not.toBeInTheDocument();
  });

  it("loads and persists age and dependent settings", async () => {
    vi.mocked(apiClient.getConfig).mockResolvedValue(config);
    vi.mocked(apiClient.updateConfig).mockResolvedValue({
      ...config,
      num_children: 2,
      age_65_plus: true,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SettingsPage />
      </QueryClientProvider>,
    );

    await userEvent.clear(await screen.findByLabelText("Qualifying Children"));
    await userEvent.type(screen.getByLabelText("Qualifying Children"), "2");
    await userEvent.click(screen.getByLabelText(/Age 65 or older/));
    await userEvent.click(screen.getByRole("button", { name: "Save Settings" }));

    await waitFor(() =>
      expect(apiClient.updateConfig).toHaveBeenCalledWith(
        expect.objectContaining({ num_children: 2, age_65_plus: true }),
      ),
    );
  });
});
