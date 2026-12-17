import { PostgresProductRepository } from '../PostgresProductRepository';
import { Product } from '../../../domain/entities/Product';
import { ProductId } from '../../../domain/valueObjects/ProductId';
import { ProductVariant } from '../../../domain/entities/ProductVariant';
import { ProductVariantId } from '../../../domain/valueObjects/ProductVariantId';
import { Sku } from '../../../domain/valueObjects/Sku';
import { VariantAttribute } from '../../../domain/valueObjects/VariantAttribute';
import { VariantAttributeSet } from '../../../domain/valueObjects/VariantAttributeSet';
import { VariantTrackingMode } from '../../../domain/enums/VariantEnums';
import { CostingMethod } from '../../../domain/enums/AccountingEnums';

describe('PostgresProductRepository', () => {
  const makePrisma = () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      variantAttribute: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      productVariant: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn(async (cb: any) => cb(tx)),
      product: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      productVariant: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      __tx: tx,
    };
    return prisma;
  };

  const makeModel = (id = 'prod-1') => ({
    id,
    name: 'Widget',
    variants: [
      {
        id: 'var-1',
        sku: 'SKU-1',
        trackingMode: VariantTrackingMode.Quantity,
        weightGrams: 150,
        volumeCubicMeters: 0.02,
        costingMethod: CostingMethod.FIFO,
        attributes: [{ name: 'color', value: 'blue' }],
      },
      {
        id: 'var-2',
        sku: 'SKU-2',
        trackingMode: VariantTrackingMode.Serial,
        weightGrams: null,
        volumeCubicMeters: null,
        costingMethod: CostingMethod.LIFO,
        attributes: [{ name: 'edition', value: 'std' }],
      },
    ],
  });

  it('save handles product with no variants', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);
    const product = new Product(new ProductId('prod-empty'), 'Empty Product');

    await repo.save(product);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.__tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.__tx.variantAttribute.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.__tx.productVariant.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.__tx.productVariant.findMany).not.toHaveBeenCalled();
  });

  it('save creates new variants, updates existing variants, and recreates attributes', async () => {
    const prisma = makePrisma();
    prisma.__tx.productVariant.findMany.mockResolvedValue([{ id: 'var-existing' }]);
    const repo = new PostgresProductRepository(prisma);

    const v1 = new ProductVariant(
      new ProductVariantId('var-existing'),
      new ProductId('prod-1'),
      new Sku('SKU-EXIST'),
      new VariantAttributeSet([new VariantAttribute('size', 'L')]),
      VariantTrackingMode.Quantity,
      100,
      0.01,
      CostingMethod.FIFO
    );
    const v2 = new ProductVariant(
      new ProductVariantId('var-new'),
      new ProductId('prod-1'),
      new Sku('SKU-NEW'),
      new VariantAttributeSet([new VariantAttribute('size', 'M')]),
      VariantTrackingMode.Lot,
      200,
      0.02,
      CostingMethod.WeightedAverageCost
    );
    const map = new Map<string, ProductVariant>([
      [v1.id.value, v1],
      [v2.id.value, v2],
    ]);
    const product = new Product(new ProductId('prod-1'), 'Widget', map);

    await repo.save(product);

    expect(prisma.__tx.productVariant.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          id: 'var-new',
          sku: 'SKU-NEW',
          trackingMode: VariantTrackingMode.Lot,
        }),
      ],
    });
    // One $executeRaw for product upsert + one $executeRaw for variant batch update
    expect(prisma.__tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(prisma.__tx.variantAttribute.createMany).toHaveBeenCalledWith({
      data: [
        { variantId: 'var-existing', name: 'size', value: 'L' },
        { variantId: 'var-new', name: 'size', value: 'M' },
      ],
    });
  });

  it('findById returns null when missing and maps variants/attributes when found', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    prisma.product.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findById(new ProductId('missing'))).toBeNull();

    prisma.product.findUnique.mockResolvedValueOnce(makeModel());
    const found = await repo.findById(new ProductId('prod-1'));
    expect(found).not.toBeNull();
    expect(found!.name).toBe('Widget');
    expect(found!.variants).toHaveLength(2);
    expect(found!.findVariantBySku('SKU-2')?.weightGrams).toBe(0);
  });

  it('findByIds returns empty for empty input and maps results', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    expect(await repo.findByIds([])).toEqual([]);
    expect(prisma.product.findMany).not.toHaveBeenCalled();

    prisma.product.findMany.mockResolvedValueOnce([makeModel('prod-1')]);
    const res = await repo.findByIds([new ProductId('prod-1')]);
    expect(res).toHaveLength(1);
    expect(res[0].id.value).toBe('prod-1');
  });

  it('findBySku returns null when variant missing and loads product when found', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    prisma.productVariant.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findBySku(new Sku('NO-SKU'))).toBeNull();

    prisma.productVariant.findUnique.mockResolvedValueOnce({ productId: 'prod-1' });
    prisma.product.findUnique.mockResolvedValueOnce(makeModel('prod-1'));
    const found = await repo.findBySku(new Sku('SKU-1'));
    expect(found?.id.value).toBe('prod-1');
  });

  it('findBySkus returns empty for empty input and deduplicates productIds', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    expect(await repo.findBySkus([])).toEqual([]);

    prisma.productVariant.findMany.mockResolvedValueOnce([
      { productId: 'prod-1' },
      { productId: 'prod-1' },
    ]);
    prisma.product.findMany.mockResolvedValueOnce([makeModel('prod-1')]);
    const res = await repo.findBySkus([new Sku('SKU-1'), new Sku('SKU-2')]);
    expect(res).toHaveLength(1);
  });

  it('findSkuByVariantId and findSkusByVariantIds map variant SKUs', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    prisma.productVariant.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findSkuByVariantId('v-missing')).toBeNull();

    prisma.productVariant.findUnique.mockResolvedValueOnce({ sku: 'SKU-1' });
    expect(await repo.findSkuByVariantId('var-1')).toBe('SKU-1');

    prisma.productVariant.findMany.mockResolvedValueOnce([
      { id: 'var-1', sku: 'SKU-1' },
      { id: 'var-2', sku: 'SKU-2' },
    ]);
    const map = await repo.findSkusByVariantIds(['var-1', 'var-2']);
    expect(map.get('var-1')).toBe('SKU-1');
    expect(map.get('var-2')).toBe('SKU-2');
  });

  it('findAll returns all mapped products', async () => {
    const prisma = makePrisma();
    const repo = new PostgresProductRepository(prisma);

    prisma.product.findMany.mockResolvedValueOnce([makeModel('prod-1'), makeModel('prod-2')]);
    const all = await repo.findAll();
    expect(all).toHaveLength(2);
  });
});
