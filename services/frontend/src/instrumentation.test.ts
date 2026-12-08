import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { register } from "./instrumentation";

describe("server startup", () => {
  const exit = vi.fn();
  const error = vi.fn();

  beforeEach(() => {
    vi.spyOn(process, "exit").mockImplementation(exit as unknown as typeof process.exit);
    vi.spyOn(console, "error").mockImplementation(error);
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("APP_ENV", "dev");
    vi.stubEnv("AUTH_MODE", "dev");
    vi.stubEnv("AUTH_ISSUER", "therabrief-dev");
    vi.stubEnv("AUTH_AUDIENCE", "therabrief-dev");
    vi.stubEnv("DEV_JWT_SECRET", "s".repeat(32));
    vi.stubEnv("RECORDS_URL", "http://records:8002");
    vi.stubEnv("APPOINTMENTS_URL", "http://appointments:8001");
    vi.stubEnv("COOKIE_SECURE", "false");
    vi.stubEnv("DEV_USERS_FILE", ".dev-users.json");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("exits with the reason when the guard refuses the settings", async () => {
    vi.stubEnv("APP_ENV", "production");
    await register();
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("APP_ENV=production does not allow AUTH_MODE=dev"));
  });

  it("starts with valid settings", async () => {
    await register();
    expect(exit).not.toHaveBeenCalled();
  });

  it("runs the guard only in the Node runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    vi.stubEnv("APP_ENV", "production");
    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});
