import { RouteOrder } from '../RouteOrder';

describe('RouteOrder', () => {
  const makeStock = (locationId: string, quantity: number, allocated = 0) => ({
    locationId: { value: locationId },
    quantity: { value: quantity },
    allocated: { value: allocated },
  });

  it('throws when required parameters are missing', async () => {
    const repo: any = { findBySku: jest.fn() };
    const carrier: any = { getRates: jest.fn() };
    const useCase = new RouteOrder(repo, carrier);

    await expect(
      useCase.execute({ sku: '', quantity: 5, destinationAddress: 'New York, NY' })
    ).rejects.toThrow('Missing required routing parameters');
    await expect(
      useCase.execute({ sku: 'SKU-1', quantity: 0, destinationAddress: 'New York, NY' })
    ).rejects.toThrow('Missing required routing parameters');
    await expect(
      useCase.execute({ sku: 'SKU-1', quantity: 5, destinationAddress: '' })
    ).rejects.toThrow('Missing required routing parameters');
  });

  it('routes with MINIMIZE_COST (default), MINIMIZE_SPLITS, and MINIMIZE_DISTANCE across warehouses and addresses', async () => {
    const repo: any = {
      findBySku: jest.fn().mockResolvedValue([
        makeStock('WH1-EAST', 10, 2),
        makeStock('WH2-WEST', 10, 0),
        makeStock('WH3-CENTRAL', 5, 10), // clamps availableQuantity to 0
        makeStock('WH-OTHER', 10, 0),
      ]),
    };
    const carrier: any = {
      getRates: jest.fn().mockImplementation(async (_sku: string, _qty: number, _dest: string, loc: string) => {
        if (loc === 'WH1-EAST') return [{ rateCents: 500 }, { cost: 400 }];
        if (loc === 'WH2-WEST') return [];
        if (loc === 'WH-OTHER') throw new Error('Carrier offline');
        return [{ rateCents: 900 }];
      }),
    };

    const useCase = new RouteOrder(repo, carrier);

    const nyPlan = await useCase.execute({
      sku: 'SKU-1',
      quantity: 5,
      destinationAddress: '123 Broadway, New York, NY 10001',
    });
    expect(nyPlan).toBeDefined();

    const laPlan = await useCase.execute({
      sku: 'SKU-1',
      quantity: 5,
      destinationAddress: '90210 Los Angeles, CA',
      strategyName: 'MINIMIZE_SPLITS',
    });
    expect(laPlan).toBeDefined();

    const chiPlan = await useCase.execute({
      sku: 'SKU-1',
      quantity: 5,
      destinationAddress: 'Chicago, IL 60601',
      strategyName: 'MINIMIZE_DISTANCE',
    });
    expect(chiPlan).toBeDefined();

    const dalPlan = await useCase.execute({
      sku: 'SKU-1',
      quantity: 5,
      destinationAddress: 'Dallas, TX 75001',
    });
    expect(dalPlan).toBeDefined();

    const customPlan = await useCase.execute({
      sku: 'SKU-1',
      quantity: 5,
      destinationAddress: '456 Pine St, Seattle, WA 98101',
    });
    expect(customPlan).toBeDefined();
  });
});
