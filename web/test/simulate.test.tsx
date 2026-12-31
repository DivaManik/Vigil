// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Page from "../src/app/(site)/simulate/page.tsx";
import data from "../src/data/simulation.json";

describe("simulate", () => {
  it("features three periods, one of them with the profit lock firing and one losing, each with a caption", () => {
    expect(data.featured.map((f) => f.id)).toEqual(["crash-2022", "run-up-and-crash", "crash-and-recovery"]);
    expect(data.featured[1]!.vigil.sharesSoldIntoSavings).toBeGreaterThan(0);
    render(<Page />);
    const captions = ["2022 crash", "Run-up, then crash", "Crash, then recovery"].map((tab) => {
      fireEvent.click(screen.getByRole("button", { name: tab }));
      return screen.getByTestId("caption").textContent;
    });
    expect(captions).toHaveLength(3);
    expect(captions[1]).toContain("in a rally alone, such as 2023");
    expect(captions[1]).toContain("312.9% against 343.2%");
    expect(captions[2]).toContain("Vigil did worse");
  });
});
