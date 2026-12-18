import {
  handleDepartmentDeliveryJob,
  handleDirectJob,
  handleResultFanoutJob,
  handleSendJob,
  recordReceipt,
  sweepDepartmentDeliveries,
  sweepUnconfirmed,
  departmentBackoffs,
  type NotificationJob,
} from "./lib/delivery";

/** Entry point for every message on q.notification. */
export async function handleNotificationJob(payload: NotificationJob): Promise<void> {
  switch (payload?.kind) {
    case "send":
      await handleSendJob(payload);
      return;
    case "result.fanout":
      await handleResultFanoutJob(payload);
      return;
    case "direct":
      await handleDirectJob(payload);
      return;
    default:
      throw new Error(`Unknown notification job kind: ${String((payload as any)?.kind)}`);
  }
}

/** Entry point for every message on q.department.webhook. */
export async function handleDepartmentWebhookJob(payload: { deliveryId?: string }): Promise<void> {
  await handleDepartmentDeliveryJob(payload || {});
}

export { recordReceipt, sweepDepartmentDeliveries, sweepUnconfirmed, departmentBackoffs };
export type { NotificationJob };
