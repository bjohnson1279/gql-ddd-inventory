import { PassThrough } from "stream";

const mockWriteFile = jest.fn().mockResolvedValue(undefined);
const mockAddRow = jest.fn();
const mockAddWorksheet = jest.fn(() => ({ columns: [], addRow: mockAddRow }));

jest.mock(
  "exceljs",
  () => ({
    __esModule: true,
    default: {
      Workbook: jest.fn(() => ({
        addWorksheet: mockAddWorksheet,
        xlsx: { writeFile: mockWriteFile },
      })),
    },
  }),
  { virtual: true }
);

jest.mock(
  "pdfkit",
  () => ({
    __esModule: true,
    default: jest.fn(() => {
      let target: PassThrough | null = null;
      const doc: any = {
        pipe: jest.fn((s: PassThrough) => {
          target = s;
          return s;
        }),
        fontSize: jest.fn(() => doc),
        text: jest.fn(() => doc),
        moveDown: jest.fn(() => doc),
        end: jest.fn(() => {
          target?.end("PDF-BYTES");
        }),
      };
      return doc;
    }),
  }),
  { virtual: true }
);

jest.mock(
  "fast-csv",
  () => ({
    format: jest.fn(() => new PassThrough({ objectMode: true })),
  }),
  { virtual: true }
);

jest.mock("../../persistence/prismaClient", () => ({
  prisma: {
    reportDefinitionModel: {
      findUnique: jest.fn(),
    },
    inventoryItem: {
      findMany: jest.fn(),
    },
  },
}));

import { ReportGeneratorService } from "../ReportGeneratorService";
import { prisma } from "../../persistence/prismaClient";
import { FileStorageService } from "../FileStorageService";

describe("ReportGeneratorService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(FileStorageService.prototype, "getWriteStream").mockImplementation(() => {
      const s = new PassThrough({ objectMode: true });
      s.resume();
      return s as any;
    });
    jest.spyOn(FileStorageService.prototype, "getFilePath").mockImplementation((fn: string) => `/tmp/${fn}`);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("throws when report definition not found or format unsupported", async () => {
    const svc = new ReportGeneratorService();
    (prisma.reportDefinitionModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(svc.generateReport("missing", "ex1", "csv")).rejects.toThrow("Report definition not found");

    (prisma.reportDefinitionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "r1", type: "CUSTOM" });
    await expect(svc.generateReport("r1", "ex1", "xml")).rejects.toThrow("Unsupported format: xml");
  });

  it("generates CSV, XLSX, and PDF reports for INVENTORY_VALUATION and fallback types", async () => {
    const svc = new ReportGeneratorService();
    (prisma.reportDefinitionModel.findUnique as jest.Mock).mockResolvedValue({
      id: "r-val",
      type: "INVENTORY_VALUATION",
    });
    (prisma.inventoryItem.findMany as jest.Mock).mockResolvedValue([
      { sku: "SKU-1", quantity: 10, locationId: "LOC-1" },
    ]);

    const csvUrl = await svc.generateReport("r-val", "ex-csv", "csv");
    expect(csvUrl).toBe("/uploads/reports/inventory_valuation_ex-csv.csv");

    const xlsxUrl = await svc.generateReport("r-val", "ex-xlsx", "xlsx");
    expect(xlsxUrl).toBe("/uploads/reports/inventory_valuation_ex-xlsx.xlsx");
    expect(mockWriteFile).toHaveBeenCalledWith("/tmp/inventory_valuation_ex-xlsx.xlsx");
    expect(mockAddRow).toHaveBeenCalledTimes(1);

    const pdfUrl = await svc.generateReport("r-val", "ex-pdf", "pdf");
    expect(pdfUrl).toBe("/uploads/reports/inventory_valuation_ex-pdf.pdf");

    // Non-INVENTORY_VALUATION fallback type + empty xlsx data branch
    (prisma.reportDefinitionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "r-other", type: "OTHER" });
    const otherUrl = await svc.generateReport("r-other", "ex-other", "xlsx");
    expect(otherUrl).toBe("/uploads/reports/other_ex-other.xlsx");
  });
});
