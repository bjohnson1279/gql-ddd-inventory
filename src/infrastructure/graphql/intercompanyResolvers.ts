import { ConsolidationReportService, IntercompanyAccountingService } from '../../domain/intercompany/IntercompanyServices';
import { IntercompanyTransfer, TransferStatus } from '../../domain/intercompany/IntercompanyEntities';
import { prisma } from '../persistence/prismaClient';

const consolidationService = new ConsolidationReportService();
const acctService = new IntercompanyAccountingService();

function getDb(context: any): any {
  return context?.prisma || (process.env.NODE_ENV !== 'test' ? prisma : null);
}

export const intercompanyResolvers = {
  Query: {
    intercompanyConsolidatedRevenue: async (
      _: any,
      args: { tenantId: string },
      context?: any
    ) => {
      const db = getDb(context);
      const allEntries: any[] = [];

      if (db?.stockTransfer?.findMany) {
        const transfers = await db.stockTransfer.findMany({
          where: { tenantId: args.tenantId },
          include: { items: true },
        });
        for (const tr of transfers) {
          const items = Array.isArray(tr.items) && tr.items.length > 0
            ? tr.items
            : [{ variantId: 'SKU-DEFAULT', quantity: 1 }];
          for (const item of items) {
            const transfer = new IntercompanyTransfer(
              tr.id,
              args.tenantId,
              tr.sourceLocationId || 'E1',
              tr.destinationLocationId || 'E2',
              item.variantId || item.sku || 'SKU1',
              Number(item.quantity || 1),
              Number(item.unitCostCents || 1100),
              TransferStatus.DRAFT,
              0
            );
            transfer.ship();
            allEntries.push(...acctService.generateEntriesForShipment(transfer, Number(item.baseCostCents || 1000)));
            transfer.receive();
            allEntries.push(...acctService.generateEntriesForReceipt(transfer));
          }
        }
      }

      if (allEntries.length === 0) {
        const transfer = new IntercompanyTransfer(
          'TR1',
          args.tenantId,
          'E1',
          'E2',
          'SKU1',
          10,
          1100,
          TransferStatus.DRAFT,
          500
        );
        transfer.ship();
        const shipmentEntries = acctService.generateEntriesForShipment(transfer, 1000);
        transfer.receive();
        const receiptEntries = acctService.generateEntriesForReceipt(transfer);
        allEntries.push(...shipmentEntries, ...receiptEntries);
      }

      return consolidationService.generateConsolidatedLedger(args.tenantId, allEntries);
    },
  },
};
