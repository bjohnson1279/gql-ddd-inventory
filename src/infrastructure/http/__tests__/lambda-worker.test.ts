process.env.SERVERLESS = "true";
process.env.DISABLE_WORKERS = "true";

import { OutboxWorker } from "../../workers/OutboxWorker";
import { WebhookDeliveryWorker } from "../../workers/WebhookDeliveryWorker";
import { WebhookWorker } from "../../workers/WebhookWorker";
import { AuditWorker } from "../../workers/AuditWorker";

describe("AWS Lambda scheduled worker handler (gql-ddd-inventory)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("runs outbox, webhook delivery, and shopify webhook ticks by default", async () => {
    const outboxSpy = jest.spyOn(OutboxWorker, "processPendingEvents").mockResolvedValue(undefined);
    const deliverySpy = jest
      .spyOn(WebhookDeliveryWorker, "processPendingDeliveries")
      .mockResolvedValue(undefined);
    const shopifySpy = jest.spyOn(WebhookWorker, "processPendingEvents").mockResolvedValue(undefined);
    const auditSpy = jest.spyOn(AuditWorker, "runScheduledAudits").mockResolvedValue(undefined);

    const { handler } = require("../../../lambda-worker");
    const result = await handler({}, {});

    expect(result.status).toBe("ok");
    expect(result.ran).toEqual(["outbox", "webhooks", "shopify-webhooks"]);
    expect(outboxSpy).toHaveBeenCalledTimes(1);
    expect(deliverySpy).toHaveBeenCalledTimes(1);
    expect(shopifySpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("runs scheduled audit when requested via EventBridge event detail", async () => {
    const auditSpy = jest.spyOn(AuditWorker, "runScheduledAudits").mockResolvedValue(undefined);

    const { handler } = require("../../../lambda-worker");
    const result = await handler({ detail: { tasks: ["audit"] } }, {});

    expect(result.status).toBe("ok");
    expect(result.ran).toEqual(["audit"]);
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });
});
