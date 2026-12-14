import { describe, expect, it } from "vitest";
import { importCsv, importFile, importRows } from "./import";

const headers = ["question", "option_a", "option_b", "option_c", "option_d", "correct_answer", "seconds"];
const row = ["Capital of France?", "Paris", "Rome", "", "", "A", "30"];

describe("host questionnaire import", () => {
  it("reads CSV quoting, multiline questions, BOM, and blank rows", () => {
    const csv = '\uFEFFquestion,option_a,option_b,correct_answer,seconds\r\n"Pick a city,\nplease","Paris, France",Rome,A,20\r\n\r\n';
    expect(importCsv(csv)).toEqual([{
      text: "Pick a city,\nplease", options: ["Paris, France", "Rome"], correct: 0, seconds: 20,
    }]);
  });

  it("maps Excel-style numeric cells and reordered headers with an answer text", () => {
    expect(importRows([
      ["Correct Answer", "Option B", "Question", "Option A", "Seconds"],
      [4, 4, "2 + 2?", 3, 15],
    ])).toEqual([{ text: "2 + 2?", options: ["3", "4"], correct: 1, seconds: 15 }]);
  });

  it("accepts optional trailing options and defaults only a blank timer to 30", () => {
    expect(importRows([headers, [...row.slice(0, 6), ""]])[0]).toEqual({
      text: "Capital of France?", options: ["Paris", "Rome"], correct: 0, seconds: 30,
    });
    expect(() => importRows([headers, [...row.slice(0, 6), "no timer"]])).toThrow("Row 2");
    expect(() => importRows([headers, [...row.slice(0, 6), "4"]])).toThrow("5-120");
  });

  it("rejects missing, duplicated, or unrecognized headers", () => {
    expect(() => importRows([["question"], ["Example"]])).toThrow("Missing columns");
    expect(() => importRows([[...headers, "QUESTION"], row])).toThrow("duplicate");
    expect(() => importRows([[...headers, "answers"], row])).toThrow("Unrecognized");
  });

  it("reports invalid question rows instead of importing a partial quiz", () => {
    expect(() => importRows([headers, row, ["Bad", "Same", " same ", "", "", "A", "30"]])).toThrow("Row 3: Answer options must be distinct");
    expect(() => importRows([headers, ["Bad", "A", "B", "", "D", "D", "30"]])).toThrow("Row 2");
    expect(() => importRows([headers, [...row.slice(0, 5), "D", "30"]])).toThrow("Row 2");
    expect(() => importRows([headers, [...row, "Unexpected"]])).toThrow("more values");
    expect(() => importRows([headers, [new Date(), ...row.slice(1)]])).toThrow("dates");
  });

  it("rejects malformed CSV, empty files, and imports over 50 questions", () => {
    expect(() => importCsv('question,option_a,option_b,correct_answer\n"Unclosed,A,B,A')).toThrow("CSV could not be read");
    expect(() => importRows([[], [""]])).toThrow("empty");
    expect(() => importRows([headers])).toThrow("no questions");
    expect(() => importRows([headers, ...Array.from({ length: 51 }, () => row)])).toThrow("50");
  });

  it("reads selected CSV files and rejects unsupported formats or oversized files", async () => {
    const file = new File([`${headers.join(",")}\n${row.join(",")}`], "test.CSV");
    expect(await importFile(file)).toHaveLength(1);
    await expect(importFile(new File(["test"], "old.xls"))).rejects.toThrow("Legacy .xls");
    await expect(importFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "large.csv"))).rejects.toThrow("2 MB");
  });
});
