import { formatNotification, TicketReference } from '../domain/ticket-formatter'

export function notifyAssignee(ticket: TicketReference, assigneeId: string) {
  console.log(`[notificacao] ${formatNotification(ticket, assigneeId)}`)
}
