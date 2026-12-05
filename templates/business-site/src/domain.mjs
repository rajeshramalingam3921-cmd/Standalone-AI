import { randomUUID } from 'node:crypto';

export const DEFAULT_SERVICES = [
  { id: 'consulting', title: 'Consulting', summary: 'Tailored guidance for your business.' },
  {
    id: 'implementation',
    title: 'Implementation',
    summary: 'Reliable delivery from start to finish.',
  },
  { id: 'support', title: 'Ongoing Support', summary: 'Responsive maintenance and updates.' },
];

export function escapeHtml(input) {
  return String(input)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function createInquiryStore() {
  const items = [];

  return {
    list() {
      return [...items];
    },

    submit(raw) {
      const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
      const contact = typeof raw?.contact === 'string' ? raw.contact.trim() : '';
      const message = typeof raw?.message === 'string' ? raw.message.trim() : '';

      if (!name || name.length > 100) throw new Error('Name is required (max 100 chars).');
      if (!contact || contact.length > 120) throw new Error('Contact is required (max 120 chars).');
      if (!message || message.length > 2000)
        throw new Error('Message is required (max 2000 chars).');

      const record = {
        id: randomUUID(),
        name,
        contact,
        message,
        createdAt: new Date().toISOString(),
      };
      items.unshift(record);
      return record;
    },
  };
}
