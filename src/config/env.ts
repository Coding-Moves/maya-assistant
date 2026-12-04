import 'dotenv/config';
import cron from 'node-cron';
import { z } from 'zod';

const positiveInteger = (defaultValue: number) =>
  z.coerce.number().int().positive().default(defaultValue);

const booleanFlag = (defaultValue: 'true' | 'false') =>
  z.enum(['true', 'false']).default(defaultValue).transform((value) => value === 'true');

const cronExpression = (defaultValue: string) =>
  z.string().trim().refine(cron.validate, 'must be a valid cron expression').default(defaultValue);

const vaultSecretReference = z.string().trim()
  .refine((value) => !value || /^ocid1\.vaultsecret\./u.test(value), 'must be an OCI Vault secret OCID')
  .default('');

const envSchema = z
  .object({
    BOT_NAME: z.string().trim().min(1).default('Maya'),
    OWNER_NAME: z.string().trim().default(''),
    BOT_MODE: z.enum(['self', 'separate']).default('self'),
    OWNER_JID: z
      .string()
      .trim()
      .default('')
      .transform((value) => value || undefined)
      .pipe(z.string().regex(/^\d+@s\.whatsapp\.net$/).optional()),
    GROUP_ALLOWLIST: z
      .string()
      .default('')
      .transform((value) => value.split(',').map((jid) => jid.trim()).filter(Boolean))
      .pipe(z.array(z.string().regex(/^[^@\s]+@g\.us$/))),
    TIMEZONE: z
      .string()
      .trim()
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }, 'must be a valid IANA time zone')
      .default('Asia/Karachi'),
    MORNING_DIGEST_CRON: cronExpression('0 8 * * *'),
    EVENING_DIGEST_CRON: cronExpression('0 20 * * *'),
    WEEKLY_PLAN_CRON: cronExpression('0 20 * * 5'),
    VU_SYNC_CRON: cronExpression('0 6 * * *'),
    EXTRACT_INTERVAL_MIN: positiveInteger(10),
    GEMINI_API_KEY: z.string().trim().default(''),
    GEMINI_API_KEY_SECRET_OCID: vaultSecretReference,
    GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash'),
    EXTRACT_BATCH_SIZE: z.coerce.number().int().min(1).max(50).default(50),
    ASK_CONTEXT_MESSAGES: positiveInteger(100),
    MEDIA_ENABLED: booleanFlag('false'),
    MEDIA_MAX_BYTES: z.coerce.number().int().min(1).max(10_000_000).default(5_000_000),
    MEDIA_BATCH_SIZE: z.coerce.number().int().min(1).max(3).default(3),
    CALENDAR_SYNC: booleanFlag('false'),
    GOOGLE_CLIENT_ID: z.string().trim().default(''),
    GOOGLE_CLIENT_SECRET: z.string().trim().default(''),
    GOOGLE_CLIENT_SECRET_SECRET_OCID: vaultSecretReference,
    GOOGLE_REFRESH_TOKEN: z.string().trim().default(''),
    GOOGLE_REFRESH_TOKEN_SECRET_OCID: vaultSecretReference,
    GOOGLE_CALENDAR_ID: z.string().trim().min(1).default('primary'),
    VU_LMS_SYNC: booleanFlag('false'),
    // This source is public and does not require an LMS account or credentials.
    VU_PUBLIC_CALENDAR_SYNC: booleanFlag('false'),
    VU_STUDENT_ID: z.string().trim().default(''),
    VU_STUDENT_ID_SECRET_OCID: vaultSecretReference,
    VU_PASSWORD: z.string().default(''),
    VU_PASSWORD_SECRET_OCID: vaultSecretReference,
    NFC_CMS_SYNC: booleanFlag('false'),
    // Public NFC-IET News does not require CMS credentials.
    NFC_PUBLIC_NEWS_SYNC: booleanFlag('false'),
    NFC_SYNC_CRON: cronExpression('0 7 * * *'),
    NFC_STUDENT_ID_SECRET_OCID: z.string().trim().default(''),
    NFC_PASSWORD_SECRET_OCID: z.string().trim().default(''),
    MAX_REPLIES_PER_HOUR: positiveInteger(20),
    DATABASE_PATH: z.string().trim().min(1).default('./data/maya.db'),
    AUTH_DIR: z.string().trim().min(1).default('./auth_info'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  })
  .superRefine((value, context) => {
    const requireExactlyOneSecret = (valueName: string, direct: string, secretReference: string) => {
      if (!direct && !secretReference) {
        context.addIssue({ code: 'custom', path: [valueName], message: `requires ${valueName} or ${valueName}_SECRET_OCID` });
      } else if (direct && secretReference) {
        context.addIssue({ code: 'custom', path: [valueName], message: `cannot use ${valueName} and ${valueName}_SECRET_OCID together` });
      }
    };
    requireExactlyOneSecret('GEMINI_API_KEY', value.GEMINI_API_KEY, value.GEMINI_API_KEY_SECRET_OCID);
    if (value.BOT_MODE === 'separate' && !value.OWNER_JID) {
      context.addIssue({
        code: 'custom',
        path: ['OWNER_JID'],
        message: 'is required when BOT_MODE=separate',
      });
    }
    if (value.CALENDAR_SYNC) {
      if (!value.GOOGLE_CLIENT_ID) {
        context.addIssue({ code: 'custom', path: ['CALENDAR_SYNC'], message: 'requires GOOGLE_CLIENT_ID' });
      }
      requireExactlyOneSecret('GOOGLE_CLIENT_SECRET', value.GOOGLE_CLIENT_SECRET, value.GOOGLE_CLIENT_SECRET_SECRET_OCID);
      requireExactlyOneSecret('GOOGLE_REFRESH_TOKEN', value.GOOGLE_REFRESH_TOKEN, value.GOOGLE_REFRESH_TOKEN_SECRET_OCID);
    }
    if (value.VU_LMS_SYNC) {
      requireExactlyOneSecret('VU_STUDENT_ID', value.VU_STUDENT_ID, value.VU_STUDENT_ID_SECRET_OCID);
      requireExactlyOneSecret('VU_PASSWORD', value.VU_PASSWORD, value.VU_PASSWORD_SECRET_OCID);
    }
    if (value.NFC_CMS_SYNC && (!value.NFC_STUDENT_ID_SECRET_OCID || !value.NFC_PASSWORD_SECRET_OCID)) {
      context.addIssue({ code: 'custom', path: ['NFC_CMS_SYNC'], message: 'requires NFC_STUDENT_ID_SECRET_OCID and NFC_PASSWORD_SECRET_OCID' });
    }
  });

const result = envSchema.safeParse(process.env);

if (!result.success) {
  const details = result.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid configuration: ${details}`);
}

export const config = result.data;
export type Config = typeof config;
