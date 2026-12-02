import { z } from 'zod';

/**
 * What the audit screen lists, by what each line is about. A line says who did what to which
 * thing and when; it holds the names of the fields that changed, never their values, and never
 * message text, file content or secrets.
 */
export const AUDIT_KINDS = ['routine', 'bot', 'thread', 'connection', 'person', 'settings'] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_ACTIONS = [
  'routine.created',
  'routine.changed',
  'routine.deleted',
  'routine.paused',
  'routine.resumed',
  'bot.sharing',
  'bot.deleted',
  'thread.deleted',
  'connection.deleted',
  // A mail sent from a draft's card in a conversation: the person's own send, outside any turn.
  'connection.mailSent',
  'person.role',
  'person.removed',
  'settings.changed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AuditEntry = z.object({
  id: z.string(),
  /** The person who did it; null when the server itself did it. */
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  action: z.enum(AUDIT_ACTIONS),
  kind: z.enum(AUDIT_KINDS),
  targetId: z.string(),
  /** The target's name when it had one that is no message text (a routine, bot, connection, person). */
  targetName: z.string().nullable(),
  /** Names of the fields that changed, or the role a person was given. */
  fields: z.array(z.string()),
  at: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const AuditPage = z.object({
  entries: z.array(AuditEntry),
  /** Where the next, older page starts (pass it as `cursor`); null at the end. */
  next: z.string().nullable(),
});
export type AuditPage = z.infer<typeof AuditPage>;

export const AUDIT_PAGE_SIZE = 50;

/** The days after which an idle conversation may be deleted by itself, as the admin picks; 0 keeps everything. */
export const RETENTION_CHOICES = [0, 30, 90, 180, 365] as const;
export type RetentionDays = (typeof RETENTION_CHOICES)[number];

/** What a retention period would delete now: conversations and the messages in them. */
export const RetentionPreview = z.object({
  threads: z.number().int(),
  messages: z.number().int(),
});
export type RetentionPreview = z.infer<typeof RetentionPreview>;
