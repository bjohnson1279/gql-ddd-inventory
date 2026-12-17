import { PostgresSerializedItemRepository } from "../PostgresSerializedItemRepository";
import { SerializedItem } from "../../../domain/entities/SerializedItem";
import { SerializedItemId } from "../../../domain/valueObjects/SerializedItemId";
import { SerialNumber } from "../../../domain/valueObjects/SerialNumber";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { SerializedItemStatus } from "../../../domain/enums/SerializedItemStatus";
import { StatusTransition } from "../../../domain/valueObjects/StatusTransition";
import { ActorId } from "../../../domain/valueObjects/ActorId";

describe("PostgresSerializedItemRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const sampleModel = {
    id: "11111111-1111-4111-8111-111111111111",
    variantId: "var-1",
    serialNumber: "SN-001",
    tenantId: "t1",
    locationId: "LOC-1",
    status: SerializedItemStatus.InStock,
    history: [
      {
        fromStatus: SerializedItemStatus.Pending,
        toStatus: SerializedItemStatus.InStock,
        reason: "Received",
        actorId: "actor-1",
        occurredAt: now,
        referenceId: "PO-1",
      },
      {
        fromStatus: SerializedItemStatus.InStock,
        toStatus: SerializedItemStatus.InStock,
        reason: null,
        actorId: "actor-1",
        occurredAt: now,
        referenceId: null,
      },
    ],
  };

  function makePrisma() {
    const tx = {
      serializedItem: {
        upsert: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      serializedItemHistory: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      serializedItem: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        groupBy: jest.fn(),
      },
    };
    return { prisma, tx };
  }

  it("saves single and batch items with and without history", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresSerializedItemRepository(prisma);

    const item = new SerializedItem(
      new SerializedItemId(sampleModel.id),
      new ProductVariantId("var-1"),
      new SerialNumber("SN-001"),
      new TenantId("t1"),
      new LocationId("LOC-1"),
      SerializedItemStatus.InStock
    );
    (item as any)._history = [
      new StatusTransition(
        SerializedItemStatus.Pending,
        SerializedItemStatus.InStock,
        "rcvd",
        new ActorId("u1"),
        now,
        "PO-1"
      ),
    ];

    await repo.save(item);
    expect(tx.serializedItem.upsert).toHaveBeenCalled();
    expect(tx.serializedItemHistory.createMany).toHaveBeenCalled();

    await repo.saveBatch([]);
    await repo.saveBatch([item, item]);
    expect(tx.serializedItem.createMany).toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it("covers all query and count methods", async () => {
    const { prisma } = makePrisma();
    const repo = new PostgresSerializedItemRepository(prisma);

    prisma.serializedItem.findFirst.mockResolvedValueOnce(null);
    expect(await repo.findBySerial(new SerialNumber("SN-404"), new TenantId("t1"))).toBeNull();

    prisma.serializedItem.findFirst.mockResolvedValueOnce(sampleModel);
    const bySerial = await repo.findBySerial(new SerialNumber("SN-001"), new TenantId("t1"));
    expect(bySerial?.history).toHaveLength(2);

    prisma.serializedItem.count.mockResolvedValueOnce(1);
    expect(await repo.isRegistered(new SerialNumber("SN-001"), new TenantId("t1"))).toBe(true);

    prisma.serializedItem.count.mockResolvedValueOnce(3);
    expect(await repo.countByStatus(new ProductVariantId("var-1"), SerializedItemStatus.InStock)).toBe(3);

    expect(await repo.findBySerialsAndVariantsBatch([])).toEqual([]);
    prisma.serializedItem.findMany.mockResolvedValueOnce([sampleModel]);
    expect(
      await repo.findBySerialsAndVariantsBatch([
        { serialNumber: new SerialNumber("SN-001"), variantId: new ProductVariantId("var-1") },
      ])
    ).toHaveLength(1);

    prisma.serializedItem.findFirst.mockResolvedValueOnce(null);
    expect(await repo.findBySerialAndVariant(new SerialNumber("SN-404"), new ProductVariantId("var-1"))).toBeNull();

    prisma.serializedItem.findFirst.mockResolvedValueOnce(sampleModel);
    expect(await repo.findBySerialAndVariant(new SerialNumber("SN-001"), new ProductVariantId("var-1"))).not.toBeNull();

    prisma.serializedItem.findMany.mockResolvedValueOnce([sampleModel]);
    expect(
      await repo.findManyBySerialsAndVariant([new SerialNumber("SN-001")], new ProductVariantId("var-1"))
    ).toHaveLength(1);

    prisma.serializedItem.findMany.mockResolvedValueOnce([sampleModel]);
    expect(await repo.findByVariantId(new ProductVariantId("var-1"), new TenantId("t1"))).toHaveLength(1);

    prisma.serializedItem.groupBy.mockResolvedValueOnce([
      { status: SerializedItemStatus.InStock, _count: { status: 4 } },
    ]);
    const counts = await repo.countAllStatuses(new ProductVariantId("var-1"));
    expect(counts[SerializedItemStatus.InStock]).toBe(4);
  });
});
