export type TicketReference = { id: string; title: string }

export function formatTicketRef(ticket: TicketReference) {
  return `#${ticket.id.slice(0, 8)} (${ticket.title})`
}

export function formatNotification(ticket: TicketReference, assigneeId: string) {
  return `chamado ${formatTicketRef(ticket)} atribuido para ${assigneeId}`
}