/**
 * Lightweight, zero-dependency runtime schema validator shared across
 * Electron IPC handlers, CLI commands, and repository boundaries.
 */
import { validateWorklogShape } from './worklogShape.ts';

export class SchemaValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = [message]) {
    super(message);
    this.name = 'SchemaValidationError';
    this.issues = issues;
  }
}

export interface Validator<T> {
  parse(value: unknown, label?: string): T;
  safeParse(value: unknown, label?: string): { success: true; data: T } | { success: false; error: SchemaValidationError };
}

function makeValidator<T>(fn: (value: unknown, path: string) => T): Validator<T> {
  return {
    parse(value: unknown, label = 'input'): T {
      return fn(value, label);
    },
    safeParse(value: unknown, label = 'input') {
      try {
        return { success: true, data: fn(value, label) };
      } catch (error) {
        if (error instanceof SchemaValidationError) {
          return { success: false, error };
        }
        return {
          success: false,
          error: new SchemaValidationError(error instanceof Error ? error.message : String(error)),
        };
      }
    },
  };
}

export const v = {
  string(options?: { min?: number; pattern?: RegExp; trim?: boolean; message?: string }): Validator<string> {
    return makeValidator((value, path) => {
      if (typeof value !== 'string') {
        throw new SchemaValidationError(options?.message || `${path} 必须是字符串`);
      }
      const next = options?.trim ? value.trim() : value;
      if (options?.min !== undefined && next.length < options.min) {
        throw new SchemaValidationError(options?.message || `${path} 长度不能少于 ${options.min}`);
      }
      if (options?.pattern && !options.pattern.test(next)) {
        throw new SchemaValidationError(options?.message || `${path} 格式无效`);
      }
      return next;
    });
  },

  number(options?: { min?: number; max?: number; finite?: boolean; integer?: boolean; message?: string }): Validator<number> {
    return makeValidator((value, path) => {
      if (typeof value !== 'number' || (options?.finite !== false && !Number.isFinite(value))) {
        throw new SchemaValidationError(options?.message || `${path} 必须是有效数字`);
      }
      if (options?.integer && !Number.isSafeInteger(value)) {
        throw new SchemaValidationError(options?.message || `${path} 必须是整数`);
      }
      if (options?.min !== undefined && value < options.min) {
        throw new SchemaValidationError(options?.message || `${path} 不能小于 ${options.min}`);
      }
      if (options?.max !== undefined && value > options.max) {
        throw new SchemaValidationError(options?.message || `${path} 不能大于 ${options.max}`);
      }
      return value;
    });
  },

  boolean(message?: string): Validator<boolean> {
    return makeValidator((value, path) => {
      if (typeof value !== 'boolean') {
        throw new SchemaValidationError(message || `${path} 必须是布尔值`);
      }
      return value;
    });
  },

  enum<const T extends readonly string[]>(values: T, message?: string): Validator<T[number]> {
    const allowed = new Set<string>(values);
    return makeValidator((value, path) => {
      if (typeof value !== 'string' || !allowed.has(value)) {
        throw new SchemaValidationError(message || `${path} 必须是以下值之一: ${values.join(', ')}`);
      }
      return value as T[number];
    });
  },

  array<T>(itemValidator: Validator<T>): Validator<T[]> {
    return makeValidator((value, path) => {
      if (!Array.isArray(value)) {
        throw new SchemaValidationError(`${path} 必须是数组`);
      }
      return value.map((entry, idx) => itemValidator.parse(entry, `${path}[${idx}]`));
    });
  },

  optional<T>(inner: Validator<T>): Validator<T | undefined> {
    return makeValidator((value, path) => (value === undefined ? undefined : inner.parse(value, path)));
  },

  nullable<T>(inner: Validator<T>): Validator<T | null> {
    return makeValidator((value, path) => (value === null ? null : inner.parse(value, path)));
  },

  object<const S extends Record<string, Validator<unknown>>>(
    shape: S,
    options?: { passthrough?: boolean }
  ): Validator<{ [K in keyof S]: S[K] extends Validator<infer U> ? U : never }> {
    return makeValidator((value, path) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new SchemaValidationError(`${path} 必须是对象`);
      }
      const raw = value as Record<string, unknown>;
      const out: Record<string, unknown> = options?.passthrough ? { ...raw } : {};
      for (const [key, validator] of Object.entries(shape)) {
        const parsed = validator.parse(raw[key], `${path}.${key}`);
        if (parsed !== undefined) out[key] = parsed;
        else if (!options?.passthrough) delete out[key];
      }
      return out as { [K in keyof S]: S[K] extends Validator<infer U> ? U : never };
    });
  },
};

export const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export const ftsQueryInputSchema = v.object({
  query: v.string({ min: 1, trim: true, message: '请输入有效的检索关键词' }),
  projectId: v.optional(v.string({ trim: true })),
  limit: v.optional(v.number({ integer: true, min: 1, max: 200 })),
});

export const analyticsQueryInputSchema = v.object({
  projectId: v.optional(v.string({ trim: true })),
  personId: v.optional(v.string({ trim: true })),
  asOf: v.optional(v.string({ pattern: YMD_RE, trim: true })),
  startDate: v.optional(v.string({ pattern: YMD_RE, trim: true })),
  endDate: v.optional(v.string({ pattern: YMD_RE, trim: true })),
});

const recordNotificationSchema = v.object({
  id: v.string({ min: 1 }), message: v.string(),
  level: v.enum(['info', 'success', 'warn', 'error'] as const),
  timestamp: v.string(), read: v.boolean(),
});

const worklogShapeSchema = makeValidator((value, path): Record<string, unknown> & { id: string } => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SchemaValidationError(`${path} 必须是对象`);
  }
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const record = { ...raw, id };
  try {
    validateWorklogShape(record, id);
    return record;
  } catch (error) {
    throw new SchemaValidationError(error instanceof Error ? error.message : String(error));
  }
});

export const worklogSaveCommandSchema = v.object({
  expectedWorkspaceUid: v.string({ min: 1, trim: true }),
  expectedRevision: v.number({ integer: true, min: 0 }),
  worklog: worklogShapeSchema,
  sortOrder: v.optional(v.number({ integer: true, min: 0 })),
  notification: v.optional(recordNotificationSchema),
});

export const noteSaveCommandSchema = v.object({
  expectedWorkspaceUid: v.string({ min: 1, trim: true }),
  expectedRevision: v.number({ integer: true, min: 0 }),
  note: v.object({
    id: v.string({ min: 1, trim: true }),
    title: v.string(),
    projectId: v.string(),
    contentHtml: v.string(),
    pinned: v.boolean(),
    createdAt: v.string(),
    updatedAt: v.string(),
  }, { passthrough: true }),
  sortOrder: v.optional(v.number({ integer: true, min: 0 })),
});

export const deleteRecordCommandSchema = v.object({
  expectedWorkspaceUid: v.string({ min: 1, trim: true }),
  expectedRevision: v.number({ integer: true, min: 0 }),
  id: v.string({ min: 1, trim: true }),
  notification: v.optional(recordNotificationSchema),
});
