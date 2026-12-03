import { PostgresInventoryCostLayerRepository } from "../PostgresInventoryCostLayerRepository";
import { InventoryCostLayer, InventoryCostLayerId } from "../../../domain/entities/InventoryCostLayer";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { SerialNumber } from "../../../domain/valueObjects/SerialNumber";
import { Lot } from "../../../domain/valueObjects/Lot";

describe("PostgresInventoryCostLayerRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const exp = new Date("2027-01-01T00:00:00Z");

  function makePrisma(): any {
    return {
      inventoryCostLayer: {
        fields: { initialQuantity: "initialQuantity" },
        upsert: jest.fn().mockResolvedValue({}),
        findMany: jest.fn(),
        findFirst: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
  }

  it("covers save, saveBatch, getActiveLayers (FIFO/LIFO/FEFO), getActiveLayersBatch, and findBySerial", async () => {
    const prisma = makePrisma();
    const repo = new PostgresInventoryCostLayerRepository(prisma);
    const v1 = new ProductVariantId("11111111-1111-4111-8111-111111111111");

    const layer = new InventoryCostLayer(
      new InventoryCostLayerId("22222222-2222-4222-8222-222222222222"),
      v1,
      10,
      500,
      now,
      new SerialNumber("SN-1"),
      new Lot("LOT-1", exp)
    );
    await repo.save(layer);
    expect(prisma.inventoryCostLayer.upsert).toHaveBeenCalledTimes(1);

    await repo.saveBatch([]);
    await repo.saveBatch([layer]);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    const dbRow = {
      id: "22222222-2222-4222-8222-222222222222",
      variantId: v1.value,
      initialQuantity: 10,
      consumedQuantity: 2,
      unitCostCents: 500,
      receivedAt: now,
      serialNumber: "SN-1",
      lotNumber: "LOT-1",
      expirationDate: exp,
    };

    prisma.inventoryCostLayer.findMany.mockResolvedValueOnce([dbRow]);
    const fifo = await repo.getActiveLayers(v1, "received_at ASC");
    expect(fifo).toHaveLength(1);

    prisma.inventoryCostLayer.findMany.mockResolvedValueOnce([{ ...dbRow, serialNumber: null, lotNumber: null, expirationDate: null }]);
    const fefo = await repo.getActiveLayers(v1, "expiration_date DESC");
    expect(fefo).toHaveLength(1);

    expect((await repo.getActiveLayersBatch([])).size).toBe(0);
    prisma.inventoryCostLayer.findMany.mockResolvedValueOnce([dbRow]);
    const batch = await repo.getActiveLayersBatch([v1], "expiration ASC");
    expect(batch.get(v1.value)).toHaveLength(1);

    prisma.inventoryCostLayer.findMany.mockResolvedValueOnce([dbRow]);
    const batchDesc = await repo.getActiveLayersBatch([v1], "desc");
    expect(batchDesc.get(v1.value)).toHaveLength(1);

    prisma.inventoryCostLayer.findFirst.mockResolvedValueOnce(null);
    expect(await repo.findBySerial(v1, new SerialNumber("SN-404"))).toBeNull();

    prisma.inventoryCostLayer.findFirst.mockResolvedValueOnce(dbRow);
    const bySerial = await repo.findBySerial(v1, new SerialNumber("SN-1"));
    expect(bySerial?.serialNumber?.value).toBe("SN-1");
  });
});
