/** Driven: notifications to humans (pages, tickets, approval requests). */
export interface NotificationMessage {
  readonly incidentId: string;
  readonly kind: "page" | "ticket" | "approval_request" | "escalation" | "info";
  readonly summary: string;
}

export interface Notification {
  send(message: NotificationMessage): Promise<void>;
}
