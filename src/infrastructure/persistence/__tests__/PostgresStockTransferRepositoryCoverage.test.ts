import { PostgresStockTransferRepository } from "../PostgresStockTransferRepository";
import { StockTransfer } from "../../../domain/entities/StockTransfer";
import { StockTransferId } from "../../../domain/valueObjects/StockTransferId";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { StockTransferItem } from "../../../domain/valueObjects/StockTransferItem";
import { StockTransferStatus } from "../../../domain/enums/StockTransferStatus";
import { toUuid } from "../../utils/uuid";

describe("PostgresStockTransferRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");

  function makePrisma() {
    const tx = {
      stockTransfer: { upsert: jest.fn().mockResolvedValue({}) },
      stockTransferItem: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      stockTransfer: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
    };
    return { prisma, tx };
  }

  it("covers save, saveBatch, findById, and findAllByTenant", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresStockTransferRepository(prisma);

    const statusVal = Object.values(StockTransferStatus)[0] as StockTransferStatus;
    const transfer = StockTransfer.reconstruct(
      new StockTransferId("tr-1"),
      new TenantId("t1"),
      new LocationId("LOC-1"),
      new LocationId("LOC-2"),
      [new StockTransferItem(new ProductVariantId("var-1"), 5)],
      statusVal,
      "REF-1",
      now,
      null,
      now
    );

    await repo.saveBatch([]);
    await repo.saveBatch([transfer, transfer]);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.stockTransferItem.createMany).toHaveBeenCalledTimes(1);

    await repo.save(transfer);
    expect(tx.stockTransfer.upsert).toHaveBeenCalledTimes(1);

    prisma.stockTransfer.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findById(new StockTransferId("missing"))).toBeNull();

    const dbRow = {
      id: toUuid("tr-1"),
      tenantId: "t1",
      sourceLocationId: "LOC-1",
      destinationLocationId: "LOC-2",
      status: statusVal,
      referenceId: "REF-1",
      dispatchedAt: now,
      receivedAt: null,
      createdAt: now,
      items: [{ variantId: "var-1", quantity: 5 }],
    };
    prisma.stockTransfer.findUnique.mockResolvedValueOnce(dbRow);
    const found = await repo.findById(new StockTransferId("tr-1"));
    expect(found?.items).toHaveLength(1);

    prisma.stockTransfer.findMany.mockResolvedValueOnce([dbRow]);
    expect(await repo.findAllByTenant(new TenantId("t1"))).toHaveLength(1);
  });
});
