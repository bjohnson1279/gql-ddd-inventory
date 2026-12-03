import { createDataLoaders } from "../dataloaders";

describe("createDataLoaders", () => {
  it("batches and maps productVariants, kitComponents, costLayers, and externalMappings", async () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const exp = new Date("2027-01-01T00:00:00Z");
    const prisma: any = {
      productVariant: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v1",
            productId: "p1",
            sku: "SKU-1",
            trackingMode: "NONE",
            costingMethod: "FIFO",
            attributes: [{ name: "color", value: "red" }],
          },
          {
            id: "v2",
            productId: "p1",
            sku: "SKU-2",
            trackingMode: "SERIAL",
            costingMethod: "LIFO",
            attributes: [],
          },
        ]),
      },
      kitComponent: {
        findMany: jest.fn().mockResolvedValue([
          { kitId: "k1", variantId: "v1", quantity: 2 },
          { kitId: "k1", variantId: "v2", quantity: 1 },
        ]),
      },
      inventoryCostLayer: {
        fields: { initialQuantity: "initialQuantity" },
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cl1",
            variantId: "v1",
            initialQuantity: 10,
            consumedQuantity: 2,
            unitCostCents: 500,
            receivedAt: now,
            serialNumber: null,
            lotNumber: "LOT-1",
            expirationDate: exp,
          },
          {
            id: "cl2",
            variantId: "v1",
            initialQuantity: 5,
            consumedQuantity: 0,
            unitCostCents: 600,
            receivedAt: now,
            serialNumber: "SN-1",
            lotNumber: "LOT-2",
            expirationDate: null,
          },
          {
            id: "cl3",
            variantId: "v2",
            initialQuantity: 3,
            consumedQuantity: 0,
            unitCostCents: 700,
            receivedAt: now,
            serialNumber: null,
            lotNumber: null,
            expirationDate: null,
          },
        ]),
      },
      externalMapping: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "em1",
            tenantId: "t1",
            integrationId: "int1",
            entityType: "PRODUCT",
            internalId: "v1",
            externalId: "ext1",
            externalSecondaryId: "sec1",
          },
          {
            id: "em2",
            tenantId: "t1",
            integrationId: "int2",
            entityType: "PRODUCT",
            internalId: "v1",
            externalId: "ext2",
            externalSecondaryId: null,
          },
        ]),
      },
    };

    const loaders = createDataLoaders(prisma);

    const [pv1, pvEmpty] = await Promise.all([
      loaders.productVariants.load("p1"),
      loaders.productVariants.load("p-missing"),
    ]);
    expect(pv1).toHaveLength(2);
    expect(pv1[0].attributes).toEqual([{ name: "color", value: "red" }]);
    expect(pvEmpty).toEqual([]);

    const [kc1, kcEmpty] = await Promise.all([
      loaders.kitComponents.load("k1"),
      loaders.kitComponents.load("k-missing"),
    ]);
    expect(kc1).toHaveLength(2);
    expect(kcEmpty).toEqual([]);

    const [cl1, cl2, clEmpty] = await Promise.all([
      loaders.costLayers.load("v1"),
      loaders.costLayers.load("v2"),
      loaders.costLayers.load("v-missing"),
    ]);
    expect(cl1).toHaveLength(2);
    expect(cl1[0].lot).toEqual({ lotNumber: "LOT-1", expirationDate: exp.toISOString() });
    expect(cl1[1].lot).toEqual({ lotNumber: "LOT-2", expirationDate: "" });
    expect(cl2[0].lot).toBeNull();
    expect(clEmpty).toEqual([]);

    const [em1, emEmpty] = await Promise.all([
      loaders.externalMappings.load("v1"),
      loaders.externalMappings.load("v-missing"),
    ]);
    expect(em1).toHaveLength(2);
    expect(emEmpty).toEqual([]);
  });
});
