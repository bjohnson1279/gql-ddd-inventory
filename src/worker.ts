import { WebhookWorker } from './infrastructure/workers/WebhookWorker';
import { OutboxWorker } from './infrastructure/workers/OutboxWorker';
import { AuditWorker } from './infrastructure/workers/AuditWorker';
import { WebhookDeliveryWorker } from './infrastructure/workers/WebhookDeliveryWorker';
import { ReportGenerationWorker } from './infrastructure/workers/ReportGenerationWorker';
import { ReportSchedulerWorker } from './infrastructure/workers/ReportSchedulerWorker';
import { startCanonicalReportWorker, stopCanonicalReportWorker } from './infrastructure/workers/CanonicalReportWorker';
import { reportsUseCanonicalStorage } from './infrastructure/canonical/CanonicalReportHandler';
import { eventBus } from './infrastructure/graphql/resolvers';

console.log('[Worker] Starting gql-ddd-inventory background workers...');

WebhookWorker.start();
OutboxWorker.start();
AuditWorker.start();
WebhookDeliveryWorker.start();

const reportScheduler = new ReportSchedulerWorker();
if (reportsUseCanonicalStorage()) {
  startCanonicalReportWorker();
} else {
  reportScheduler.start(60000);
}

const reportWorker = new ReportGenerationWorker();
eventBus.subscribe('ReportExecutionRequested', (event: any) => reportWorker.processEvent(event));

// Handle graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Worker] Shutting down workers...');
  WebhookWorker.stop();
  OutboxWorker.stop();
  AuditWorker.stop();
  WebhookDeliveryWorker.stop();
  reportScheduler.stop();
  stopCanonicalReportWorker();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('[Worker] Shutting down workers...');
  WebhookWorker.stop();
  OutboxWorker.stop();
  AuditWorker.stop();
  WebhookDeliveryWorker.stop();
  reportScheduler.stop();
  stopCanonicalReportWorker();
  process.exit(0);
});
