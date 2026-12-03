import { PostgresPurchaseOrderRepository } from "../PostgresPurchaseOrderRepository";
import { PurchaseOrder } from "../../../domain/entities/PurchaseOrder";
import { PurchaseOrderId } from "../../../domain/valueObjects/PurchaseOrderId";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { PurchaseOrderItem } from "../../../domain/valueObjects/PurchaseOrderItem";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { PurchaseOrderStatus } from "../../../domain/enums/PurchaseOrderStatus";
import { toUuid } from "../../utils/uuid";

describe("PostgresPurchaseOrderRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");

  function makePrisma() {
    const tx = {
      purchaseOrder: {
        findMany: jest.fn(),
        createMany: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      purchaseOrderItem: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      purchaseOrder: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
    };
    return { prisma, tx };
  }

  it("covers save, saveBatch (create + update), findById, and findAllByTenant", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresPurchaseOrderRepository(prisma);

    const po1 = PurchaseOrder.reconstruct(
      new PurchaseOrderId("po-1"),
      new TenantId("t1"),
      "sup-1",
      new LocationId("LOC-1"),
      [new PurchaseOrderItem(new ProductVariantId("var-1"), 10)],
      PurchaseOrderStatus.Draft,
      now,
      now
    );
    const po2 = PurchaseOrder.reconstruct(
      new PurchaseOrderId("po-2"),
      new TenantId("t1"),
      "sup-1",
      new LocationId("LOC-1"),
      [new PurchaseOrderItem(new ProductVariantId("var-2"), 5)],
      Object.values(PurchaseOrderStatus)[1] as PurchaseOrderStatus,
      now,
      now
    );

    await repo.saveBatch([]);
    tx.purchaseOrder.findMany.mockResolvedValueOnce([{ id: toUuid("po-1") }]);
    await repo.saveBatch([po1, po2]);
    expect(tx.purchaseOrder.createMany).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.purchaseOrderItem.createMany).toHaveBeenCalledTimes(1);

    await repo.save(po1);
    expect(tx.purchaseOrder.upsert).toHaveBeenCalledTimes(1);

    prisma.purchaseOrder.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findById(new PurchaseOrderId("missing"))).toBeNull();

    const dbRow = {
      id: toUuid("po-1"),
      tenantId: "t1",
      supplierId: "sup-1",
      destinationLocationId: "LOC-1",
      status: PurchaseOrderStatus.Draft,
      createdAt: now,
      updatedAt: now,
      items: [{ variantId: "var-1", quantity: 10 }],
    };
    prisma.purchaseOrder.findUnique.mockResolvedValueOnce(dbRow);
    const found = await repo.findById(new PurchaseOrderId("po-1"));
    expect(found?.items).toHaveLength(1);

    prisma.purchaseOrder.findMany.mockResolvedValueOnce([dbRow]);
    expect(await repo.findAllByTenant(new TenantId("t1"))).toHaveLength(1);
  });
});
