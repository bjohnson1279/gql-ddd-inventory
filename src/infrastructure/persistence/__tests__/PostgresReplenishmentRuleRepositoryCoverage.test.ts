import { PostgresReplenishmentRuleRepository } from "../PostgresReplenishmentRuleRepository";
import { ReplenishmentRule } from "../../../domain/entities/ReplenishmentRule";
import { ReplenishmentRuleId } from "../../../domain/valueObjects/ReplenishmentRuleId";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { Sku } from "../../../domain/valueObjects/Sku";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { ReplenishmentType } from "../../../domain/enums/ReplenishmentType";
import { toUuid } from "../../utils/uuid";

describe("PostgresReplenishmentRuleRepository coverage", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const model = {
    id: toUuid("rule-1"),
    tenantId: "t1",
    sku: "SKU-1",
    locationId: "LOC-1",
    reorderPoint: 10,
    reorderQuantity: 50,
    safetyStock: 5,
    leadTimeDays: 3,
    replenishmentType: Object.values(ReplenishmentType)[0] as ReplenishmentType,
    sourceLocationId: "LOC-SRC",
    supplierId: "sup-1",
    isActive: true,
    dynamicRopEnabled: false,
    createdAt: now,
    updatedAt: now,
  };

  function makePrisma() {
    const tx = {
      replenishmentRule: {
        findMany: jest.fn(),
        createMany: jest.fn().mockResolvedValue({}),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      replenishmentRule: {
        upsert: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
    };
    return { prisma, tx };
  }

  it("covers save, saveBatch (create + update), and all finders", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresReplenishmentRuleRepository(prisma);

    const r1 = ReplenishmentRule.reconstruct(
      new ReplenishmentRuleId("rule-1"),
      new TenantId("t1"),
      new Sku("SKU-1"),
      new LocationId("LOC-1"),
      10,
      50,
      5,
      3,
      Object.values(ReplenishmentType)[0] as ReplenishmentType,
      new LocationId("LOC-SRC"),
      "sup-1",
      true,
      false,
      now,
      now
    );
    const r2 = ReplenishmentRule.reconstruct(
      new ReplenishmentRuleId("rule-2"),
      new TenantId("t1"),
      new Sku("SKU-2"),
      new LocationId("LOC-1"),
      5,
      20,
      2,
      2,
      Object.values(ReplenishmentType)[0] as ReplenishmentType,
      null,
      "sup-2",
      true,
      true,
      now,
      now
    );

    await repo.saveBatch([]);
    tx.replenishmentRule.findMany.mockResolvedValueOnce([{ id: toUuid("rule-1") }]);
    await repo.saveBatch([r1, r1, r2]);
    expect(tx.replenishmentRule.createMany).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    await repo.save(r1);
    await repo.save(r2);
    expect(prisma.replenishmentRule.upsert).toHaveBeenCalledTimes(2);

    prisma.replenishmentRule.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findById(new ReplenishmentRuleId("missing"))).toBeNull();

    prisma.replenishmentRule.findUnique.mockResolvedValueOnce(model);
    expect((await repo.findById(new ReplenishmentRuleId("rule-1")))?.sku.value).toBe("SKU-1");

    prisma.replenishmentRule.findFirst.mockResolvedValueOnce(null);
    expect(await repo.findBySkuAndLocation(new Sku("SKU-404"), new LocationId("LOC-1"))).toBeNull();

    prisma.replenishmentRule.findFirst.mockResolvedValueOnce({ ...model, sourceLocationId: null });
    expect((await repo.findBySkuAndLocation(new Sku("SKU-1"), new LocationId("LOC-1")))?.sourceLocationId).toBeNull();

    prisma.replenishmentRule.findMany.mockResolvedValueOnce([model]);
    expect(await repo.findAllByTenant(new TenantId("t1"))).toHaveLength(1);

    prisma.replenishmentRule.findMany.mockResolvedValueOnce([model]);
    expect(await repo.findAllByLocation(new LocationId("LOC-1"))).toHaveLength(1);
  });
});
