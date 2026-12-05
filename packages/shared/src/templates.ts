import { z } from 'zod';
import type { ProjectCommands } from './project.js';

export const TEMPLATE_IDS = ['business-site', 'dashboard', 'pos', 'erp', 'accounting'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface ProjectTemplate {
  id: TemplateId;
  name: string;
  nameTa: string;
  description: string;
  descriptionTa: string;
  techStack: string[];
  commands: ProjectCommands;
  /** Honest scope/compliance disclaimer shown before scaffolding, if applicable. */
  disclaimer: string | null;
}

const BASE_TEMPLATE_COMMANDS: ProjectCommands = {
  build: ['node', 'scripts/build.mjs'],
  test: ['node', '--test'],
};

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: 'business-site',
    name: 'Business Site',
    nameTa: 'வணிக இணையதளம் (Business Site)',
    description: 'Small-business landing site with service catalog and validated inquiry API.',
    descriptionTa: 'சேவைகள் பட்டியல் மற்றும் வாடிக்கையாளர் விசாரணை API கொண்ட சிறிய வணிக தளம்.',
    techStack: ['Node.js', 'HTML/CSS', 'ESM'],
    commands: BASE_TEMPLATE_COMMANDS,
    disclaimer: null,
  },
  {
    id: 'dashboard',
    name: 'KPI Dashboard',
    nameTa: 'KPI டாஷ்போர்டு (Dashboard)',
    description: 'Operational metrics dashboard with aggregation summaries and HTTP API.',
    descriptionTa: 'வணிக அளவீடுகள் (KPI), சுருக்கம் மற்றும் HTTP API கொண்ட டாஷ்போர்டு.',
    techStack: ['Node.js', 'HTML/CSS', 'ESM'],
    commands: BASE_TEMPLATE_COMMANDS,
    disclaimer: null,
  },
  {
    id: 'pos',
    name: 'Point of Sale (POS)',
    nameTa: 'விற்பனை முனையம் (POS)',
    description:
      'Starter POS register with integer minor-unit pricing, stock deduction and receipts.',
    descriptionTa: 'பொருள் பட்டியல், இருப்பு குறைப்பு மற்றும் ரசீது கணக்கீடு கொண்ட POS தொடக்க வடிவம்.',
    techStack: ['Node.js', 'HTML/CSS', 'ESM'],
    commands: BASE_TEMPLATE_COMMANDS,
    disclaimer:
      'Starter POS only — does not implement certified tax/GST/fiscal or payment-card compliance rules.',
  },
  {
    id: 'erp',
    name: 'Inventory & PO ERP',
    nameTa: 'சரக்கு & கொள்முதல் (ERP)',
    description: 'Inventory tracking with low-stock alerts and purchase-order approval workflow.',
    descriptionTa: 'சரக்கு அளவு, குறைந்த இருப்பு எச்சரிக்கை மற்றும் கொள்முதல் ஆணை (PO) ஓட்டம்.',
    techStack: ['Node.js', 'HTML/CSS', 'ESM'],
    commands: BASE_TEMPLATE_COMMANDS,
    disclaimer:
      'Starter internal workflow only — not certified for regulated statutory, payroll or tax filings.',
  },
  {
    id: 'accounting',
    name: 'Double-Entry Accounting',
    nameTa: 'இரட்டைப் பதிவு கணக்கியல் (Accounting)',
    description: 'Double-entry journal ledger in integer minor units with trial balance checks.',
    descriptionTa:
      'சமநிலையான பற்று/வரவு பதிவுகள் மற்றும் சோதனை இருப்பு (Trial Balance) கொண்ட கணக்கியல் வடிவம்.',
    techStack: ['Node.js', 'HTML/CSS', 'ESM'],
    commands: BASE_TEMPLATE_COMMANDS,
    disclaimer:
      'Starter ledger only — not certified statutory/tax accounting software. Review books with a qualified accountant.',
  },
];

// eslint-disable-next-line no-control-regex
const NO_CONTROL_CHARS = /^[^\u0000-\u001f\u007f]*$/;

const singleLine = (max: number) =>
  z.string().trim().max(max).regex(NO_CONTROL_CHARS, 'Must not contain control characters');

export const TemplateScaffoldSchema = z
  .object({
    templateId: z.enum(TEMPLATE_IDS),
    name: singleLine(80).min(1, 'Name is required'),
    description: z.string().trim().max(1000).optional(),
    workspacePath: singleLine(500).min(1, 'Workspace path is required'),
  })
  .strict();

export type TemplateScaffoldInput = z.input<typeof TemplateScaffoldSchema>;
