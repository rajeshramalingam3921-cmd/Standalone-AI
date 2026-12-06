/**
 * Append-only record of security-relevant actions. Details hold identifiers,
 * paths, counts and outcomes only — never file contents, passwords or tokens.
 */
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.password_set',
  'project.created',
  'project.updated',
  'task.created',
  'task.action',
  'agent.plan_ready',
  'agent.change_proposed',
  'agent.reviewed',
  'agent.prechecks',
  'agent.finished',
  'change.created',
  'change.applied',
  'change.rejected',
  'change.reverted',
  'change.conflict',
  'command.started',
  'command.finished',
  'git.branch_created',
  'git.committed',
  'git.switched',
  'git.merged',
  'git.failed',
  'data.imported',
  'backup.created',
  'template.scaffolded',
  'user.created',
  'user.updated',
  'project.member_set',
  'project.member_removed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditActor = 'owner' | 'agent' | 'system';

export type AuditDetail = Record<string, string | number | boolean | null | string[]>;

export interface AuditEvent {
  id: string;
  at: string;
  actor: AuditActor;
  action: AuditAction;
  projectId: string | null;
  /** e.g. "task", "change", "run", "project", "session" */
  targetType: string | null;
  targetId: string | null;
  detail: AuditDetail;
}

export const AUDIT_ACTION_LABEL_TA: Readonly<Record<AuditAction, string>> = {
  'auth.login': 'உள்நுழைவு',
  'auth.login_failed': 'தோல்வியடைந்த உள்நுழைவு முயற்சி',
  'auth.logout': 'வெளியேற்றம்',
  'auth.password_set': 'கடவுச்சொல் அமைக்கப்பட்டது',
  'project.created': 'Project உருவாக்கப்பட்டது',
  'project.updated': 'Project மாற்றப்பட்டது',
  'task.created': 'Task உருவாக்கப்பட்டது',
  'task.action': 'Task செயல்',
  'agent.plan_ready': 'AI திட்டம் தயார்',
  'agent.change_proposed': 'AI மாற்றங்களைப் பரிந்துரைத்தது',
  'agent.reviewed': 'இரண்டாவது AI மாற்றங்களை review செய்தது',
  'agent.prechecks': 'தனி worktree-இல் முன்-சோதனைகள் ஓடின',
  'agent.finished': 'AI ஓட்டம் முடிந்தது',
  'change.created': 'மாற்றம் பரிந்துரைக்கப்பட்டது',
  'change.applied': 'மாற்றம் files-இல் எழுதப்பட்டது',
  'change.rejected': 'மாற்றம் நிராகரிக்கப்பட்டது',
  'change.reverted': 'மாற்றம் திரும்பப் பெறப்பட்டது',
  'change.conflict': 'மாற்றம் மறுக்கப்பட்டது (files மாறியிருந்தன)',
  'command.started': 'Command தொடங்கியது',
  'command.finished': 'Command முடிந்தது',
  'git.branch_created': 'Task-க்கு git branch உருவாக்கப்பட்டது',
  'git.committed': 'Git commit செய்யப்பட்டது',
  'git.switched': 'Git branch மாற்றப்பட்டது',
  'git.merged': 'Task branch merge செய்யப்பட்டது',
  'git.failed': 'Git செயல் தோல்வி',
  'data.imported': 'தரவு import செய்யப்பட்டது',
  'backup.created': 'Backup எடுக்கப்பட்டது',
  'template.scaffolded': 'Template மூலம் project உருவாக்கப்பட்டது',
  'user.created': 'பயனர் கணக்கு உருவாக்கப்பட்டது',
  'user.updated': 'பயனர் கணக்கு மாற்றப்பட்டது',
  'project.member_set': 'Project பகிர்வு/பங்கு அமைக்கப்பட்டது',
  'project.member_removed': 'Project பகிர்வு நீக்கப்பட்டது',
};

export const AUDIT_ACTOR_LABEL_TA: Readonly<Record<AuditActor, string>> = {
  owner: 'நீங்கள்',
  agent: 'AI agent',
  system: 'System',
};

import type { AiProviderId } from './chat.js';

/** GET /api/system/status */
export interface SystemStatus {
  version: string;
  store: 'json' | 'postgres';
  aiConfigured: boolean;
  aiProvider: AiProviderId;
  workspaceRoots: number;
  lastBackupAt: string | null;
  /** Rough age warning so the owner notices stale backups. */
  backupStale: boolean;
}
