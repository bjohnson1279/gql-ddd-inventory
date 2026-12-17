import { PostgresBarcodeRepository } from "../PostgresBarcodeRepository";
import { VariantBarcodeSet } from "../../../domain/entities/VariantBarcodeSet";
import { BarcodeAssignment } from "../../../domain/entities/BarcodeAssignment";
import { BarcodeAssignmentId } from "../../../domain/valueObjects/BarcodeAssignmentId";
import { Barcode } from "../../../domain/valueObjects/Barcode";
import { BarcodeSymbology, BarcodeSource } from "../../../domain/enums/BarcodeEnums";
import { Sku } from "../../../domain/valueObjects/Sku";

describe("PostgresBarcodeRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");

  function makePrisma() {
    const tx = {
      barcode: { deleteMany: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      barcode: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      productVariant: {
        findUnique: jest.fn(),
      },
    };
    return { prisma, tx };
  }

  it("covers findSkuByBarcodeValue, findSetBySku, save, and findAllAssignments", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresBarcodeRepository(prisma);
    const sym = Object.values(BarcodeSymbology)[0] as BarcodeSymbology;
    const src = Object.values(BarcodeSource)[0] as BarcodeSource;

    prisma.barcode.findFirst.mockResolvedValueOnce(null);
    expect(await repo.findSkuByBarcodeValue("000")).toBeNull();

    prisma.barcode.findFirst.mockResolvedValueOnce({ value: "012345678905", variant: { sku: "SKU-1" } });
    expect((await repo.findSkuByBarcodeValue("012345678905"))?.value).toBe("SKU-1");

    prisma.productVariant.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findSetBySku(new Sku("SKU-404"))).toBeNull();

    prisma.productVariant.findUnique.mockResolvedValueOnce({
      id: "var-1",
      sku: "SKU-1",
      barcodes: [
        { id: "ba-1", symbology: sym, value: "012345678905", source: src, isPrimary: true, assignedAt: now },
      ],
    });
    const set = await repo.findSetBySku(new Sku("SKU-1"));
    expect(set?.all).toHaveLength(1);

    // save: missing variant throws
    prisma.productVariant.findUnique.mockResolvedValueOnce(null);
    await expect(repo.save(set!)).rejects.toThrow("ProductVariant not found");

    // save: succeeds
    prisma.productVariant.findUnique.mockResolvedValueOnce({ id: "11111111-1111-4111-8111-111111111111", sku: "SKU-1" });
    await repo.save(set!);
    expect(tx.barcode.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    prisma.barcode.findMany.mockResolvedValueOnce([
      { id: "ba-1", symbology: sym, value: "012345678905", source: src, isPrimary: null, assignedAt: now, variant: { sku: "SKU-1" } },
    ]);
    const all = await repo.findAllAssignments();
    expect(all).toHaveLength(1);
    expect(all[0].isPrimary).toBe(false);
  });
});
