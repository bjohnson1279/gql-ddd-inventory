import { PostgresKitRepository } from "../PostgresKitRepository";
import { Kit } from "../../../domain/entities/Kit";
import { KitId } from "../../../domain/valueObjects/KitId";
import { Sku } from "../../../domain/valueObjects/Sku";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { toUuid } from "../../utils/uuid";

describe("PostgresKitRepository coverage", () => {
  function makePrisma() {
    const tx = {
      kit: { upsert: jest.fn().mockResolvedValue({}) },
      kitComponent: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      kit: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    return { prisma, tx };
  }

  it("covers save, findById, findByIds, findBySku, findBySkus, and delete", async () => {
    const { prisma, tx } = makePrisma();
    const repo = new PostgresKitRepository(prisma);

    const kit = new Kit(new KitId("kit-1"), new Sku("KIT-SKU-1"), "Starter Kit");
    kit.addComponent(new ProductVariantId("var-1"), 2);

    await repo.save(kit);
    expect(tx.kit.upsert).toHaveBeenCalledTimes(1);
    expect(tx.kitComponent.createMany).toHaveBeenCalledTimes(1);

    const dbRow = {
      id: toUuid("kit-1"),
      sku: "KIT-SKU-1",
      name: "Starter Kit",
      components: [{ variantId: "var-1", quantity: 2 }],
    };

    prisma.kit.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findById(new KitId("missing"))).toBeNull();

    prisma.kit.findUnique.mockResolvedValueOnce(dbRow);
    expect((await repo.findById(new KitId("kit-1")))?.components).toHaveLength(1);

    expect(await repo.findByIds([])).toEqual([]);
    prisma.kit.findMany.mockResolvedValueOnce([dbRow]);
    expect(await repo.findByIds([new KitId("kit-1")])).toHaveLength(1);

    prisma.kit.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findBySku(new Sku("MISSING"))).toBeNull();

    prisma.kit.findUnique.mockResolvedValueOnce(dbRow);
    expect((await repo.findBySku(new Sku("KIT-SKU-1")))?.name).toBe("Starter Kit");

    expect(await repo.findBySkus([])).toEqual([]);
    prisma.kit.findMany.mockResolvedValueOnce([dbRow]);
    expect(await repo.findBySkus([new Sku("KIT-SKU-1")])).toHaveLength(1);

    await repo.delete(new KitId("kit-1"));
    expect(prisma.kit.delete).toHaveBeenCalledTimes(1);
  });
});
