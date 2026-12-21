import { describe, expect, it } from "vitest";

import { formatDateForWriteBack, parseDateText } from "./dates";

describe("content-source free-text dates (#22)", () => {
  it("parses ongoing markers as current", () => {
    for (const raw of ["Present", "present", "CURRENT", "Ongoing", "Now", "today"]) {
      expect(parseDateText(raw)).toEqual({ year: null, month: null, current: true });
    }
  });

  it("parses year-only, ISO year-month, full ISO dates, and slash month/year", () => {
    expect(parseDateText("2022")).toEqual({ year: 2022, month: null, current: false });
    expect(parseDateText("2022-01")).toEqual({ year: 2022, month: 1, current: false });
    expect(parseDateText("2022/9")).toEqual({ year: 2022, month: 9, current: false });
    expect(parseDateText("2022-04-15")).toEqual({ year: 2022, month: 4, current: false });
    expect(parseDateText("03/2021")).toEqual({ year: 2021, month: 3, current: false });
    expect(parseDateText("12-2020")).toEqual({ year: 2020, month: 12, current: false });
  });

  it("parses short and full month names in either order", () => {
    expect(parseDateText("Jan 2022")).toEqual({ year: 2022, month: 1, current: false });
    expect(parseDateText("January 2022")).toEqual({ year: 2022, month: 1, current: false });
    expect(parseDateText("Sept. 2021")).toEqual({ year: 2021, month: 9, current: false });
    expect(parseDateText("March, 2020")).toEqual({ year: 2020, month: 3, current: false });
    expect(parseDateText("2023 Nov")).toEqual({ year: 2023, month: 11, current: false });
  });

  it("parses season and year", () => {
    expect(parseDateText("Spring 2021")).toEqual({ year: 2021, month: 3, current: false });
    expect(parseDateText("Summer 2021")).toEqual({ year: 2021, month: 6, current: false });
    expect(parseDateText("Fall 2021")).toEqual({ year: 2021, month: 9, current: false });
    expect(parseDateText("Autumn 2021")).toEqual({ year: 2021, month: 9, current: false });
    expect(parseDateText("Winter 2021")).toEqual({ year: 2021, month: 12, current: false });
  });

  it("handles empty and unparseable text gracefully without throwing", () => {
    expect(parseDateText("")).toEqual({ year: null, month: null, current: false });
    expect(parseDateText("   ")).toEqual({ year: null, month: null, current: false });
    expect(parseDateText("Early 2020s")).toEqual({ year: null, month: null, current: false });
    expect(parseDateText("2022-13")).toEqual({ year: null, month: null, current: false });
  });

  it("keeps the original raw format when writing back unchanged dates", () => {
    expect(formatDateForWriteBack(2022, 1, false, "Jan 2022")).toBe("Jan 2022");
    expect(formatDateForWriteBack(2022, 1, false, "2022-01")).toBe("2022-01");
    expect(formatDateForWriteBack(2022, 1, false, "January 2022")).toBe("January 2022");
    expect(formatDateForWriteBack(2021, 6, false, "Summer 2021")).toBe("Summer 2021");
    expect(formatDateForWriteBack(2020, null, false, "2020")).toBe("2020");
    expect(formatDateForWriteBack(null, null, true, "Ongoing")).toBe("Ongoing");
    expect(formatDateForWriteBack(null, null, false, "Early 2020s")).toBe("Early 2020s");
  });

  it("formats updated dates in the style of the original raw string when changed", () => {
    expect(formatDateForWriteBack(2023, 5, false, "2022-01")).toBe("2023-05");
    expect(formatDateForWriteBack(2023, 3, false, "2022/09")).toBe("2023/03");
    expect(formatDateForWriteBack(2023, 3, false, "2022/9")).toBe("2023/3");
    expect(formatDateForWriteBack(2023, 3, false, "2022-04-15")).toBe("2023-03-01");
    expect(formatDateForWriteBack(2023, 5, false, "Jan 2022")).toBe("May 2023");
    expect(formatDateForWriteBack(2023, 5, false, "January 2022")).toBe("May 2023");
    expect(formatDateForWriteBack(2023, 11, false, "January 2022")).toBe("November 2023");
    expect(formatDateForWriteBack(2023, 11, false, "June 2022")).toBe("November 2023");
    expect(formatDateForWriteBack(2023, 11, false, "July 2022")).toBe("November 2023");
    expect(formatDateForWriteBack(2023, 4, false, "2022 Nov")).toBe("2023 Apr");
    expect(formatDateForWriteBack(2023, 4, false, "2022 November")).toBe("2023 April");
    expect(formatDateForWriteBack(2023, 4, false, "2022 June")).toBe("2023 April");
    expect(formatDateForWriteBack(2023, 11, false, "01/2022")).toBe("11/2023");
    expect(formatDateForWriteBack(2023, 3, false, "09/2022")).toBe("03/2023");
    expect(formatDateForWriteBack(2023, 3, false, "9/2022")).toBe("3/2023");
    expect(formatDateForWriteBack(2023, 3, false, "09-2022")).toBe("03-2023");
    expect(formatDateForWriteBack(2023, null, false, "2022")).toBe("2023");
    expect(formatDateForWriteBack(null, null, true, "2022-01")).toBe("Present");
    expect(formatDateForWriteBack(2023, 4, false, undefined)).toBe("Apr 2023");
    expect(formatDateForWriteBack(null, null, false, undefined)).toBe("");
  });
});
