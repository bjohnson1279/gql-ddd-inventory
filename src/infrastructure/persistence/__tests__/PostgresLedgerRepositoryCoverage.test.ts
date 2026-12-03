import { PostgresLedgerRepository } from "../PostgresLedgerRepository";
import { LedgerEntry } from "../../../domain/entities/LedgerEntry";
import { LedgerEntryId } from "../../../domain/valueObjects/LedgerEntryId";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { ActorId } from "../../../domain/valueObjects/ActorId";
import { ReasonCode } from "../../../domain/enums/ReasonCode";

describe("PostgresLedgerRepository coverage", () => {
  const now = new Date("2026-06-01T10:00:00Z");
  const row = {
    id: "le-1",
    tenantId: "t1",
    locationId: "LOC-1",
    variantId: "var-1",
    quantity: 10,
    reason: Object.values(ReasonCode)[0] as ReasonCode,
    actorId: "actor-1",
    occurredAt: now,
    referenceId: "PO-1",
    metadata: { lotNumber: "LOT-1" },
  };

  function makePrisma(): any {
    return {
      ledgerEntry: {
        create: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
        aggregate: jest.fn(),
        groupBy: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
    };
  }

  it("covers append, appendBatch, quantities, entries, recall, hasAny, and recent entries", async () => {
    const prisma = makePrisma();
    const repo = new PostgresLedgerRepository(prisma);

    const entry = new LedgerEntry(
      new LedgerEntryId("le-1"),
      new TenantId("t1"),
      new LocationId("LOC-1"),
      new ProductVariantId("var-1"),
      10,
      Object.values(ReasonCode)[0] as ReasonCode,
      new ActorId("actor-1"),
      now,
      "PO-1",
      { lotNumber: "LOT-1" }
    );

    await repo.append(entry);
    await repo.appendBatch([]);
    await repo.appendBatch([entry]);
    expect(prisma.ledgerEntry.create).toHaveBeenCalledTimes(1);
    expect(prisma.ledgerEntry.createMany).toHaveBeenCalledTimes(1);

    prisma.ledgerEntry.aggregate.mockResolvedValueOnce({ _sum: { quantity: 15 } });
    expect(await repo.currentQuantity(new ProductVariantId("var-1"), new LocationId("LOC-1"))).toBe(15);

    prisma.ledgerEntry.aggregate.mockResolvedValueOnce({ _sum: { quantity: null } });
    expect(await repo.currentQuantityAt(new ProductVariantId("var-1"), new LocationId("LOC-1"), now)).toBe(0);

    expect((await repo.currentQuantities([], new LocationId("LOC-1"))).size).toBe(0);
    prisma.ledgerEntry.groupBy.mockResolvedValueOnce([{ variantId: "var-1", _sum: { quantity: 7 } }]);
    const qMap = await repo.currentQuantities([new ProductVariantId("var-1")], new LocationId("LOC-1"));
    expect(qMap.get("var-1")).toBe(7);

    prisma.ledgerEntry.findMany.mockResolvedValueOnce([row]);
    expect(await repo.entriesFor(new ProductVariantId("var-1"), new LocationId("LOC-1"))).toHaveLength(1);

    prisma.ledgerEntry.findMany.mockResolvedValueOnce([{ ...row, metadata: JSON.stringify({ k: "v" }), referenceId: null }]);
    const batchMap = await repo.entriesForBatch([new ProductVariantId("var-1")], new LocationId("LOC-1"));
    expect(batchMap.get("var-1")).toHaveLength(1);

    prisma.ledgerEntry.findMany.mockResolvedValueOnce([row]);
    expect(await repo.findRecallEntries("LOT-1")).toHaveLength(1);

    expect((await repo.hasAnyEntriesBatch([], new LocationId("LOC-1"))).size).toBe(0);
    prisma.ledgerEntry.groupBy.mockResolvedValueOnce([{ variantId: "var-1", _count: { id: 2 } }]);
    const hasMap = await repo.hasAnyEntriesBatch([new ProductVariantId("var-1"), new ProductVariantId("var-2")], new LocationId("LOC-1"));
    expect(hasMap.get("var-1")).toBe(true);
    expect(hasMap.get("var-2")).toBe(false);

    prisma.ledgerEntry.count.mockResolvedValueOnce(1);
    expect(await repo.hasAnyEntries(new ProductVariantId("var-1"), new LocationId("LOC-1"))).toBe(true);

    prisma.ledgerEntry.findMany.mockResolvedValueOnce([row]);
    expect(await repo.findRecentEntries("t1", "2026-01-01", "2026-12-31", 100)).toHaveLength(1);

    prisma.ledgerEntry.findMany.mockResolvedValueOnce([row]);
    expect(await repo.findRecentEntries("t1")).toHaveLength(1);
  });
});
