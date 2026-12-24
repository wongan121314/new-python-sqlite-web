/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { FieldDef, LibraryIconName, ViewMode, uid } from '../types/database';

export interface LibraryTemplate {
  id: string;
  name: string;
  singularName: string;
  group: string;
  icon: LibraryIconName;
  color: string;
  description: string;
  defaultView: ViewMode;
  kanbanFieldKey?: string;
  calendarFieldKey?: string;
  buildFields: () => FieldDef[];
}

export const LIBRARY_TEMPLATES: LibraryTemplate[] = [
  {
    id: 'blank',
    name: 'Blank Library',
    singularName: 'Record',
    group: 'My Libraries',
    icon: 'layers',
    color: '#1d5ce0',
    description: 'Start clean with a title and notes field, then add any field types you need.',
    defaultView: 'table',
    buildFields: () => [
      { id: uid('f'), key: 'title', label: 'Title', type: 'text', section: 'Details', width: 'full', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'notes', label: 'Notes', type: 'textarea', section: 'Details', width: 'full', showInTable: true, showInCard: true },
    ],
  },
  {
    id: 'tasks',
    name: 'Project Tasks',
    singularName: 'Task',
    group: 'Operations',
    icon: 'checkSquare',
    color: '#1d5ce0',
    description: 'Kanban board, progress slider, priority selector, due date calendar, and tags.',
    defaultView: 'kanban',
    kanbanFieldKey: 'status',
    calendarFieldKey: 'due_date',
    buildFields: () => [
      { id: uid('f'), key: 'title', label: 'Task Name', type: 'text', section: 'Overview', width: 'full', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'status', label: 'Status', type: 'select', section: 'Overview', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Open', 'In Progress', 'Blocked', 'Completed'], displayMode: 'dropdown' } },
      { id: uid('f'), key: 'priority', label: 'Priority', type: 'select', section: 'Overview', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Low', 'Medium', 'High'], displayMode: 'radio' } },
      { id: uid('f'), key: 'progress', label: 'Progress', type: 'range', section: 'Progress', width: 'full', showInTable: true, showInCard: true, options: { min: 0, max: 100, step: 5, unit: '%', showValue: true, showNumberInput: true } },
      { id: uid('f'), key: 'due_date', label: 'Due Date', type: 'date', section: 'Schedule', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'tags', label: 'Tags', type: 'multiselect', section: 'Overview', width: 'full', showInTable: true, showInCard: true, options: { choices: ['Urgent', 'Field', 'Design', 'Ops', 'Review'] } },
      { id: uid('f'), key: 'notes', label: 'Details', type: 'textarea', section: 'Notes', width: 'full', showInTable: false, showInCard: true },
    ],
  },
  {
    id: 'crm',
    name: 'Contacts & CRM',
    singularName: 'Contact',
    group: 'People & CRM',
    icon: 'users',
    color: '#0f766e',
    description: 'Directory cards with email, phone, website launchers, rating, and status.',
    defaultView: 'gallery',
    buildFields: () => [
      { id: uid('f'), key: 'full_name', label: 'Full Name', type: 'text', section: 'Profile', width: 'half', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'company', label: 'Company', type: 'text', section: 'Profile', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'stage', label: 'Stage', type: 'select', section: 'Profile', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Lead', 'Active', 'Partner', 'Inactive'], displayMode: 'dropdown' } },
      { id: uid('f'), key: 'rating', label: 'Priority Rating', type: 'rating', section: 'Profile', width: 'half', showInTable: true, showInCard: true, options: { min: 1, max: 5 } },
      { id: uid('f'), key: 'email', label: 'Email', type: 'email', section: 'Contact', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'phone', label: 'Phone', type: 'tel', section: 'Contact', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'website', label: 'Website', type: 'url', section: 'Contact', width: 'full', showInTable: false, showInCard: false },
      { id: uid('f'), key: 'notes', label: 'Notes', type: 'textarea', section: 'Notes', width: 'full', showInTable: false, showInCard: true },
    ],
  },
  {
    id: 'inspection',
    name: 'Field Inspections',
    singularName: 'Inspection',
    group: 'Field Work',
    icon: 'clipboard',
    color: '#b45309',
    description: 'Mobile-friendly capture with camera photo, audio note, GPS location, and signature.',
    defaultView: 'gallery',
    calendarFieldKey: 'inspected_on',
    buildFields: () => [
      { id: uid('f'), key: 'site_name', label: 'Site Name', type: 'text', section: 'Site', width: 'half', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'result', label: 'Result', type: 'select', section: 'Site', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Pass', 'Review', 'Fail'], displayMode: 'radio' } },
      { id: uid('f'), key: 'inspected_on', label: 'Inspection Date', type: 'date', section: 'Site', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'condition_score', label: 'Condition Score', type: 'range', section: 'Measurements', width: 'full', showInTable: true, showInCard: true, options: { min: 0, max: 100, step: 5, unit: 'pts', showValue: true, showNumberInput: true } },
      { id: uid('f'), key: 'issues', label: 'Observed Issues', type: 'multiselect', section: 'Measurements', width: 'full', showInTable: true, showInCard: true, options: { choices: ['Power', 'Weathering', 'Safety', 'Calibration', 'Cleanliness'] } },
      { id: uid('f'), key: 'photo', label: 'Site Photo', type: 'camera', section: 'Media & Sign-off', width: 'full', showInTable: false, showInCard: true, options: { allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], maxFileSizeMb: 15, storageMode: 'managed' } },
      { id: uid('f'), key: 'voice_memo', label: 'Voice Memo', type: 'audio', section: 'Media & Sign-off', width: 'full', showInTable: false, showInCard: false, options: { allowedMimeTypes: ['audio/*'], maxFileSizeMb: 50, storageMode: 'managed' } },
      { id: uid('f'), key: 'signature', label: 'Inspector Signature', type: 'signature', section: 'Media & Sign-off', width: 'full', showInTable: false, showInCard: false },
    ],
  },
  {
    id: 'inventory',
    name: 'Inventory & Assets',
    singularName: 'Asset',
    group: 'Operations',
    icon: 'package',
    color: '#4f46e5',
    description: 'Track stock quantity, unit cost, total value formula, category, and documents.',
    defaultView: 'table',
    buildFields: () => [
      { id: uid('f'), key: 'item_name', label: 'Item Name', type: 'text', section: 'Item', width: 'half', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'sku', label: 'SKU / Code', type: 'text', section: 'Item', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'category', label: 'Category', type: 'select', section: 'Item', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Hardware', 'Audio Gear', 'Lab Tools', 'Supplies'], displayMode: 'dropdown' } },
      { id: uid('f'), key: 'quantity', label: 'Quantity', type: 'integer', section: 'Valuation', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'unit_price', label: 'Unit Cost', type: 'real', section: 'Valuation', width: 'half', showInTable: true, showInCard: true, options: { displayFormat: 'currency', currencySymbol: '$' } },
      { id: uid('f'), key: 'total_value', label: 'Total Value', type: 'formula', section: 'Valuation', width: 'half', readonly: true, showInTable: true, showInCard: true, options: { expression: 'ROUND({quantity} * {unit_price}, 2)' } },
      { id: uid('f'), key: 'manual', label: 'Manual / Spec PDF', type: 'file', section: 'Documents', width: 'full', showInTable: false, showInCard: false, options: { allowedMimeTypes: ['application/pdf'], allowedExtensions: ['.pdf'], maxFileSizeMb: 25, storageMode: 'managed' } },
    ],
  },
  {
    id: 'expenses',
    name: 'Expense Ledger',
    singularName: 'Expense',
    group: 'Operations',
    icon: 'wallet',
    color: '#15803d',
    description: 'Log receipts, amounts, categories, payment dates, and reimbursement status.',
    defaultView: 'table',
    calendarFieldKey: 'expense_date',
    buildFields: () => [
      { id: uid('f'), key: 'description', label: 'Description', type: 'text', section: 'Entry', width: 'full', required: true, isTitle: true, showInTable: true, showInCard: true },
      { id: uid('f'), key: 'amount', label: 'Amount', type: 'real', section: 'Entry', width: 'half', required: true, showInTable: true, showInCard: true, options: { displayFormat: 'currency', currencySymbol: '$' } },
      { id: uid('f'), key: 'expense_date', label: 'Date', type: 'date', section: 'Entry', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'category', label: 'Category', type: 'select', section: 'Entry', width: 'half', showInTable: true, showInCard: true, options: { choices: ['Travel', 'Equipment', 'Software', 'Field Supplies', 'Other'], displayMode: 'dropdown' } },
      { id: uid('f'), key: 'reimbursed', label: 'Reimbursed', type: 'checkbox', section: 'Entry', width: 'half', showInTable: true, showInCard: true },
      { id: uid('f'), key: 'receipt', label: 'Receipt File', type: 'file', section: 'Proof', width: 'full', showInTable: false, showInCard: false, options: { allowedMimeTypes: ['application/pdf', 'image/png', 'image/jpeg'], maxFileSizeMb: 10, storageMode: 'managed' } },
    ],
  },
];
