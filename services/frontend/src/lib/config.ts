// The only place the frontend reads its settings (see .env.example).
import { z } from "zod";

const DEV_SECRET_MIN_LENGTH = 32;

const schema = z
  .object({
    // No defaults: a missing or misspelled value stops startup instead of falling back.
    APP_ENV: z.enum(["dev", "production"], { error: "must be dev or production" }),
    AUTH_MODE: z.enum(["dev", "cognito"], { error: "must be dev or cognito" }),
    AUTH_ISSUER: z.string().min(1),
    AUTH_AUDIENCE: z.string().min(1),
    DEV_JWT_SECRET: z.string().optional(),
    DEV_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(60),
    RECORDS_URL: z.url({ protocol: /^https?$/ }),
    APPOINTMENTS_URL: z.url({ protocol: /^https?$/ }),
    SERVICE_TIMEOUT_SECONDS: z.coerce.number().positive().default(10),
    // The brief (M5). Not required to start: without it, creating a brief fails with a fixed message.
    AI_URL: z.url({ protocol: /^https?$/ }).optional(),
    // A brief is written by a model, so this call may take far longer than the others.
    AI_TIMEOUT_SECONDS: z.coerce.number().positive().default(120),
    // The most messages sent to the assistant. Not above ai-service's key of the same name.
    ASSISTANT_MAX_MESSAGES: z.coerce.number().int().positive().default(12),
    // How long before an appointment the therapist's reminder card starts to show.
    REMINDER_MINUTES: z.coerce.number().int().positive().default(60),
    COOKIE_SECURE: z.enum(["true", "false"]).transform((value) => value === "true"),
    APP_TIME_ZONE: z.string().min(1).default("Asia/Jerusalem"),
    // How often the patient page reloads while a recording is processing.
    RECORDINGS_REFRESH_SECONDS: z.coerce.number().positive().default(10),
    // The dev login's users (scrypt hashes). M8 replaces it with Cognito.
    DEV_USERS_FILE: z.string().min(1).optional(),
    // Last login times (see lib/last-login.ts). Default: next to DEV_USERS_FILE.
    DEV_LAST_LOGIN_FILE: z.string().min(1).optional(),
    LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
    LOGIN_LOCK_MINUTES: z.coerce.number().positive().default(15),
    LOGIN_FAILURE_DELAY_MS: z.coerce.number().int().nonnegative().default(400),
  })
  // NFR8: the production guard. Messages never include a value.
  .superRefine((env, ctx) => {
    const refuse = (message: string) => ctx.addIssue({ code: "custom", message });
    if (env.APP_ENV === "production" && env.AUTH_MODE === "dev") {
      refuse("APP_ENV=production does not allow AUTH_MODE=dev");
    }
    if (env.APP_ENV === "production" && env.DEV_JWT_SECRET !== undefined) {
      refuse("DEV_JWT_SECRET must not be set when APP_ENV=production");
    }
    if (env.AUTH_MODE === "dev" && (env.DEV_JWT_SECRET?.length ?? 0) < DEV_SECRET_MIN_LENGTH) {
      refuse(`DEV_JWT_SECRET must be at least ${DEV_SECRET_MIN_LENGTH} characters when AUTH_MODE=dev`);
    }
    if (env.APP_ENV === "production" && env.DEV_USERS_FILE !== undefined) {
      refuse("DEV_USERS_FILE must not be set when APP_ENV=production");
    }
    if (env.AUTH_MODE === "dev" && env.DEV_USERS_FILE === undefined) {
      refuse("DEV_USERS_FILE is required when AUTH_MODE=dev");
    }
    if (env.AUTH_MODE === "cognito") {
      refuse("AUTH_MODE=cognito is not supported until M8");
    }
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) =>
      issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
    );
    throw new Error(`Invalid settings. ${problems.join("; ")}`);
  }
  return result.data;
}

// The running server's settings. Startup already refused invalid ones (instrumentation.ts).
export function getConfig(): Config {
  return loadConfig(process.env);
}
