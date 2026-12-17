import { PostgresExternalMappingRepository } from "../PostgresExternalMappingRepository";
import { ExternalMapping } from "../../../domain/integrations/entities/ExternalMapping";
import { IntegrationId } from "../../../domain/integrations/valueObjects/IntegrationId";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { ExternalEntityType } from "../../../domain/integrations/enums/IntegrationEnums";

describe("PostgresExternalMappingRepository coverage", () => {
  const model = {
    id: "m1",
    tenantId: "t1",
    integrationId: "int-1",
    entityType: ExternalEntityType.Product,
    internalId: "SKU-1",
    externalId: "ext-1",
    externalSecondaryId: "sec-1",
  };

  function makePrisma(): any {
    return {
      externalMapping: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({}),
        delete: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
  }

  it("covers save (update & create), saveBatch, all finders, and delete", async () => {
    const prisma = makePrisma();
    const repo = new PostgresExternalMappingRepository(prisma);
    const intId = new IntegrationId("int-1");
    const mapping = new ExternalMapping(
      new TenantId("t1"),
      intId,
      ExternalEntityType.Product,
      "SKU-1",
      "ext-1",
      "sec-1"
    );

    prisma.externalMapping.findUnique.mockResolvedValueOnce({ id: "m1" });
    await repo.save(mapping);
    expect(prisma.externalMapping.update).toHaveBeenCalledTimes(1);

    prisma.externalMapping.findUnique.mockResolvedValueOnce(null);
    await repo.save(mapping);
    expect(prisma.externalMapping.create).toHaveBeenCalledTimes(1);

    await repo.saveBatch([]);
    await repo.saveBatch([mapping]);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);

    prisma.externalMapping.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findByInternalId(intId, "SKU-404", ExternalEntityType.Product)).toBeNull();

    prisma.externalMapping.findUnique.mockResolvedValueOnce(model);
    expect((await repo.findByInternalId(intId, "SKU-1", ExternalEntityType.Product))?.externalId).toBe("ext-1");

    expect(await repo.findManyByInternalId([], "SKU-1", ExternalEntityType.Product)).toEqual([]);
    prisma.externalMapping.findMany.mockResolvedValueOnce([model]);
    expect(await repo.findManyByInternalId([intId], "SKU-1", ExternalEntityType.Product)).toHaveLength(1);

    prisma.externalMapping.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findByExternalId(intId, "ext-404", ExternalEntityType.Product)).toBeNull();

    prisma.externalMapping.findUnique.mockResolvedValueOnce({ ...model, externalSecondaryId: null });
    expect((await repo.findByExternalId(intId, "ext-1", ExternalEntityType.Product))?.externalSecondaryId).toBeUndefined();

    expect(await repo.findByExternalIds(intId, [], ExternalEntityType.Product)).toEqual([]);
    prisma.externalMapping.findMany.mockResolvedValueOnce([model]);
    expect(await repo.findByExternalIds(intId, ["ext-1"], ExternalEntityType.Product)).toHaveLength(1);

    prisma.externalMapping.delete.mockResolvedValueOnce({});
    await repo.delete(intId, "SKU-1", ExternalEntityType.Product);
    prisma.externalMapping.delete.mockRejectedValueOnce(new Error("already gone"));
    await repo.delete(intId, "SKU-1", ExternalEntityType.Product);
  });
});
