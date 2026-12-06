import { z } from 'zod';

export const PROJECT_ROLES = ['viewer', 'editor', 'admin'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const PROJECT_ROLE_RANK: Readonly<Record<ProjectRole, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
};

export const PROJECT_ROLE_LABEL_TA: Readonly<Record<ProjectRole, string>> = {
  viewer: 'பார்வையாளர் (Viewer)',
  editor: 'தொகுப்பாளர் (Editor)',
  admin: 'நிர்வாகி (Admin)',
};

export const UsernameSchema = z
  .string()
  .trim()
  .min(2, 'Username must be at least 2 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    'Username may contain letters, digits, dots, hyphens and underscores only',
  )
  .refine((u) => u.toLowerCase() !== 'owner', 'Username "owner" is reserved');

export const UserCreateSchema = z
  .object({
    username: UsernameSchema,
    password: z.string().min(12, 'Password must be at least 12 characters').max(1024),
  })
  .strict();
export type UserCreateInput = z.input<typeof UserCreateSchema>;

export const UserUpdateSchema = z
  .object({
    disabled: z.boolean().optional(),
    password: z.string().min(12, 'Password must be at least 12 characters').max(1024).optional(),
  })
  .strict()
  .refine((d) => d.disabled !== undefined || d.password !== undefined, 'Provide a field to update');
export type UserUpdateInput = z.input<typeof UserUpdateSchema>;

export interface UserAccount {
  id: string;
  username: string;
  role: 'member';
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CurrentUser {
  id: string | null;
  username: string;
  role: 'owner' | 'member';
}

export interface ProjectMember {
  projectId: string;
  userId: string;
  username: string;
  role: ProjectRole;
  addedAt: string;
}

export const ProjectMemberSetSchema = z
  .object({
    userId: z.uuid(),
    role: z.enum(PROJECT_ROLES),
  })
  .strict();
export type ProjectMemberSetInput = z.input<typeof ProjectMemberSetSchema>;
