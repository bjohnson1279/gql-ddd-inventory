import { OutboxWorker } from "./infrastructure/workers/OutboxWorker";
import { WebhookDeliveryWorker } from "./infrastructure/workers/WebhookDeliveryWorker";
import { WebhookWorker } from "./infrastructure/workers/WebhookWorker";
import { AuditWorker } from "./infrastructure/workers/AuditWorker";

export type WorkerTask = "outbox" | "webhooks" | "shopify-webhooks" | "audit";

export interface ScheduledWorkerEvent {
  tasks?: WorkerTask[];
  detail?: {
    tasks?: WorkerTask[];
  };
}

const DEFAULT_TASKS: WorkerTask[] = ["outbox", "webhooks", "shopify-webhooks"];

export async function runWorkerTick(tasks: WorkerTask[] = DEFAULT_TASKS) {
  const startedAt = Date.now();
  const ran: WorkerTask[] = [];

  for (const task of tasks) {
    if (task === "outbox") {
      await OutboxWorker.processPendingEvents();
      ran.push("outbox");
    } else if (task === "webhooks") {
      await WebhookDeliveryWorker.processPendingDeliveries();
      ran.push("webhooks");
    } else if (task === "shopify-webhooks") {
      await WebhookWorker.processPendingEvents();
      ran.push("shopify-webhooks");
    } else if (task === "audit") {
      await AuditWorker.runScheduledAudits();
      ran.push("audit");
    }
  }

  const durationMs = Date.now() - startedAt;
  return { status: "ok" as const, ran, durationMs };
}

export const handler = async (event: ScheduledWorkerEvent = {}, _context?: unknown) => {
  const requestedTasks = event?.tasks ?? event?.detail?.tasks ?? DEFAULT_TASKS;
  return runWorkerTick(requestedTasks);
};
