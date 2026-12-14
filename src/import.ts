import Papa from "papaparse";
import { readSheet } from "read-excel-file/web-worker";
import { GameError, validateQuiz, type Question, type Quiz } from "./game";

const columns = ["question", "option_a", "option_b", "option_c", "option_d", "correct_answer", "seconds", "quizbeam_export"];
const required = ["question", "option_a", "option_b", "correct_answer"];
const maxFileSize = 2 * 1024 * 1024;

function cell(value: unknown, row: number): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  throw new GameError(`Row ${row}: use text or numbers, not dates or other cell types.`);
}

export function importRows(rows: readonly (readonly unknown[])[]): Question[] {
  const first = rows.findIndex(row => row.some(value => value !== null && value !== undefined && String(value).trim() !== ""));
  if (first < 0) throw new GameError("The file is empty. Use the import template.");
  const headers = rows[first]!.map(value => cell(value, first + 1).replace(/^\uFEFF/, "").toLowerCase().replace(/[\s-]+/g, "_"));
  while (headers.at(-1) === "") headers.pop();
  if (new Set(headers).size !== headers.length) throw new GameError("The file has duplicate column headers.");
  const missing = required.filter(name => !headers.includes(name));
  if (missing.length) throw new GameError(`Missing columns: ${missing.join(", ")}. Use the import template.`);
  const unexpected = headers.filter(name => !columns.includes(name));
  if (unexpected.length) throw new GameError(`Unrecognized columns: ${unexpected.map(name => name || "(blank)").join(", ")}.`);
  const questions: Question[] = [];
  for (let i = first + 1; i < rows.length; i++) {
    const values = rows[i]!.map(value => cell(value, i + 1));
    if (values.every(value => value === "")) continue;
    if (values.slice(headers.length).some(value => value !== "")) {
      throw new GameError(`Row ${i + 1}: there are more values than column headers.`);
    }
    if (questions.length === 50) throw new GameError("Import at most 50 questions at a time.");
    const get = (name: string) => values[headers.indexOf(name)] ?? "";
    const exportMarker = get("quizbeam_export");
    if (exportMarker !== "" && exportMarker !== "1") throw new GameError(`Row ${i + 1}: unrecognized quizbeam_export value.`);
    // Only our marked exports reverse the apostrophes used for spreadsheet safety.
    const text = (name: string) => {
      const value = get(name);
      return exportMarker === "1" && /^'[=+\-@\t\r\n']/.test(value) ? value.slice(1) : value;
    };
    const options = ["a", "b", "c", "d"].map(letter => text(`option_${letter}`));
    while (options.at(-1) === "") options.pop();
    const correctAnswer = get("correct_answer");
    const correct = /^[a-d]$/i.test(correctAnswer)
      ? correctAnswer.toUpperCase().charCodeAt(0) - 65
      : options.findIndex(option => option.toLowerCase() === correctAnswer.toLowerCase());
    const secondsText = get("seconds");
    const seconds = secondsText === "" ? 30 : /^\d+$/.test(secondsText) ? Number(secondsText) : NaN;
    const question: Question = { text: text("question"), options, correct, seconds };
    try {
      questions.push(validateQuiz({ title: "Import", questions: [question] }).questions[0]!);
    } catch (error) {
      if (error instanceof GameError) throw new GameError(`Row ${i + 1}: ${error.message}`);
      throw error;
    }
  }
  if (!questions.length) throw new GameError("The file has headers but no questions.");
  return questions;
}

export function importCsv(text: string): Question[] {
  const parsed = Papa.parse<string[]>(text, { delimiter: ",", skipEmptyLines: false });
  if (parsed.errors.length) {
    const error = parsed.errors[0]!;
    throw new GameError(`CSV could not be read${error.row === undefined ? "" : ` at row ${error.row + 1}`}: ${error.message}`);
  }
  return importRows(parsed.data);
}

export function exportCsv(quiz: Quiz): string {
  const validated = validateQuiz(quiz);
  return Papa.unparse({
    fields: columns,
    data: validated.questions.map(q => [
      q.text, ...Array.from({ length: 4 }, (_, i) => q.options[i] ?? ""),
      String.fromCharCode(65 + q.correct), q.seconds, "1",
    ]),
  }, { escapeFormulae: /^[=+\-@\t\r\n']/ });
}

export async function importFile(file: File): Promise<Question[]> {
  if (!/\.(csv|xlsx)$/i.test(file.name)) throw new GameError("Choose a CSV or Excel .xlsx file. Legacy .xls files are not supported.");
  if (file.size > maxFileSize) throw new GameError("The import file must be 2 MB or smaller.");
  if (/\.csv$/i.test(file.name)) return importCsv(await file.text());
  let rows: readonly (readonly unknown[])[];
  try {
    rows = await readSheet(file);
  } catch (error) {
    throw new GameError(`Excel file could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  return importRows(rows);
}
